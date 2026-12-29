/**
 * ordito dashboard — the dataset layer: binning, density grids, aggregate
 * stats, chip labels — and the trip crossfilter, built on @orditojs/charts.
 *
 * Pure data logic, importable from Node (tests) and from the browser app
 * (src/app.js). Nothing here touches the DOM or ordito internals: columns
 * are plain array-likes (typed arrays after decodeTable).
 *
 * ## Crossfilter
 *
 * The filter state and matching live in @orditojs/charts' `createCrossfilter`
 * (range / membership / box filters, AND-composition, exclude-self reads).
 * {@link createTripCrossfilter} wires the demo's seven dimensions onto it:
 *
 * - `fare`:    range filter over histogram bin indices
 * - `hour`:    range filter over bins 0..23
 * - `borough`: membership of selected borough ids
 * - `cell`:    membership of selected weekday×hour cells (wd * 24 + h)
 * - `geo`:     box filter [minLat, maxLat, minLon, maxLon] (map brush)
 * - `pax`:     range filter over rider-count bins (bin b = b passengers;
 *              bin 0 = passenger_count 0, TLC's "not reported" sentinel)
 * - `distance`: range filter over trip-distance (km) histogram bins
 *
 * Each chart filters on its OWN dimension and every OTHER chart reflects the
 * fully filtered set: read `cf.filteredIndices(excludeDim)` per chart — one
 * single pass each (classic crossfilter: a dimension is never filtered by
 * its own filter).
 */

import { createCrossfilter } from "@orditojs/charts";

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

/** Chart dimensions that carry a filter slot (chip order, clear-all). */
export const DIMENSIONS = ["fare", "hour", "borough", "cell", "geo", "pax", "distance"];

/**
 * Fixed lon/lat grid for the map's density binning: a 40×40 box covering the
 * five boroughs plus the JFK/LGA corridors. The box is a constant (not
 * data-derived) so full and filtered density always share geometry, and it
 * comfortably contains every RETAINED TLC zone centroid (the four boroughs +
 * the two airport zones; centroids span lat 40.559–40.900, lon -74.045–
 * -73.711 — see data/README.md), so every pickup lands in a density cell.
 */
export const GEO_GRID = Object.freeze({
  lon0: -74.06,
  lon1: -73.69,
  lat0: 40.54,
  lat1: 40.92,
  nx: 40,
  ny: 40,
});

/**
 * Number of histogram bins per continuous dimension. Fixed so full and
 * filtered charts always share geometry.
 */
export const FARE_BINS = 36;
export const DISTANCE_BINS = 30;
/** Rider-count bins: the REAL dataset's passenger_count runs 0–9 (0 is TLC's
 *  "not reported" sentinel — kept as-is, honestly), one bin per count. */
export const PAX_BINS = 10;
/** Bin geometry for the rider-count dimension: bin b covers pax = b
 *  (bin 0 = 0 reported passengers). */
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
 * - pax:      rider count (bin per integer value, clamped into 0..PAX_BINS-1)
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
      return Math.min(cols.passengers[i], PAX_BINS - 1);
    case "distance":
      return range ? rangeBin(cols.distance[i], range) : -1;
    default:
      throw new Error(`filters: unknown dimension "${dim}"`);
  }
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
 * `value` is a @orditojs/charts FilterValue (range / members / box); `range`
 * is the dimension's bin range where the label needs it (fare, distance).
 */
