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
});

/** Chart dimensions that carry a filter slot. */
export const DIMENSIONS = ["fare", "hour", "borough", "cell"];

/**
 * Number of histogram bins per continuous dimension. Fixed so full and
 * filtered charts always share geometry.
 */
export const FARE_BINS = 36;
export const DISTANCE_BINS = 30;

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
    default:
      throw new Error(`filters: unknown dimension "${dim}"`);
  }
}

/**
 * Single pass over the table: the indices of rows passing every filter slot
 * (except `exclude`, used to draw a chart's own unfiltered-by-itself bars).
 * `range` is the fare histogram range from {@link makeRange}.
 * Returns a Uint32Array of surviving row indices, in source order.
 *
 * Hot path: the dimension checks are inlined and set-dimensions become O(1)
 * membership lookups (Uint8Array flags), keeping a full pass over 200k rows
 * in the single-digit milliseconds.
 */
export function filteredIndices(cols, filters, range, exclude = null) {
  const n = cols.fare.length;
  const out = new Uint32Array(n);
  const { hour, weekday, borough, fare } = cols;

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
    out[w++] = i;
  }
  return w === n ? out : out.subarray(0, w);
}

/**
 * Histogram counts for one dimension over `indices` (or the whole table when
 * indices is null). Returns an Int32Array of length = the dimension's bin
 * count. One pass over the indices.
 */
export function binCounts(dim, cols, indices, range) {
  const count =
    dim === "hour" ? HOURS : dim === "borough" ? BOROUGHS.length : dim === "cell" ? CELL_COUNT : range.count;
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
    case "cell": {
      const fmt = (c) => `${WEEKDAYS[Math.floor(c / HOURS)]} ${String(c % HOURS).padStart(2, "0")}:00`;
      return summarize(value.map(fmt));
    }
    default:
      return null;
  }
}