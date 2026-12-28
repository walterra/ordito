import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import { heatmapChart, heatmapModel, autoTheme, tokenTheme } from "../src/index.ts";
import type { ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const DATA: ChartData = {
	columns: [
		{ id: "hour", label: "Hour" },
		{ id: "day", label: "Day" },
		{ id: "trips", label: "Trips", role: "metric" },
	],
	rows: [
		[0, "Mon", 12],
		[1, "Mon", 30],
		[0, "Tue", 8],
		[1, "Tue", null], // a gap, never a zero
		[2, "Mon", 22],
	],
};

const OPTS = { data: DATA, xColumn: "hour", yColumn: "day", valueColumn: "trips" } as const;

test("heatmapModel resolves axes, cells, and the value range", () => {
	const m = heatmapModel(OPTS);
	assert.ok(m);
	assert.deepEqual(m.xs, ["0", "1", "2"], "x axis sorted numerically");
	assert.deepEqual(m.ys, ["Mon", "Tue"], "y axis sorted lexicographically");
	assert.equal(m.min, 8);
	assert.equal(m.max, 30);
	// Tue/1 is missing -> null, not 0.
	const gap = m.cells.find((c) => c.x === "1" && c.y === "Tue");
	assert.equal(gap!.value, null);
	assert.equal(m.cells.length, 6);
});

test("heatmapModel honors explicit axis order", () => {
	const m = heatmapModel({ ...OPTS, yOrder: ["Tue", "Mon"] });
	assert.ok(m);
	assert.deepEqual(m.ys, ["Tue", "Mon"]);
});

test("heatmapModel returns null when a column is missing or all values are non-numeric", () => {
	assert.equal(heatmapModel({ ...OPTS, valueColumn: "nope" }), null);
	assert.equal(
		heatmapModel({
			data: {
				columns: [
					{ id: "x", label: "x" },
					{ id: "y", label: "y" },
					{ id: "v", label: "v" },
				],
				rows: [["a", "b", null]],
			},
			xColumn: "x",
			yColumn: "y",
			valueColumn: "v",
		}),
		null,
	);
});

test("heatmapChart renders the grid with ramp fills and neutral gaps", (t) => {
	setupDom();
	const res = heatmapChart(OPTS);
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.equal(svg.getAttribute("role"), "img");
	const rects = [...svg.querySelectorAll("rect")];
	assert.equal(rects.length, 6, "one cell per grid position");
	const theme = autoTheme();
	// The Tue/1 gap is the neutral surface; the min/max cells use the ramp ends.
	const fills = rects.map((r) => r.getAttribute("fill"));
	assert.ok(fills.includes(theme.surface()), "missing cells render neutral");
	assert.ok(fills.includes(theme.ramp(0)), "the min cell is the ramp floor");
	assert.ok(fills.includes(theme.ramp(1)), "the max cell is the ramp ceiling");
	const texts = [...svg.querySelectorAll("text")].map((el) => el.textContent);
	assert.ok(texts.includes("Mon"));
	assert.ok(texts.includes("12"));
	assert.ok(!texts.includes("null"), "the gap has no label");
});

test("heatmap colors ride the token theme layer too", (t) => {
	setupDom();
	const tokens = tokenTheme({ ramp: (v) => `#ramp-${v.toFixed(2)}` });
	const res = heatmapChart({ ...OPTS, theme: tokens });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const fills = [...host.querySelectorAll("rect")].map((r) => r.getAttribute("fill"));
	assert.ok(fills.includes("#ramp-0.00"), "the palette's ramp is used verbatim");
	assert.ok(fills.includes("#ramp-1.00"));
});