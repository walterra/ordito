/**
 * Crossfilter primitive tests: filter state, AND-composition, the
 * exclude-self rule (a chart's own dimension unfiltered by itself), reactive
 * reads through ordito signals, membership toggling, box keys, and
 * describeSelection.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computed, effect } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import {
	createCrossfilter,
	describeSelection,
	rangeFilter,
	membersFilter,
	boxFilter,
} from "../src/crossfilter.ts";
import type { ChartData } from "../src/index.ts";

const DATA: ChartData = {
	columns: [
		{ id: "borough", label: "Borough" },
		{ id: "fare", label: "Fare" },
		{ id: "lat", label: "Lat" },
		{ id: "lon", label: "Lon" },
	],
	rows: [
		["Manhattan", 12, 40.75, -73.98],
		["Brooklyn", 30, 40.65, -73.95],
		["Queens", 8, 40.72, -73.8],
		["Brooklyn", 55, 40.58, -73.95],
		["Manhattan", 22, null, null],
	],
};

test("no filters: every row passes", () => {
	const cf = createCrossfilter(DATA, [{ id: "fare" }]);
	assert.deepEqual(cf.filteredIndices(), [0, 1, 2, 3, 4]);
	assert.equal(cf.filteredRows().length, 5);
});

test("range filters select inclusively and rows without a value never pass", () => {
	const cf = createCrossfilter(DATA, [{ id: "fare" }]);
	cf.set("fare", rangeFilter(10, 25));
	// 12, 22 pass; 30, 55, 8 fail. Row 4 (fare 22, no geo) passes.
	assert.deepEqual(cf.filteredIndices(), [0, 4]);
});

test("membership filters and toggling", () => {
	const cf = createCrossfilter(DATA, [{ id: "borough" }]);
	cf.toggle("borough", "Brooklyn");
	assert.deepEqual(cf.filteredIndices(), [1, 3]);
	cf.toggle("borough", "Queens");
	assert.deepEqual(cf.filteredIndices(), [1, 2, 3]);
	cf.toggle("borough", "Queens"); // untoggle
	assert.deepEqual(cf.filteredIndices(), [1, 3]);
	cf.toggle("borough", "Brooklyn"); // last member leaves: the filter clears itself
	assert.deepEqual(cf.filteredIndices(), [0, 1, 2, 3, 4]);
	assert.equal(cf.filters().borough, null);
});

test("filters combine with AND across dimensions", () => {
	const cf = createCrossfilter(DATA, [{ id: "borough" }, { id: "fare" }]);
	cf.set("borough", membersFilter(["Brooklyn", "Manhattan"]));
	cf.set("fare", rangeFilter(10, 25));
	// Manhattan 12 (row 0) and Manhattan 22 (row 4) pass; Brooklyn fares fail.
	assert.deepEqual(cf.filteredIndices(), [0, 4]);
});

test("exclude-self: a chart's own dimension is unfiltered by its own filter", () => {
	const cf = createCrossfilter(DATA, [{ id: "borough" }, { id: "fare" }]);
	cf.set("borough", membersFilter(["Brooklyn"]));
	cf.set("fare", rangeFilter(10, 25));
	// Fully filtered (both dimensions apply): the Brooklyn rows have fares
	// 30/55, so nothing passes.
	assert.deepEqual(cf.filteredIndices(), []);
	// The borough chart draws unfiltered by the borough filter (fare applies):
	// fares 12 and 22 -> rows 0, 4.
	assert.deepEqual(cf.filteredIndices("borough"), [0, 4]);
	// The fare chart draws unfiltered by the fare filter (borough applies):
	// Brooklyn rows -> 1, 3.
	assert.deepEqual(cf.filteredIndices("fare"), [1, 3]);
});

test("box filters over [a, b] pair keys (geo-style dimensions)", () => {
	// A geo dimension keys each row as a [lat, lon] pair read from sibling
	// columns (the key fn receives the row index).
	const geo = (value: import("../src/index.ts").Cell, i: number): unknown => {
		const lat = DATA.rows[i]![2];
		const lon = DATA.rows[i]![3];
		return typeof lat === "number" && typeof lon === "number" ? [lat, lon] : null;
	};
	const cf = createCrossfilter(DATA, [{ id: "pos", column: "lat", key: geo }]);
	cf.set("pos", boxFilter([40.6, 40.8, -74, -73.9]));
	// Row 0 (40.75, -73.98) and row 1 (40.65, -73.95) land in the box; row 2's
	// longitude (-73.8) is east of it; row 3 is south; row 4 has no coords.
	assert.deepEqual(cf.filteredIndices(), [0, 1]);
});

test("clear: one dimension or all", () => {
	const cf = createCrossfilter(DATA, [{ id: "a", column: "fare" }, { id: "b", column: "borough" }]);
	cf.set("a", rangeFilter(1, 100));
	cf.set("b", membersFilter(["Brooklyn"]));
	cf.clear("a");
	assert.equal(cf.filters().a, null);
	assert.notEqual(cf.filters().b, null);
	cf.clear();
	assert.deepEqual(cf.filteredIndices(), [0, 1, 2, 3, 4]);
});

test("filters() is reactive: an effect re-runs when a filter lands", async () => {
	const cf = createCrossfilter(DATA, [{ id: "fare" }]);
	const seen: number[][] = [];
	const derived = computed(() => cf.filteredIndices());
	effect(() => {
		seen.push(derived());
	});
	await settle();
	cf.set("fare", rangeFilter(20, 60));
	await settle();
	// Fares 30 (row 1), 55 (row 3), 22 (row 4) fall in [20, 60].
	assert.deepEqual(seen.at(-1), [1, 3, 4]);
	assert.equal(seen.length >= 2, true);
});

test("column picking by id and custom key functions (bin indices)", () => {
	const cf = createCrossfilter(DATA, [
		{ id: "fareBin", column: "fare", key: (v) => (typeof v === "number" ? Math.floor(v / 10) : null) },
	]);
	cf.set("fareBin", rangeFilter(1, 2)); // bins 10-19, 20-29
	assert.deepEqual(cf.filteredIndices(), [0, 4]); // fares 12, 22
});

test("describeSelection labels ranges, boxes, and memberships", () => {
	assert.equal(describeSelection(null), null);
	assert.equal(describeSelection(rangeFilter(3, 9)), "3–9");
	assert.equal(describeSelection(boxFilter([1, 2, 3, 4])), "1–2, 3–4");
	assert.equal(describeSelection(membersFilter(["A", "B"])), "A, B");
	assert.equal(
		describeSelection(membersFilter(["A", "B", "C", "D", "E"])),
		"A, B, C +2 more",
	);
});