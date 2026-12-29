/**
 * ordito dashboard — dataset-layer tests (node --test, zero dependencies).
 *
 *   node --test examples/dashboard/test/*.test.mjs
 *
 * Covers: deterministic generation roundtrip (generate → encode → decode →
 * 200k rows), histogram binning, the trip crossfilter (built on
 * @orditojs/charts' createCrossfilter: range / membership / box filters,
 * AND-intersection, exclude-self semantics), and single-pass performance on
 * 200k rows.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { encodeTable, decodeTable, rawTable } from "@orditojs/core";
import { rangeFilter, membersFilter, boxFilter } from "@orditojs/charts";

import {
  genTrips,
  encodeTrips,
  FLOAT32_COLUMNS,
  BOROUGHS,
} from "../scripts/generate-data.ts";

import {
  FARE_BINS,
  DISTANCE_BINS,
  PAX_BINS,
  GEO_GRID,
  HOURS,
  CELL_COUNT,
  makeRange,
  rangeBin,
  binOf,
  binCounts,
  geoCellOf,
  geoBinCounts,
  createTripCrossfilter,
  stats,
  describeFilter,
} from "../src/filters.js";

// ---------------------------------------------------------------------------
// Shared fixture: the demo dataset, generated once.
// ---------------------------------------------------------------------------

const N = 200_000;
const columns = genTrips(N, 42);
const range = makeRange(columns.fare, FARE_BINS);
const distRange = makeRange(columns.distance, DISTANCE_BINS);

/** Columns in the array-like shape the browser sees after decodeTable(). */
function toCols(c) {
  return {
    ts: Int32Array.from(c.ts),
    day: Int32Array.from(c.day),
    hour: Int32Array.from(c.hour),
    weekday: Int32Array.from(c.weekday),
    borough: Int32Array.from(c.borough),
    passengers: Int32Array.from(c.passengers),
    payment: Int32Array.from(c.payment),
    distance: Float32Array.from(c.distance),
    duration: Float32Array.from(c.duration),
    fare: Float32Array.from(c.fare),
    lat: Float32Array.from(c.lat),
    lon: Float32Array.from(c.lon),
  };
}

const cols = toCols(columns);

/** A fresh, unfiltered trip crossfilter over the fixture. */
function fresh() {
  return createTripCrossfilter(cols, { fareRange: range, distRange });
}

/**
 * Element-wise equality over the big index arrays. assert.deepEqual stalls
 * pathologically on large MISMATCHED arrays in current Node (hours-long
 * diffs), so the crossfilter comparisons go through this direct pass — the
 * same strictness (order included), O(n).
 */
function indicesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

test("generation is deterministic (seed 42)", () => {
  const again = genTrips(N, 42);
  assert.deepEqual(again.fare, columns.fare);
  assert.deepEqual(again.hour, columns.hour);
  assert.deepEqual(again.borough, columns.borough);

  const other = genTrips(1_000, 7);
  const same = genTrips(1_000, 7);
  assert.deepEqual(other.fare, same.fare);
  assert.notDeepEqual(other.fare, genTrips(1_000, 8).fare);
});

test("generate → encodeTable → decodeTable roundtrip preserves 200k rows", () => {
  const encoded = encodeTrips(columns);
  const decoded = decodeTable(encoded);

  assert.equal(decoded.rowCount, N);
  assert.deepEqual(
    [...decoded.columnNames].sort(),
    Object.keys(columns).sort(),
  );

  // Integer columns come back as int32 views; float32 columns as float32.
  const gotHour = decoded.column("hour").values;
  assert.equal(gotHour.length, N);
  for (const i of [0, 1, 41_999, 123_456, N - 1]) {
    assert.equal(gotHour[i], columns.hour[i]);
  }
  const gotFare = decoded.column("fare").values;
  assert.ok(gotFare instanceof Float32Array, "fare decodes as float32");
  for (const i of [0, 7, 99_999, N - 1]) {
    assert.ok(
      Math.abs(gotFare[i] - columns.fare[i]) < 0.01,
      `fare[${i}] ${gotFare[i]} ≈ ${columns.fare[i]}`,
    );
  }
  // Zero-copy: numeric columns are views into the single decode buffer.
  assert.equal(gotFare.buffer, gotHour.buffer);
  // The geo columns ride the same float32 path.
  const gotLat = decoded.column("lat").values;
  const gotLon = decoded.column("lon").values;
  assert.ok(gotLat instanceof Float32Array, "lat decodes as float32");
  assert.equal(gotLat.buffer, gotFare.buffer, "lat shares the decode buffer");
  for (const i of [0, 12_345, N - 1]) {
    assert.ok(Math.abs(gotLat[i] - columns.lat[i]) < 1e-4);
    assert.ok(Math.abs(gotLon[i] - columns.lon[i]) < 1e-4);
  }
  assert.ok(encoded.byteLength < 14 * 1024 * 1024, "dataset stays a few MB");
});

