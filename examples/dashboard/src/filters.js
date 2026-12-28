/**
 * ordito dashboard — the crossfilter core.
 *
 * Pure data logic, zero dependencies, importable from Node (tests) and from
 * the browser app (src/app.js). Nothing here touches the DOM or ordito
 * internals: columns are plain array-likes (typed arrays after decodeTable),
 * filters are immutable plain values held in signals by the app layer.
 *
 * ## Filter model
 *
 * `Filters` is an immutable record with one slot per chart dimension:
 *
 * - `fare`:    null or [loBin, hiBin] inclusive histogram range
 * - `hour`:    null or [loBin, hiBin] inclusive histogram range (bins 0..23)
 * - `borough`: null or an array of selected borough ids
 * - `cell`:    null or an array of selected weekday×hour cells (wd * 24 + h)
 * - `geo`:     null or [minLat, maxLat, minLon, maxLon] pickup bounding box
 *              (brushed rectangle on the map)
 * - `pax`:     null or [loBin, hiBin] inclusive range over rider counts
 *              (bin b = b+1 passengers)
 * - `distance`: null or [loBin, hiBin] inclusive histogram range over trip
 *              distance (km)
 *
 * A row passes a dimension when that dimension's filter is null or the row's
 * value for the dimension is selected. Filters combine with AND
 * (crossfilter intersection semantics); `filteredIndices` is a single pass
 * over the table producing the surviving row indices.
 *
 * ## Crossfilter semantics
 *
 * Each chart filters on its OWN dimension, and every OTHER chart reflects the
 * fully filtered set. To draw a chart's own bars honestly (classic
 * crossfilter: a dimension is never filtered by its own filter), compute
 * `filteredIndices(cols, filters, excludeDim)` per chart — one single pass
 * each. The app holds one computed per chart, so a filter change is exactly
 * N single passes over the table (N = number of dimensions).
 */

/** Borough labels, indexed by borough id. Ids 4/5 are airports. */
export const BOROUGHS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "JFK", "LGA"];
/** Payment labels, indexed by payment id. */
export const PAYMENTS = ["Card", "Cash", "Split", "Other"];
/** Weekday labels, indexed by weekday id (0 = Sunday, matches Date getUTCDay). */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Hours in a day. */
export const HOURS = 24;
/** Days in the week. */
export const WEEK = 7;
/** Cells in the weekday×hour heatmap grid. */
export const CELL_COUNT = WEEK * HOURS;

/** The empty (no-op) filter state, frozen for identity stability. */
export const EMPTY_FILTERS = Object.freeze({
  fare: null,
  hour: null,
  borough: null,
  cell: null,
  geo: null,
  pax: null,
  distance: null,
});

/** Chart dimensions that carry a filter slot. */
export const DIMENSIONS = ["fare", "hour", "borough", "cell", "geo", "pax", "distance"];

/**
 * Fixed lon/lat grid for the map's density binning: a 40×40 box covering the
 * five boroughs plus the JFK/LGA corridors. The box is a constant (not
 * data-derived) so full and filtered density always share geometry, and it
 * comfortably contains every generated pickup.
 */
export const GEO_GRID = Object.freeze({
  lon0: -74.05,
  lon1: -73.73,
  lat0: 40.565,
  lat1: 40.89,
  nx: 40,
  ny: 40,
});

/**
 * Number of histogram bins per continuous dimension. Fixed so full and
 * filtered charts always share geometry.
 */
export const FARE_BINS = 36;
export const DISTANCE_BINS = 30;
/** Rider-count bins: the dataset's max is 5 passengers, one bin per count. */
export const PAX_BINS = 5;
/** Bin geometry for the rider-count dimension: bin b covers pax = b+1. */
export const PAX_RANGE = Object.freeze({ lo: 0, hi: PAX_BINS, width: 1, count: PAX_BINS });

/**
 * Build the bin edges for a continuous dimension: [0, hi] split into
 * `binCount` bins, where hi is a friendly (1/2/5 × 10^k) number at the
 * `percentile` of the FULL dataset. Outliers beyond the ceiling clamp into
 * the last bin, keeping the histogram focused on the bulk of trips instead
 * of one extreme max.
 */
export function makeRange(values, binCount, percentile = 0.98) {
  // Sampled stride keeps this cheap on large datasets; the ceiling only
  // needs to be approximately right.
  const stride = Math.max(1, Math.floor(values.length / 5000));
  const sample = [];
  for (let i = 0; i < values.length; i += stride) sample.push(values[i]);
  sample.sort((a, b) => a - b);
  const p = sample[Math.min(sample.length - 1, Math.floor(sample.length * percentile))] ?? 0;
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(p, 1))));
  const hi = Math.max(mag, Math.ceil(Math.max(p, 1) / mag) * mag);
  return { lo: 0, hi, width: hi / binCount, count: binCount };
}

