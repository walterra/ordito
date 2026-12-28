import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import {
	mapChart,
	mapProjection,
	mapFeatures,
	autoTheme,
	type GeoFeature,
	type ChartData,
} from "../src/index.ts";
import { setupDom } from "./env.ts";

const SQUARE: GeoFeature = {
	type: "Feature",
	properties: { id: "a" },
	geometry: {
		type: "Polygon",
		coordinates: [
			[
				[-1, 1],
				[1, 1],
				[1, -1],
				[-1, -1],
				[-1, 1],
			],
		],
	},
};

const OTHER: GeoFeature = {
	type: "Feature",
	properties: { id: "b" },
	geometry: {
		type: "Polygon",
		coordinates: [
			[
				[3, 4],
				[5, 4],
				[5, 2],
				[3, 2],
				[3, 4],
			],
		],
	},
};

const POINT: GeoFeature = {
	type: "Feature",
	properties: { id: "p" },
	geometry: { type: "Point", coordinates: [0, 0] },
};

test("mapFeatures normalizes collections and bare lists", () => {
	assert.equal(mapFeatures([SQUARE]).length, 1);
	assert.equal(mapFeatures({ type: "FeatureCollection", features: [SQUARE, OTHER] }).length, 2);
});

test("mercator projection: north is up, equator sits mid-map, invert round-trips", () => {
	const proj = mapProjection([SQUARE, OTHER], { width: 200, height: 200, padding: 0 });
	const north = proj.project({ x: 0, y: 1 });
	const south = proj.project({ x: 0, y: -1 });
	assert.ok(north.y < south.y, "higher latitude renders higher (smaller y)");
	const mid = proj.project({ x: 0, y: 0 });
	assert.ok(Math.abs(mid.y - (north.y + south.y) / 2) < 0.01, "the equator is centered");
	// Round trip through invert.
	const back = proj.invert(north);
	assert.ok(Math.abs(back.x - 0) < 1e-9);
	assert.ok(Math.abs(back.y - 1) < 1e-9, `got ${back.y}`);
	// Fitted bounds span the plot.
	assert.ok(proj.bounds.minX <= -1 && proj.bounds.maxX >= 5);
});

test("pre-projected input skips the mercator step and inverts as identity-ish", () => {
	const proj = mapProjection([SQUARE], { width: 100, height: 100, padding: 0, projected: true });
	assert.deepEqual(proj.bounds, { minX: -1, minY: -1, maxX: 1, maxY: 1 });
	const p = proj.project({ x: -1, y: -1 });
	assert.deepEqual(proj.invert(p), { x: -1, y: -1 });
});

test("degenerate geometry still projects (no NaN paths)", () => {
	const proj = mapProjection([], { width: 100, height: 50 });
	const p = proj.project({ x: 0, y: 0 });
	assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

const DATA: ChartData = {
	columns: [
		{ id: "id", label: "Feature", role: "dimension" },
		{ id: "value", label: "Value", role: "metric" },
	],
	rows: [
		["a", 10],
		["b", 30],
	],
};

test("mapChart renders choropleth paths joined to a value table", (t) => {
	setupDom();
	const res = mapChart({ geo: [SQUARE, OTHER], data: DATA, column: "value", keyColumn: "id" });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.equal(svg.getAttribute("role"), "img");
	const paths = [...svg.querySelectorAll("path")];
	assert.equal(paths.length, 2);
	const theme = autoTheme();
	const fills = paths.map((p) => p.getAttribute("fill"));
	// a=10 -> ramp(0), b=30 -> ramp(1).
	assert.ok(fills.includes(theme.ramp(0)));
	assert.ok(fills.includes(theme.ramp(1)));
	const d = paths[0]!.getAttribute("d")!;
	assert.match(d, /^M[\d.-]+ [\d.-]+L/);
	assert.ok(d.endsWith("Z"), "rings close");
});

test("features without a value render neutral; points render circles", (t) => {
	setupDom();
	const res = mapChart({
		geo: [SQUARE, POINT],
		data: {
			columns: [
				{ id: "id", label: "id", role: "dimension" },
				{ id: "v", label: "v", role: "metric" },
			],
			rows: [["a", 5]],
		},
		column: "v",
		keyColumn: "id",
	});
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const theme = autoTheme();
	const paths = [...host.querySelectorAll("path")];
	assert.equal(paths[0]!.getAttribute("fill"), theme.ramp(0), "the joined feature ramps (single value: the floor)");
	const circle = host.querySelector("circle")!;
	assert.ok(circle, "the point feature renders a circle");
	assert.equal(circle.getAttribute("fill"), theme.series(0), "unjoined points get a series color");
});

test("a missing join leaves every feature neutral (never zero)", (t) => {
	setupDom();
	const res = mapChart({
		geo: [SQUARE],
		data: {
			columns: [
				{ id: "id", label: "id", role: "dimension" },
				{ id: "v", label: "v", role: "metric" },
			],
			rows: [["nope", 5]],
		},
		column: "v",
		keyColumn: "id",
	});
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	assert.equal(host.querySelector("path")!.getAttribute("fill"), autoTheme().surface());
});

test("mapChart renders an empty div with no features", () => {
	setupDom();
	const res = mapChart({ geo: [] });
	const host = document.createElement("div");
	mount(res, host);
	assert.equal(host.querySelector("svg"), null);
});

test("MultiPolygon features render every polygon", (t) => {
	setupDom();
	const multi: GeoFeature = {
		type: "Feature",
		properties: { id: "m" },
		geometry: {
			type: "MultiPolygon",
			coordinates: [
				[[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
				[[[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]],
			],
		},
	};
	const res = mapChart({ geo: [multi] });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	assert.equal(host.querySelectorAll("path").length, 2);
});