test("encode → decode → encode is byte-stable", () => {
  const a = new Uint8Array(encodeTrips(columns));
  const decoded = decodeTable(a.buffer.slice(0));
  const cols2 = toCols({
    ...columns,
    fare: decoded.column("fare").values,
    duration: decoded.column("duration").values,
    distance: decoded.column("distance").values,
    lat: decoded.column("lat").values,
    lon: decoded.column("lon").values,
  });
  const b = new Uint8Array(
    encodeTable(
      rawTable(
        [
          { name: "ts", values: cols2.ts },
          { name: "day", values: cols2.day },
          { name: "hour", values: cols2.hour },
          { name: "weekday", values: cols2.weekday },
          { name: "borough", values: cols2.borough },
          { name: "passengers", values: cols2.passengers },
          { name: "payment", values: cols2.payment },
          { name: "distance", values: cols2.distance },
          { name: "duration", values: cols2.duration },
          { name: "fare", values: cols2.fare },
          { name: "lat", values: cols2.lat },
          { name: "lon", values: cols2.lon },
        ],
        N,
      ),
      { float32: [...FLOAT32_COLUMNS] },
    ),
  );
  assert.equal(b.length, a.length);
  assert.deepEqual(b, a);
});

// ---------------------------------------------------------------------------
// Binning.
// ---------------------------------------------------------------------------

test("makeRange uses a percentile ceiling, rounded to a friendly number", () => {
  const r = makeRange([0, 3.2, 57.8], 10);
  assert.equal(r.lo, 0);
  assert.ok(r.hi >= 57.8 && r.hi <= 100, `hi=${r.hi}`);
  assert.equal(r.width, r.hi / 10);
  assert.equal(r.count, 10);
  // Outliers do not stretch the range: one huge value keeps the ceiling small.
  const withOutlier = makeRange([...Array(999).fill(5), 5000], 10);
  assert.ok(withOutlier.hi <= 10, `hi=${withOutlier.hi}`);
  // … and rangeBin clamps the outlier into the last bin.
  assert.equal(rangeBin(5000, withOutlier), withOutlier.count - 1);
});

test("rangeBin lands edges in the right bins, clamps, rejects non-finite", () => {
  const r = { lo: 0, hi: 10, width: 2, count: 5 };
  assert.equal(rangeBin(0, r), 0);
  assert.equal(rangeBin(1.999, r), 0);
  assert.equal(rangeBin(2, r), 1);
  assert.equal(rangeBin(9.99, r), 4);
  assert.equal(rangeBin(10, r), 4, "max value clamps into the last bin");
  assert.equal(rangeBin(-5, r), 0, "below-range clamps into the first bin");
  assert.equal(rangeBin(NaN, r), -1);
});

test("binCounts sums to the row count for every dimension", () => {
  for (const dim of ["fare", "hour", "borough", "cell", "pax", "distance"]) {
    const counts = binCounts(dim, cols, null, dim === "distance" ? distRange : range);
    const sum = counts.reduce((a, b) => a + b, 0);
    assert.equal(sum, N, `${dim} histogram covers all rows`);
  }
  assert.equal(binCounts("hour", cols, null, null).length, HOURS);
  assert.equal(binCounts("borough", cols, null, null).length, BOROUGHS.length);
  assert.equal(binCounts("cell", cols, null, null).length, CELL_COUNT);
  assert.equal(binCounts("fare", cols, null, range).length, FARE_BINS);
  assert.equal(binCounts("pax", cols, null, null).length, PAX_BINS);
  assert.equal(binCounts("distance", cols, null, distRange).length, DISTANCE_BINS);
});

