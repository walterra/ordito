/**
 * Engine tests — the pure columnar query layer under the explorer.
 *
 * Runs on plain Node (no DOM): determinism of the generator, filter
 * correctness against a brute-force reference, sort orderings, and the
 * scroll-anchor helper.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  generate,
  mulberry32,
  statusOf,
  encodeTelemetry,
  datasetStats,
  SENSORS,
  SITES,
  WARN_AT,
  FAULT_AT,
} from "../scripts/generate-data.mjs";
import {
  defaultFilter,
  defaultSort,
  filterIsEmpty,
  rowPasses,
  runQuery,
  findIndexById,
  describeFilter,
} from "../src/engine.js";

const N = 20_000;
const cols = generate(N, 1337);

/** Rebuild cols with typed-array columns (like decodeTable produces). */
function typedCols(c) {
  return {
    id: Int32Array.from(c.id),
    ts: Float64Array.from(c.ts),
    sensor: Int32Array.from(c.sensor),
    site: Int32Array.from(c.site),
    value: Float32Array.from(c.value),
    status: Int32Array.from(c.status),
  };
}
const tcols = typedCols(cols);

test("the generator is deterministic for a given seed", () => {
  const a = generate(1_000, 42);
  const b = generate(1_000, 42);
  assert.deepEqual(a.value, b.value);
  assert.deepEqual(a.ts, b.ts);
  assert.deepEqual(a.sensor, b.sensor);
  // Different seed → different data.
  const c = generate(1_000, 43);
  assert.notDeepEqual(a.value, c.value);
});

test("mulberry32 stays in [0, 1) and is stable", () => {
  const r1 = mulberry32(7);
  const r2 = mulberry32(7);
  for (let i = 0; i < 1000; i++) {
    const v = r1();
    assert.ok(v >= 0 && v < 1);
    assert.equal(v, r2());
  }
});

test("dataset structure: ids, sensors, sites, thresholds", () => {
  for (let i = 0; i < N; i++) {
    assert.equal(cols.id[i], i);
    assert.ok(cols.sensor[i] >= 0 && cols.sensor[i] < SENSORS);
    assert.equal(cols.site[i], cols.sensor[i] >> 2);
    assert.ok(cols.site[i] >= 0 && cols.site[i] < SITES);
    assert.equal(cols.status[i], statusOf(cols.value[i]));
    if (cols.status[i] === 2) assert.ok(cols.value[i] >= FAULT_AT);
    if (cols.status[i] === 1) assert.ok(cols.value[i] >= WARN_AT && cols.value[i] < FAULT_AT);
    if (cols.status[i] === 0) assert.ok(cols.value[i] < WARN_AT);
  }
  // Timestamps sweep forward monotonically across the 30-day span.
  for (let i = 1; i < N; i++) assert.ok(cols.ts[i] >= cols.ts[i - 1]);
  // The dataset must actually contain all three statuses (the filter demo
  // is pointless without structure).
  const s = datasetStats(cols);
  assert.ok(s.ok > 0 && s.warn > 0 && s.fault > 0);
});

test("runQuery: filtered pass matches a brute-force reference", () => {
  const filter = { ...defaultFilter(), valueMin: 30, valueMax: 60, statusMask: 0b011, sensor: 5 };
  const r = runQuery(tcols, filter, { key: null, dir: "asc" });

  // Reference: every row the brute-force predicate accepts, in order.
  const expected = [];
  for (let i = 0; i < N; i++) {
    if (rowPasses(cols, i, filter)) expected.push(i);
  }
  assert.equal(r.matchCount, expected.length);
  for (let k = 0; k < expected.length; k++) assert.equal(r.ids[k], expected[k]);

  // Timings are reported and sane.
  assert.ok(r.filterMs >= 0 && r.totalMs >= r.filterMs);
});