/**
 * Bin index of a continuous value, clamped to [0, count-1] so edge values
 * land in the last bin. Returns -1 for non-finite values.
 */
export function rangeBin(value, range) {
  if (!Number.isFinite(value)) return -1;
  if (value < range.lo) return 0;
  const idx = Math.floor((value - range.lo) / range.width);
  return idx < 0 ? 0 : idx >= range.count ? range.count - 1 : idx;
}

/**
 * The dimension's bin index for row i, or -1 when the row has no value.
 * - fare:     rangeBin over fare with the given range
 * - hour:     hour of day (0..23)
 * - borough:  borough id (0..5)
 * - cell:     weekday * 24 + hour
 * - pax:      rider count - 1 (bin per integer value)
 * - distance: rangeBin over distance (km) with the given range
 */
export function binOf(dim, i, cols, range) {
  switch (dim) {
    case "fare":
      return range ? rangeBin(cols.fare[i], range) : -1;
    case "hour":
      return cols.hour[i];
    case "borough":
      return cols.borough[i];
    case "cell":
      return cols.weekday[i] * HOURS + cols.hour[i];
    case "pax":
      return cols.passengers[i] - 1;
    case "distance":
      return range ? rangeBin(cols.distance[i], range) : -1;
    default:
      throw new Error(`filters: unknown dimension "${dim}"`);
  }
}

/**
 * Single pass over the table: the indices of rows passing every filter slot
 * (except `exclude`, used to draw a chart's own unfiltered-by-itself bars).
 * `range` is the fare histogram range from {@link makeRange}; `distRange` is
 * the distance histogram's range (required only when a distance filter is
 * active). Returns a Uint32Array of surviving row indices, in source order.
 *
 * Hot path: the dimension checks are inlined and set-dimensions become O(1)
 * membership lookups (Uint8Array flags), keeping a full pass over 200k rows
 * in the single-digit milliseconds.
 */
export function filteredIndices(cols, filters, range, exclude = null, distRange = null) {
  const n = cols.fare.length;
  const out = new Uint32Array(n);
  const { hour, weekday, borough, fare } = cols;
  // The geo box needs pickup coordinates; datasets without them simply skip.
  const hasGeo = cols.lat !== undefined && cols.lon !== undefined;

  const fareF = filters.fare;
  const applyFare = fareF !== null && exclude !== "fare";
  const hourF = filters.hour;
  const applyHour = hourF !== null && exclude !== "hour";
  const hourLo = applyHour ? hourF[0] : 0;
  const hourHi = applyHour ? hourF[1] : 23;
  const borF = filters.borough;
  const applyBor = borF !== null && exclude !== "borough";
  const borSet = applyBor ? new Uint8Array(BOROUGHS.length) : null;
  if (applyBor) for (const b of borF) borSet[b] = 1;
  const cellF = filters.cell;
  const applyCell = cellF !== null && exclude !== "cell";
  const cellSet = applyCell ? new Uint8Array(CELL_COUNT) : null;
  if (applyCell) for (const c of cellF) cellSet[c] = 1;
  const geoF = filters.geo;
  const applyGeo = hasGeo && geoF !== null && exclude !== "geo";
  const paxF = filters.pax;
  const applyPax = paxF !== null && exclude !== "pax";
  const paxLo = applyPax ? paxF[0] : 0;
  const paxHi = applyPax ? paxF[1] : PAX_BINS;
  const distF = filters.distance;
  const applyDist = distF !== null && exclude !== "distance";
  const distLo = applyDist ? distF[0] : 0;
  const distHi = applyDist ? distF[1] : 0;

  let w = 0;
  for (let i = 0; i < n; i++) {
    if (applyFare) {
      const b = rangeBin(fare[i], range);
      if (b < fareF[0] || b > fareF[1]) continue;
    }
    if (applyHour) {
      const h = hour[i];
      if (h < hourLo || h > hourHi) continue;
    }
    if (applyBor && !borSet[borough[i]]) continue;
    if (applyCell && !cellSet[weekday[i] * HOURS + hour[i]]) continue;
    if (applyGeo) {
      const la = cols.lat[i];
      const lo = cols.lon[i];
      if (la < geoF[0] || la > geoF[1] || lo < geoF[2] || lo > geoF[3]) continue;
    }
    if (applyPax) {
      const p = cols.passengers[i] - 1;
      if (p < paxLo || p > paxHi) continue;
    }
    if (applyDist) {
      const b = rangeBin(cols.distance[i], distRange);
      if (b < distLo || b > distHi) continue;
    }
    out[w++] = i;
  }
  return w === n ? out : out.subarray(0, w);
}

/**
 * Grid cell index of a pickup coordinate under {@link GEO_GRID}, or -1 when
 * the point is outside the box. Row 0 is the northern edge (latitude counts
 * down); column 0 is the western edge.
 */