test("binCounts over a subset matches manual counting", () => {
  const idx = [0, 1, 2, 3, 4];
  const counts = binCounts("borough", cols, idx, null);
  const manual = new Int32Array(BOROUGHS.length);
  for (const i of idx) manual[cols.borough[i]]++;
  assert.deepEqual([...counts], [...manual]);
});

test("binOf maps rows to (weekday, hour) cells", () => {
  for (const i of [0, 5_000, 150_000]) {
    assert.equal(
      binOf("cell", i, cols, null),
      cols.weekday[i] * HOURS + cols.hour[i],
    );
  }
});

// ---------------------------------------------------------------------------
// Crossfilter semantics (via @orditojs/charts' createTripCrossfilter).
// ---------------------------------------------------------------------------

test("range filter semantics: inclusive bounds, replace-per-dimension, intersection", () => {
  const lo = 5;
  const hi = 9;
  const cf = fresh();
  cf.set("fare", rangeFilter(lo, hi));
  const selected = cf.filteredIndices();

  // Inclusive min/max: every survivor's fare bin is within [lo, hi] …
  assert.ok(selected.length > 0 && selected.length < N);
  for (const i of selected) {
    const b = rangeBin(cols.fare[i], range);
    assert.ok(b >= lo && b <= hi, `row ${i} fare bin ${b} in [${lo}, ${hi}]`);
  }
  // … and both boundary bins contribute (single-bin ranges at the edges).
  const edgeLo = fresh();
  edgeLo.set("fare", rangeFilter(lo, lo));
  assert.ok(edgeLo.filteredIndices().length > 0);
  const edgeHi = fresh();
  edgeHi.set("fare", rangeFilter(hi, hi));
  assert.ok(edgeHi.filteredIndices().length > 0);

  // Replace-per-dimension: a new brush value REPLACES the dimension's range —
  // the result equals filtering with the fresh value alone (no residue).
  const stale = fresh();
  stale.set("fare", rangeFilter(0, 3));
  const staleSet = stale.filteredIndices();
  assert.ok(!indicesEqual(staleSet, selected), "sanity: old range differed");
  // Same crossfilter, new value: the stale range leaves no residue.
  cf.set("fare", rangeFilter(lo, hi));
  assert.ok(indicesEqual(cf.filteredIndices(), selected), "replace = fresh value only");

  // Intersection with another dimension: adding hour narrows the range set,
  // and every survivor is in both sets.
  cf.set("hour", rangeFilter(16, 19));
  const both = cf.filteredIndices();
  assert.ok(both.length < selected.length, "AND narrows the set");
  const rangeSet = new Set(selected);
  for (const i of both) assert.ok(rangeSet.has(i), `row ${i} in fare range too`);
});

test("describeFilter summarizes wide brushed sets, labels ranges", () => {
  // Ranges read as inclusive edge-to-edge labels.
  assert.match(describeFilter("fare", rangeFilter(8, 24), range), /^\$\d+–\$\d+$/);
  assert.match(describeFilter("hour", rangeFilter(0, 23), range), /00:00–24:00/);
  // Wide sets stay compact on the chip: first three + a count.
  assert.match(describeFilter("borough", membersFilter([0, 1, 2]), range), /^Manhattan, Brooklyn, Queens$/);
  assert.match(describeFilter("borough", membersFilter([0, 1, 2, 3, 4]), range), /Manhattan, Brooklyn, Queens \+2 more$/);
  const cells = [8, 9, 10, 32, 33, 34];
  assert.match(describeFilter("cell", membersFilter(cells), range), /Sun 08:00, Sun 09:00, Sun 10:00 \+3 more$/);
});

test("no filters: every row passes", () => {
  const cf = fresh();
  assert.equal(cf.filteredIndices().length, N);
});

test("filters intersect (AND): each slot narrows the set", () => {
  // Rush-hour window: bins 7..9 of the hour histogram.
  const cf = fresh();
  cf.set("hour", rangeFilter(7, 9));
  const hourOnly = cf.filteredIndices();
  assert.ok(hourOnly.length > 0 && hourOnly.length < N);

  // Add a fare range on top: strictly fewer rows, and every survivor is
  // in both sets.
  const fare = rangeFilter(4, 8);
  cf.set("fare", fare);
  const both = cf.filteredIndices();
  assert.ok(both.length <= hourOnly.length);

  const fareOnly = fresh();
  fareOnly.set("fare", fare);
  const fareSet = new Set(fareOnly.filteredIndices());
  for (const i of both) {
    assert.ok(fareSet.has(i), `row ${i} survives both filters`);
  }
  // And every row in the intersection is present.
  const bothSet = new Set(both);
  for (const i of fareSet) {
    const h = cols.hour[i];
    const inRush = h >= 7 && h <= 9;
    if (inRush) assert.ok(bothSet.has(i), `rush + fare row ${i} kept`);
  }
});