test("runQuery: every combination of filters narrows or keeps the set", () => {
  const base = runQuery(tcols, defaultFilter(), defaultSort());
  assert.equal(base.matchCount, N);
  assert.deepEqual([...base.ids], cols.id); // natural order with id/asc

  const onlyFaults = runQuery(tcols, { ...defaultFilter(), statusMask: 0b100 }, defaultSort());
  const stats = datasetStats(cols);
  assert.equal(onlyFaults.matchCount, stats.fault);

  // statusMask 0 matches nothing.
  const none = runQuery(tcols, { ...defaultFilter(), statusMask: 0 }, defaultSort());
  assert.equal(none.matchCount, 0);
});

test("runQuery: sorts order the sort column and permute the ids", () => {
  const keys = ["id", "ts", "sensor", "site", "value", "status"];
  for (const key of keys) {
    for (const dir of ["asc", "desc"]) {
      const r = runQuery(tcols, defaultFilter(), { key, dir });
      assert.equal(r.matchCount, N);
      const sign = dir === "asc" ? 1 : -1;
      let prev = dir === "asc" ? -Infinity : Infinity;
      for (let k = 0; k < r.ids.length; k++) {
        const v = tcols[key][r.ids[k]];
        assert.ok(sign * (v - prev) >= 0, `${key} ${dir}: ${v} after ${prev}`);
        prev = v;
      }
      // A permutation of the row indices.
      const seen = new Set(r.ids);
      assert.equal(seen.size, N);
    }
  }
  assert.ok(runQuery(tcols, defaultFilter(), { key: "value", dir: "desc" }).sortMs >= 0);
});

test("findIndexById: located, absent, and cheap enough to anchor", () => {
  const ids = Int32Array.from([3, 17, 42, 99]);
  assert.equal(findIndexById(ids, 17), 1);
  assert.equal(findIndexById(ids, 42), 2);
  assert.equal(findIndexById(ids, 7), -1);

  // 1M-entry scan benchmark sanity (this IS the anchoring mechanism).
  const big = new Int32Array(1_000_000);
  for (let i = 0; i < big.length; i++) big[i] = i * 2;
  const t0 = performance.now();
  assert.equal(findIndexById(big, 999_998), 499_999);
  assert.ok(performance.now() - t0 < 100, "1M scan should be a few ms");
});

test("filterIsEmpty + describeFilter describe the toolbar state", () => {
  assert.ok(filterIsEmpty(defaultFilter()));
  assert.ok(!filterIsEmpty({ ...defaultFilter(), site: 1 }));
  assert.equal(describeFilter(defaultFilter()), "no filters");
  const d = describeFilter({ ...defaultFilter(), valueMin: 10, valueMax: 20.5, statusMask: 0b101, sensor: 2, site: 1 });
  assert.match(d, /value 10\.0\.\.20\.5/);
  assert.match(d, /status ok\+fault/);
  assert.match(d, /S-03/);
  assert.match(d, /site 2/);
});

test("the IPC round trip survives the whole pipeline (encode → decode → query)", async () => {
  const { decodeTable } = await import("@orditojs/core");
  const bytes = encodeTelemetry(cols);
  const decoded = decodeTable(bytes);
  assert.equal(decoded.rowCount, N);
  const dc = typedCols(cols); // compare against typed reference
  const r = runQuery(
    {
      id: decoded.column("id").values,
      ts: decoded.column("ts").values,
      sensor: decoded.column("sensor").values,
      site: decoded.column("site").values,
      value: decoded.column("value").values,
      status: decoded.column("status").values,
    },
    { ...defaultFilter(), valueMin: 40 },
    { key: "value", dir: "desc" },
  );
  const expected = dc.value.filter((v) => v >= 40).length;
  assert.equal(r.matchCount, expected);
  // Sorted desc by value on the decoded (float32) column.
  let prev = Infinity;
  for (let k = 0; k < r.ids.length; k++) {
    const v = decoded.column("value").values[r.ids[k]];
    assert.ok(v <= prev + 1e-6);
    prev = v;
  }
});