export function describeFilter(dim, value, range) {
  if (value == null) return null;
  switch (dim) {
    case "fare":
      return `$${(range.lo + value.lo * range.width).toFixed(0)}–$${(
        range.lo +
        (value.hi + 1) * range.width
      ).toFixed(0)}`;
    case "hour": {
      const fmt = (h) => `${String(h % 24).padStart(2, "0")}:00`;
      const end = value.hi + 1;
      return `${fmt(value.lo)}–${end === 24 ? "24:00" : fmt(end)}`;
    }
    case "borough":
      return summarize(value.values.map((b) => BOROUGHS[b]));
    case "pax":
      if (value.lo === value.hi) {
        return value.lo === 0
          ? "pax unreported"
          : `${value.lo} rider${value.lo === 1 ? "" : "s"}`;
      }
      return `${value.lo}–${value.hi} riders`;
    case "distance": {
      // Precision follows the bin width so the label stays chip/caption
      // compact: whole km when bins are ≥1 km wide, else one decimal.
      const fmt = (v) => (range.width >= 1 ? v.toFixed(0) : v.toFixed(1));
      const lo = range.lo + value.lo * range.width;
      const hi = range.lo + (value.hi + 1) * range.width;
      return `${fmt(lo)}–${fmt(hi)} km`;
    }
    case "cell": {
      const fmt = (c) => `${WEEKDAYS[Math.floor(c / HOURS)]} ${String(c % HOURS).padStart(2, "0")}:00`;
      return summarize(value.values.map(fmt));
    }
    case "geo": {
      // [minLat, maxLat, minLon, maxLon] — precision follows the span so a
      // tight brush still shows its extent.
      const [minLat, maxLat, minLon, maxLon] = value.box;
      const dec = (span) => (span < 0.05 ? 3 : 2);
      return `${minLat.toFixed(dec(maxLat - minLat))}–${maxLat.toFixed(dec(maxLat - minLat))} lat, ${minLon.toFixed(dec(maxLon - minLon))}–${maxLon.toFixed(dec(maxLon - minLon))} lon`;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// The trip crossfilter: the demo's columnar dataset on @orditojs/charts.
// ---------------------------------------------------------------------------

/**
 * A `ChartData.rows` shim over the decoded typed-array columns. The package
 * crossfilter is row-oriented, but materializing 200k×12 row arrays would
 * copy the whole decode buffer. The crossfilter only maps over `rows` once
 * (to precompute each dimension's keys), so this shim feeds it one empty row
 * per index: every dimension key below reads the typed-array columns
 * directly by row index (the same "key reads siblings by row index" pattern
 * the package's own geo example uses). `filteredRows()` is never called.
 */
function columnarRows(n) {
  const EMPTY_ROW = Object.freeze({});
  return {
    length: n,
    map(fn) {
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = fn(EMPTY_ROW, i, this);
      return out;
    },
  };
}

/**
 * Build the demo's crossfilter over `cols` (typed-array columns from
 * decodeTable) with fixed histogram geometry `fareRange` / `distRange`.
 *
 * Every dimension keys a row as its row index and matches against the
 * typed-array columns directly — binning included — so the hot path stays
 * one pass of cheap numeric reads per filter (no per-row array material-
 * ization, no closure-per-cell indirection beyond the package's own).
 * Filter values are the package's own: rangeFilter / membersFilter /
 * boxFilter (see @orditojs/charts).
 */
export function createTripCrossfilter(cols, { fareRange, distRange }) {
  const n = cols.fare.length;
  // The geo box needs pickup coordinates; datasets without them simply skip.
  const hasGeo = cols.lat !== undefined && cols.lon !== undefined;
  const data = {
    columns: [
      { id: "fare", label: "Fare" },
      { id: "hour", label: "Pickup hour" },
      { id: "borough", label: "Borough" },
      { id: "cell", label: "Weekday × hour" },
      { id: "geo", label: "Pickup location" },
      { id: "pax", label: "Passengers" },
      { id: "distance", label: "Trip distance" },
    ],
    rows: columnarRows(n),
  };
  const rowKey = (_value, i) => i;
  const inRangeBin = (v, range, f) => {
    const b = rangeBin(v, range);
    return b >= f.lo && b <= f.hi;
  };
  return createCrossfilter(data, [
    {
      id: "fare",
      key: rowKey,
      matches: (i, f) => inRangeBin(cols.fare[i], fareRange, f),
    },
    {
      id: "hour",
      key: rowKey,
      matches: (i, f) => cols.hour[i] >= f.lo && cols.hour[i] <= f.hi,
    },
    {
      id: "borough",
      key: rowKey,
      matches: (i, f) => f.values.includes(cols.borough[i]),
    },
    {
      id: "cell",
      key: rowKey,
      matches: (i, f) => f.values.includes(cols.weekday[i] * HOURS + cols.hour[i]),
    },
    {
      id: "geo",
      key: rowKey,
      matches: (i, f) => {
        if (!hasGeo) return true; // no coordinates: the dimension never applies
        const [minLat, maxLat, minLon, maxLon] = f.box;
        return (
          cols.lat[i] >= minLat && cols.lat[i] <= maxLat &&
          cols.lon[i] >= minLon && cols.lon[i] <= maxLon
        );
      },
    },
    {
      id: "pax",
      key: rowKey,
      matches: (i, f) => {
        const b = Math.min(cols.passengers[i], PAX_BINS - 1);
        return b >= f.lo && b <= f.hi;
      },
    },
    {
      id: "distance",
      key: rowKey,
      matches: (i, f) => inRangeBin(cols.distance[i], distRange, f),
    },
  ]);
}