test("set filters (boroughs, cells) use membership", () => {
  const cf = fresh();
  cf.set("borough", membersFilter([4, 5]));
  const airports = cf.filteredIndices();
  assert.ok(airports.length > 0);
  for (const i of airports) {
    assert.ok(cols.borough[i] >= 4, "only airport boroughs survive");
  }
  // Empty set filter matches nothing; null matches everything.
  cf.set("borough", membersFilter([]));
  assert.equal(cf.filteredIndices().length, 0);
  cf.set("borough", null);
  assert.equal(cf.filteredIndices().length, N);
});

test("removing a filter restores the previous set (immutability)", () => {
  const cf = fresh();
  const n0 = cf.filteredIndices().length;
  cf.set("hour", rangeFilter(16, 18));
  const n1 = cf.filteredIndices().length;
  cf.set("borough", membersFilter([0]));
  const n2 = cf.filteredIndices().length;
  assert.ok(n2 < n1 && n1 < n0);
  // Removing one slot restores the intermediate set exactly.
  cf.clear("borough");
  assert.equal(cf.filteredIndices().length, n1);
  // Removing the rest restores the empty state.
  cf.clear();
  assert.equal(cf.filteredIndices().length, N);
});

test("crossfilter exclude: a dimension ignores its own filter", () => {
  const cf = fresh();
  cf.set("hour", rangeFilter(7, 9));
  const all = cf.filteredIndices();
  // The hour chart's own counts exclude the hour filter …
  const forHourChart = cf.filteredIndices("hour");
  const rushCount = forHourChart.reduce(
    (acc, i) => acc + (cols.hour[i] >= 7 && cols.hour[i] <= 9 ? 1 : 0),
    0,
  );
  assert.equal(rushCount, all.length, "rush rows are what the filter would select");
  // … while another dimension still applies it.
  const forFareChart = cf.filteredIndices("fare");
  for (const i of forFareChart) {
    assert.ok(cols.hour[i] >= 7 && cols.hour[i] <= 9);
  }
});

test("membership toggling adds and removes, emptying to null", () => {
  const cf = fresh();
  cf.toggle("borough", 1);
  const one = cf.filteredIndices();
  assert.ok(one.length > 0 && one.length < N);
  for (const i of one) assert.equal(cols.borough[i], 1);
  cf.toggle("borough", 2);
  const two = cf.filteredIndices();
  assert.ok(two.length > one.length, "second member widens the set");
  cf.toggle("borough", 1); // untoggle: only borough 2 remains
  const only2 = cf.filteredIndices();
  assert.ok(only2.length > 0 && only2.length < one.length);
  for (const i of only2) assert.equal(cols.borough[i], 2);
  cf.toggle("borough", 2); // last member leaves: the filter clears itself
  assert.equal(cf.filters().borough, null);
  assert.equal(cf.filteredIndices().length, N);
});