export function geoCellOf(lat, lon, grid = GEO_GRID) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < grid.lat0 || lat > grid.lat1 ||
    lon < grid.lon0 || lon > grid.lon1
  ) {
    return -1;
  }
  const col = Math.min(
    grid.nx - 1,
    Math.floor(((lon - grid.lon0) / (grid.lon1 - grid.lon0)) * grid.nx),
  );
  const row = Math.min(
    grid.ny - 1,
    Math.floor(((grid.lat1 - lat) / (grid.lat1 - grid.lat0)) * grid.ny),
  );
  return row * grid.nx + col;
}

/**
 * Grid density counts for the map: one Int32Array[ny * nx] of pickup counts
 * over `indices` (or the whole table when indices is null). One pass.
 */
export function geoBinCounts(cols, indices, grid = GEO_GRID) {
  const out = new Int32Array(grid.nx * grid.ny);
  const n = indices === null ? cols.fare.length : indices.length;
  for (let k = 0; k < n; k++) {
    const i = indices === null ? k : indices[k];
    const c = geoCellOf(cols.lat[i], cols.lon[i], grid);
    if (c >= 0) out[c]++;
  }
  return out;
}

/**
 * Histogram counts for one dimension over `indices` (or the whole table when
 * indices is null). Returns an Int32Array of length = the dimension's bin
 * count. One pass over the indices.
 */
export function binCounts(dim, cols, indices, range) {
  const count =
    dim === "hour" ? HOURS
    : dim === "borough" ? BOROUGHS.length
    : dim === "cell" ? CELL_COUNT
    : dim === "pax" ? PAX_BINS
    : range.count;
  const out = new Int32Array(count);
  if (indices === null) {
    for (let i = 0; i < cols.fare.length; i++) out[binOf(dim, i, cols, range)]++;
  } else {
    for (let k = 0; k < indices.length; k++) out[binOf(dim, indices[k], cols, range)]++;
  }
  return out;
}

/**
 * Aggregate stats over a set of row indices: count, mean fare, mean duration,
 * mean distance. One pass. Means are 0 for the empty set.
 */
export function stats(indices, cols) {
  const n = indices.length;
  if (n === 0) return { count: 0, meanFare: 0, meanDuration: 0, meanDistance: 0 };
  let fare = 0;
  let dur = 0;
  let dist = 0;
  for (let k = 0; k < n; k++) {
    const i = indices[k];
    fare += cols.fare[i];
    dur += cols.duration[i];
    dist += cols.distance[i];
  }
  return {
    count: n,
    meanFare: fare / n,
    meanDuration: dur / n,
    meanDistance: dist / n,
  };
}

/** "A, B, C +N more" — keeps chips compact when a brush selects a wide set. */
function summarize(items) {
  return items.length <= 3
    ? items.join(", ")
    : `${items.slice(0, 3).join(", ")} +${items.length - 3} more`;
}

/**
 * Human-readable label for a filter value, for the active-filters bar.
 * `range` is the fare bin range needed for the fare dimension.
 */
export function describeFilter(dim, value, range) {
  if (value == null) return null;
  switch (dim) {
    case "fare":
      return `$${(range.lo + value[0] * range.width).toFixed(0)}–$${(
        range.lo +
        (value[1] + 1) * range.width
      ).toFixed(0)}`;
    case "hour": {
      const fmt = (h) => `${String(h % 24).padStart(2, "0")}:00`;
      const end = value[1] + 1;
      return `${fmt(value[0])}–${end === 24 ? "24:00" : fmt(end)}`;
    }
    case "borough":
      return summarize(value.map((b) => BOROUGHS[b]));
    case "pax":
      return value[0] === value[1]
        ? `${value[0] + 1} rider${value[0] + 1 === 1 ? "" : "s"}`
        : `${value[0] + 1}–${value[1] + 1} riders`;
    case "distance": {
      // Precision follows the bin width so the label stays chip/caption
      // compact: whole km when bins are ≥1 km wide, else one decimal.
      const fmt = (v) => (range.width >= 1 ? v.toFixed(0) : v.toFixed(1));
      const lo = range.lo + value[0] * range.width;
      const hi = range.lo + (value[1] + 1) * range.width;
      return `${fmt(lo)}–${fmt(hi)} km`;
    }
    case "cell": {
      const fmt = (c) => `${WEEKDAYS[Math.floor(c / HOURS)]} ${String(c % HOURS).padStart(2, "0")}:00`;
      return summarize(value.map(fmt));
    }
    case "geo": {
      // [minLat, maxLat, minLon, maxLon] — precision follows the span so a
      // tight brush still shows its extent.
      const dec = (span) => (span < 0.05 ? 3 : 2);
      return `${value[0].toFixed(dec(value[1] - value[0]))}–${value[1].toFixed(dec(value[1] - value[0]))} lat, ${value[2].toFixed(dec(value[3] - value[2]))}–${value[3].toFixed(dec(value[3] - value[2]))} lon`;
    }
    default:
      return null;
  }
}