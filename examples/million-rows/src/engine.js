/**
 * The query engine for the million-rows explorer — pure columnar code over
 * typed arrays, no DOM, no framework. This is the layer under test.
 *
 * The dataset lives as typed-array columns decoded zero-copy from an ordito
 * IPC buffer. A query is ONE pass over the columns producing an Int32Array
 * of matching row indices, optionally followed by a sort of that index set.
 * Filter state and sort state are immutable records (signal-friendly: every
 * change is a fresh object, so ordito's `computed` re-runs exactly when the
 * query inputs change).
 */

/** Column metadata shared by the engine, the table header and the rows. */
export const COLUMNS = [
  { key: "id", label: "row", width: 90, numeric: true },
  { key: "ts", label: "time", width: 168, numeric: true },
  { key: "sensor", label: "sensor", width: 104, numeric: true },
  { key: "site", label: "site", width: 82, numeric: true },
  { key: "value", label: "value", width: 100, numeric: true },
  { key: "status", label: "status", width: 104, numeric: true },
];

export const STATUS_LABELS = ["ok", "warn", "fault"];
// Presentation tokens live in the host theme; the fallbacks keep the pure
// engine usable on its own and in the standalone example.
export const STATUS_COLORS = [
  "var(--mr-ok, #8fb4c7)",
  "var(--mr-warn, #f0a32b)",
  "var(--mr-error, #f28c8c)",
];

/** A filter: an immutable record; `null` means "unrestricted". */
export function defaultFilter() {
  return {
    valueMin: null,
    valueMax: null,
    /** Bitmask over statuses: bit 0 = ok, bit 1 = warn, bit 2 = fault. */
    statusMask: 7,
    /** Sensor id (0..15) or null for all. */
    sensor: null,
    /** Site id (0..3) or null for all. */
    site: null,
  };
}

/** True when the filter keeps nothing restricted (matches everything). */
export function filterIsEmpty(filter) {
  return (
    filter.valueMin === null &&
    filter.valueMax === null &&
    filter.statusMask === 7 &&
    filter.sensor === null &&
    filter.site === null
  );
}

/** True when `row` passes every predicate of `filter` (reference impl). */
export function rowPasses(cols, i, filter) {
  if (!((filter.statusMask >> cols.status[i]) & 1)) return false;
  if (filter.sensor !== null && cols.sensor[i] !== filter.sensor) return false;
  if (filter.site !== null && cols.site[i] !== filter.site) return false;
  const v = cols.value[i];
  if (filter.valueMin !== null && v < filter.valueMin) return false;
  if (filter.valueMax !== null && v > filter.valueMax) return false;
  return true;
}

/** A sort: `{key: columnKey|null, dir: "asc"|"desc"}`; null key = natural. */
export function defaultSort() {
  return { key: "id", dir: "asc" };
}

/**
 * Run a query over the columns: one filtered pass producing row indices,
 * then an optional sort of the index set. All timings are in ms
 * (performance.now); they feed the perf HUD.
 *
 * @param cols the decoded typed-array columns {id, ts, sensor, site, value, status}
 * @param filter immutable filter record (see defaultFilter)
 * @param sort immutable sort record (see defaultSort)
 * @returns {{ids: Int32Array, matchCount: number,
 *            filterMs: number, sortMs: number, totalMs: number}}
 */
export function runQuery(cols, filter, sort) {
  const t0 = performance.now();
  const n = cols.id.length;

  // --- filter: a single pass over every column, index-producing only ------
  const scratch = new Int32Array(n);
  let count = 0;
  const { statusMask, sensor, site, valueMin, valueMax } = filter;
  const status = cols.status;
  const sens = cols.sensor;
  const sites = cols.site;
  const value = cols.value;
  for (let i = 0; i < n; i++) {
    if (!((statusMask >> status[i]) & 1)) continue;
    if (sensor !== null && sens[i] !== sensor) continue;
    if (site !== null && sites[i] !== site) continue;
    const v = value[i];
    if (valueMin !== null && v < valueMin) continue;
    if (valueMax !== null && v > valueMax) continue;
    scratch[count++] = i;
  }
  const t1 = performance.now();

  // --- sort: only when asked for; the id/natural case needs no comparator --
  let ids = count === n ? scratch : scratch.subarray(0, count);
  let sortMs = 0;
  if (sort.key !== null) {
    const t2 = performance.now();
    const sorted = ids.slice(); // copy: subarrays share the scratch buffer
    if (sort.key === "id") {
      // Row indices are produced ascending, so this is a native sort/reverse.
      if (sort.dir === "desc") sorted.reverse();
    } else {
      const col = cols[sort.key];
      const sign = sort.dir === "desc" ? -1 : 1;
      sorted.sort((a, b) => {
        const x = col[a];
        const y = col[b];
        return x === y ? 0 : x < y ? -sign : sign;
      });
    }
    ids = sorted;
    sortMs = performance.now() - t2;
  }

  return {
    ids,
    matchCount: ids.length,
    filterMs: t1 - t0,
    sortMs,
    totalMs: t1 - t0 + sortMs,
  };
}

/**
 * Position of `id` within `ids`, or -1. A linear scan over the typed array
 * (~1-2 ms for 1M entries) — this is what makes scroll anchoring cheap.
 */
export function findIndexById(ids, id) {
  for (let k = 0; k < ids.length; k++) {
    if (ids[k] === id) return k;
  }
  return -1;
}

/** One-line human description of a filter, for the toolbar readout. */
export function describeFilter(filter, sensorLabel = (s) => `S-${String(s + 1).padStart(2, "0")}`) {
  const parts = [];
  if (filter.valueMin !== null || filter.valueMax !== null) {
    const lo = filter.valueMin === null ? "−∞" : filter.valueMin.toFixed(1);
    const hi = filter.valueMax === null ? "∞" : filter.valueMax.toFixed(1);
    parts.push(`value ${lo}..${hi}`);
  }
  if (filter.statusMask !== 7) {
    const on = [];
    for (let b = 0; b < 3; b++) if ((filter.statusMask >> b) & 1) on.push(STATUS_LABELS[b]);
    parts.push(on.length === 0 ? "no status" : `status ${on.join("+")}`);
  }
  if (filter.sensor !== null) parts.push(sensorLabel(filter.sensor));
  if (filter.site !== null) parts.push(`site ${filter.site + 1}`);
  return parts.length === 0 ? "no filters" : parts.join(" · ");
}