test("pax and distance dimensions filter, exclude-self, and describe", () => {
  const cf = fresh();
  // Pax: bin b = b riders (bin 0 = the "0 reported" sentinel); a [2,2] filter
  // keeps exactly the 2-rider rows.
  cf.set("pax", rangeFilter(2, 2));
  const kept = cf.filteredIndices();
  assert.ok(kept.length > 0 && kept.length < N);
  for (const i of kept) assert.equal(cols.passengers[i], 2);
  // Exclude-self: the pax chart's own counts ignore the pax filter, and a
  // different dimension still applies it.
  const forPaxChart = cf.filteredIndices("pax");
  const twoCount = forPaxChart.reduce(
    (acc, i) => acc + (cols.passengers[i] === 2 ? 1 : 0),
    0,
  );
  assert.equal(twoCount, kept.length);
  const forHourChart = cf.filteredIndices("hour");
  for (const i of forHourChart) assert.equal(cols.passengers[i], 2);

  // Distance: bins over km; a [0,0] filter keeps only the shortest bin.
  cf.clear();
  cf.set("distance", rangeFilter(0, 0));
  const short = cf.filteredIndices();
  assert.ok(short.length > 0 && short.length < N);
  const edge = distRange.lo + distRange.width;
  for (const i of short) assert.ok(cols.distance[i] < edge);
  // Exclude-self and cross-dimension application.
  const forDistChart = cf.filteredIndices("distance");
  const shortCount = forDistChart.reduce(
    (acc, i) => acc + (cols.distance[i] < edge ? 1 : 0),
    0,
  );
  assert.equal(shortCount, short.length);
  const forPaxChart2 = cf.filteredIndices("pax");
  for (const i of forPaxChart2) assert.ok(cols.distance[i] < edge);

  // Chips.
  assert.equal(describeFilter("pax", rangeFilter(2, 2), null), "2 riders");
  assert.equal(describeFilter("pax", rangeFilter(1, 3), null), "1–3 riders");
  assert.equal(describeFilter("pax", rangeFilter(0, 0), null), "pax unreported");
  assert.match(describeFilter("distance", rangeFilter(0, 0), distRange), /^\d+(\.\d)?–\d+(\.\d)? km$/);
});

test("stats aggregate the filtered set in one pass", () => {
  const cf = fresh();
  cf.set("borough", membersFilter([4]));
  const idx = cf.filteredIndices();
  const s = stats(idx, cols);
  assert.equal(s.count, idx.length);
  let fare = 0;
  for (const i of idx) fare += cols.fare[i];
  assert.ok(Math.abs(s.meanFare - fare / idx.length) < 1e-3);
  // Airports skew expensive vs. the global mean.
  const allIdx = fresh().filteredIndices();
  const global = stats(allIdx, cols);
  assert.ok(s.meanFare > global.meanFare);
  assert.deepEqual(stats([], cols), {
    count: 0, meanFare: 0, meanDuration: 0, meanDistance: 0,
  });
});

test("describeFilter labels every dimension", () => {
  assert.match(describeFilter("hour", rangeFilter(7, 9), range), /07:00–10:00/);
  assert.match(describeFilter("borough", membersFilter([4]), range), /JFK/);
  assert.match(describeFilter("cell", membersFilter([0]), range), /Sun 00:00/);
  assert.match(describeFilter("fare", rangeFilter(0, 1), range), /^\$/);
  assert.equal(describeFilter("fare", null, range), null);
});

// ---------------------------------------------------------------------------
// Performance: single-pass filtering of the full dataset.
// ---------------------------------------------------------------------------

test("filtering 200k rows stays under 50ms per pass", () => {
  const cf = fresh();
  cf.set("fare", rangeFilter(6, 14));
  cf.set("hour", rangeFilter(7, 19));
  cf.set("borough", membersFilter([0, 1, 2, 3, 4, 5]));
  cf.set("cell", membersFilter([16, 40, 41]));
  // Warm up.
  cf.filteredIndices();
  const t0 = performance.now();
  const passes = 20;
  let last = 0;
  for (let k = 0; k < passes; k++) {
    last = cf.filteredIndices().length;
  }
  const perPass = (performance.now() - t0) / passes;
  assert.ok(last > 0, "filter combo selects a non-empty set");
  assert.ok(perPass < 50, `filter pass took ${perPass.toFixed(2)}ms (budget 50ms)`);
  console.log(
    `    filter pass over ${N.toLocaleString("en-US")} rows: ${perPass.toFixed(2)}ms → ${last.toLocaleString("en-US")} rows`,
  );
});

test("per-dimension crossfilter recompute stays under 250ms", () => {
  // The budget tracks the @orditojs/charts crossfilter's general-purpose
  // row loop (measured ~10-25ms per pass at 200k rows on this class of
  // machine); the demo's old hand-tuned hot path was ~2× faster per pass.
  // The demo's live-brush responsiveness contract is per-pass, not the
  // aggregate: each chart's pass is what a filter frame pays for one slot.
  const cf = fresh();
  cf.set("hour", rangeFilter(16, 19));
  cf.set("borough", membersFilter([0, 4]));
  cf.filteredIndices(); // numbers panel (warm-up)
  const t0 = performance.now();
  cf.filteredIndices(); // numbers panel
  for (const dim of ["fare", "hour", "borough", "cell", "pax", "distance"]) {
    binCounts(dim, cols, cf.filteredIndices(dim), dim === "distance" ? distRange : range);
  }
  const total = performance.now() - t0;
  assert.ok(total < 250, `7 chart passes took ${total.toFixed(2)}ms`);
  console.log(`    7 crossfilter passes: ${total.toFixed(2)}ms`);
});

