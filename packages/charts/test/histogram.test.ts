import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import { histogramChart, histogramModel, autoTheme } from "../src/index.ts";
import type { ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const DATA: ChartData = {
	columns: [
		{ id: "fare", label: "Fare", role: "metric", format: { kind: "number" } },
	],
	rows: Array.from({ length: 40 }, (_, i) => [i % 10]),
};

test("histogramModel: uniform bins, counts sum to the total", () => {
	const m = histogramModel({ data: DATA, bins: 10 });
	assert.ok(m);
	assert.equal(m.total, 40);
	assert.equal(m.bins.length, 10);
	assert.equal(m.bins.reduce((s, b) => s + b.count, 0), 40);
	// Values 0..9 uniform over [0, 9]: every bin has 4.
	assert.deepEqual(m.bins.map((b) => b.count), [4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
	assert.equal(m.edges[0], 0);
	assert.equal(m.edges.at(-1), 9);
});

test("histogramModel: explicit edges bin inclusively on the closing edge", () => {
	const m = histogramModel({ data: DATA, bins: [0, 5, 10] });
	assert.ok(m);
	// Values 0..4 appear 4x each over 40 rows -> 20 per bin.
	assert.deepEqual(m.bins.map((b) => b.count), [20, 20]);
	const m2 = histogramModel({
		data: {
			columns: [{ id: "v", label: "v", role: "metric" }],
			rows: [[1], [2], [3]],
		},
		bins: [0, 2, 10],
	});
	assert.ok(m2);
	assert.deepEqual(m2.bins.map((b) => b.count), [1, 2], "1 in [0,2); 2 and 3 in the closing bin [2,10]");
	const m3 = histogramModel({
		data: {
			columns: [{ id: "v", label: "v", role: "metric" }],
			rows: [[10]],
		},
		bins: [0, 2, 10],
	});
	assert.ok(m3);
	assert.deepEqual(m3.bins.map((b) => b.count), [0, 1], "a value on the closing edge lands in the last bin");
});

test("histogramModel: nulls and non-numbers are skipped, never zero-filled", () => {
	const m = histogramModel({
		data: {
			columns: [{ id: "v", label: "v", role: "metric" }],
			rows: [[1], [null], ["x"], [3], [5]],
		},
		bins: 2,
	});
	assert.ok(m);
	assert.equal(m.total, 3, "only the numeric values count");
});

test("histogramModel: a single distinct value gets one centered bin", () => {
	const m = histogramModel({
		data: {
			columns: [{ id: "v", label: "v", role: "metric" }],
			rows: [[7], [7], [7]],
		},
		bins: 5,
	});
	assert.ok(m);
	assert.deepEqual(m.bins, [{ from: 6.5, to: 7.5, count: 3 }]);
});

test("histogramModel: missing column or no numeric data returns null", () => {
	assert.equal(histogramModel({ data: DATA, column: "nope" }), null);
	assert.equal(
		histogramModel({
			data: { columns: [{ id: "v", label: "v", role: "metric" }], rows: [[null]] },
		}),
		null,
	);
});

test("histogramChart renders bars over a nice count axis", (t) => {
	setupDom();
	const res = histogramChart({ data: DATA, bins: 5 });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.equal(svg.getAttribute("role"), "img");
	const bars = [...svg.querySelectorAll("rect")];
	assert.equal(bars.length, 5, "one bar per bin");
	// Counts are 8 each: equal heights.
	const heights = bars.map((r) => Number(r.getAttribute("height")));
	assert.ok(heights.every((h) => Math.abs(h - heights[0]!) < 0.01));
	// Bars use the theme's series color; grid lines the theme's grid color.
	assert.equal(bars[0]!.getAttribute("fill"), autoTheme().series(0));
	const texts = [...svg.querySelectorAll("text")].map((el) => el.textContent);
	assert.ok(texts.includes("0"), "axis labels include the domain start");
	assert.ok(texts.includes("9"), "axis labels include the domain end");
});

test("histogramChart renders an empty div when there is nothing to bin", () => {
	setupDom();
	const res = histogramChart({ data: DATA, column: "missing" });
	const host = document.createElement("div");
	mount(res, host);
	assert.equal(host.querySelector("svg"), null);
});