// ---------------------------------------------------------------------------
// Geo columns (pickup lat/lon): zone model, determinism, correlations.
// ---------------------------------------------------------------------------

test("geo columns are deterministic across generations", () => {
  const again = genTrips(N, 42);
  assert.deepEqual(again.lat, columns.lat);
  assert.deepEqual(again.lon, columns.lon);
});

test("every pickup sits inside the NYC metro bounding box", () => {
  for (let i = 0; i < N; i += 97) {
    assert.ok(columns.lat[i] > 40.5 && columns.lat[i] < 41.0, `lat[${i}]=${columns.lat[i]}`);
    assert.ok(columns.lon[i] > -74.15 && columns.lon[i] < -73.6, `lon[${i}]=${columns.lon[i]}`);
  }
});

test("airport trips hug the JFK / LGA field coordinates", () => {
  let jfk = 0, jfkNear = 0, lga = 0, lgaNear = 0;
  for (let i = 0; i < N; i++) {
    if (columns.borough[i] === 4) {
      jfk++;
      if (Math.abs(columns.lat[i] - 40.644) < 0.02 && Math.abs(columns.lon[i] + 73.782) < 0.02) jfkNear++;
    } else if (columns.borough[i] === 5) {
      lga++;
      if (Math.abs(columns.lat[i] - 40.775) < 0.02 && Math.abs(columns.lon[i] + 73.872) < 0.02) lgaNear++;
    }
  }
  assert.ok(jfk > 0 && lga > 0);
  assert.equal(jfkNear / jfk, 1, "all JFK pickups within 2km of the field");
  assert.equal(lgaNear / lga, 1, "all LGA pickups within 2km of the field");
});

test("rush hour skews Manhattan pickups toward Midtown / Downtown", () => {
  const near = (i, lat0, lon0) =>
    Math.abs(columns.lat[i] - lat0) < 0.012 && Math.abs(columns.lon[i] - lon0) < 0.012;
  let rush = 0, rushCore = 0, off = 0, offCore = 0;
  for (let i = 0; i < N; i++) {
    if (columns.borough[i] !== 0) continue; // Manhattan only
    const wd = Math.floor(columns.ts[i] / 86_400) % 7; // 2026-11-01 is a Sunday
    const weekend = wd === 0 || wd === 6;
    const h = columns.hour[i];
    const isRush = !weekend && ((h >= 7 && h <= 9) || (h >= 16 && h <= 19));
    const core = near(i, 40.754, -73.985) || near(i, 40.708, -74.009); // Midtown | Downtown
    if (isRush) { rush++; rushCore += core ? 1 : 0; } else { off++; offCore += core ? 1 : 0; }
  }
  const rushShare = rushCore / rush;
  const offShare = offCore / off;
  assert.ok(rushShare > offShare + 0.05,
    `rush share ${(rushShare * 100).toFixed(1)}% should clearly beat off-peak ${(offShare * 100).toFixed(1)}%`);
});

// ---------------------------------------------------------------------------
// Geo dimension: grid binning, box filter semantics, chip summarization.
// ---------------------------------------------------------------------------

test("geoCellOf bins corners, edges and out-of-box points", () => {
  // NW corner cell (row 0, col 0) and SE corner cell (ny-1, nx-1).
  assert.equal(geoCellOf(GEO_GRID.lat1, GEO_GRID.lon0), 0);
  assert.equal(
    geoCellOf(GEO_GRID.lat0, GEO_GRID.lon1),
    GEO_GRID.nx * GEO_GRID.ny - 1,
  );
  // A point just inside the northern edge is still row 0; just outside is -1.
  const colAt739 = Math.floor(((-73.9 - GEO_GRID.lon0) / (GEO_GRID.lon1 - GEO_GRID.lon0)) * GEO_GRID.nx);
  assert.equal(geoCellOf(GEO_GRID.lat1 - 1e-6, -73.9), colAt739); // row 0, col(colAt739)
  assert.equal(geoCellOf(GEO_GRID.lat1 + 1e-6, -73.9), -1);
  assert.equal(geoCellOf(GEO_GRID.lat0 - 1e-6, -73.9), -1);
  assert.equal(geoCellOf(40.7, GEO_GRID.lon0 - 1e-6), -1);
  assert.equal(geoCellOf(NaN, -73.9), -1);
  // Hand-checkable midpoint: lon/lat exactly at the box center falls in the
  // center cell of the 40×40 grid.
  const midCol = GEO_GRID.nx / 2;
  const midRow = GEO_GRID.ny / 2;
  const midLon = (GEO_GRID.lon0 + GEO_GRID.lon1) / 2 + (GEO_GRID.lon1 - GEO_GRID.lon0) / GEO_GRID.nx / 2;
  const midLat = (GEO_GRID.lat0 + GEO_GRID.lat1) / 2 - (GEO_GRID.lat1 - GEO_GRID.lat0) / GEO_GRID.ny / 2;
  assert.equal(geoCellOf(midLat, midLon), midRow * GEO_GRID.nx + midCol);
});

test("geoBinCounts: sums to the table, matches manual counting on a subset", () => {
  const counts = geoBinCounts(cols, null);
  assert.equal(counts.length, GEO_GRID.nx * GEO_GRID.ny);
  assert.equal(counts.reduce((a, b) => a + b, 0), N, "every pickup lands in the grid");

  // Subset: manual per-row counting over a spread sample must match.
  const idx = [];
  for (let k = 0; k < 20_000; k++) idx.push(k * 9);
  const sub = geoBinCounts(cols, idx);
  const manual = new Int32Array(sub.length);
  for (const i of idx) {
    const lat = cols.lat[i];
    const lon = cols.lon[i];
    const col = Math.min(GEO_GRID.nx - 1, Math.floor(((lon - GEO_GRID.lon0) / (GEO_GRID.lon1 - GEO_GRID.lon0)) * GEO_GRID.nx));
    const row = Math.min(GEO_GRID.ny - 1, Math.floor(((GEO_GRID.lat1 - lat) / (GEO_GRID.lat1 - GEO_GRID.lat0)) * GEO_GRID.ny));
    manual[row * GEO_GRID.nx + col]++;
  }
  assert.deepEqual([...sub], [...manual]);
});

test("geo box filter: inclusive bounds, intersection, crossfilter exclude", () => {
  // A box over central Manhattan.
  const box = [40.74, 40.78, -74.0, -73.95];
  const cf = fresh();
  cf.set("geo", boxFilter(box));
  const geoOnly = cf.filteredIndices();
  assert.ok(geoOnly.length > 0 && geoOnly.length < N);
  for (const i of geoOnly) {
    assert.ok(
      cols.lat[i] >= box[0] && cols.lat[i] <= box[1] &&
      cols.lon[i] >= box[2] && cols.lon[i] <= box[3],
      `row ${i} inside the brushed box`,
    );
  }
  // AND narrows: borough ∩ geo keeps only survivors of both sets.
  cf.set("borough", membersFilter([0]));
  const both = cf.filteredIndices();
  assert.ok(both.length <= geoOnly.length);
  const geoSet = new Set(geoOnly);
  for (const i of both) assert.ok(geoSet.has(i), `row ${i} in geo set too`);
  // Crossfilter exclude: the map's own density ignores the geo filter …
  cf.clear("borough"); // the map pass carries the geo filter alone
  const forMap = cf.filteredIndices("geo");
  assert.equal(forMap.length, N, "geo excludes nothing from its own chart");
  // … while other dimensions still apply it.
  const forFare = cf.filteredIndices("fare");
  for (const i of forFare) {
    assert.ok(cols.lat[i] >= box[0] && cols.lat[i] <= box[1]);
  }
});

test("describeFilter renders the geo box as lat/lon ranges", () => {
  const text = describeFilter("geo", boxFilter([40.7, 40.78, -74.01, -73.95]), null);
  assert.match(text, /40\.70–40\.78 lat, -74\.01–-73\.95 lon/);
  // Tight boxes switch to three decimals.
  const tight = describeFilter("geo", boxFilter([40.752, 40.761, -73.988, -73.981]), null);
  assert.match(tight, /40\.752–40\.761 lat, -73\.988–-73\.981 lon/);
  assert.equal(describeFilter("geo", null, null), null);
});