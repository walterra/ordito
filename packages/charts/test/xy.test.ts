import { test } from "node:test";
import assert from "node:assert/strict";
import { mount, type TemplateResult } from "@orditojs/core";
import { lineChart, areaChart, autoTheme, tokenTheme } from "../src/index.ts";
import type { Cell, ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const HOUR = 3_600_000;
const t0 = Date.UTC(2026, 0, 1, 0, 0);

const DATA: ChartData = {
	columns: [
		{ id: "t", label: "Time", role: "x" },
		{ id: "a", label: "Alpha", role: "metric" },
		{ id: "b", label: "Beta", role: "metric" },
	],
	rows: [
		[new Date(t0).toISOString(), 1, 2],
		[new Date(t0 + HOUR).toISOString(), 3, null],
		[new Date(t0 + 2 * HOUR).toISOString(), 2, 5],
	],
};

const svgOf = (res: { fragment: DocumentFragment }): SVGElement => res.fragment.querySelector("svg")!;

test("lineChart renders multi-series lines in the SVG namespace with a legend", (t) => {
	setupDom();
	const res = lineChart({ data: DATA });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const svg = host.querySelector("svg")!;
	assert.equal(svg.namespaceURI, SVG_NS);
	assert.equal(svg.getAttribute("aria-label"), "Alpha, Beta");
	const text = host.textContent ?? "";
	assert.match(text, /Alpha/);
	assert.match(text, /Beta/);
	assert.match(text, /00:00/, "the time axis prints HH:MM labels");
	assert.match(text, /02:00/);
});

test("lineChart breaks the line at nulls — gaps are not zeros", (t) => {
	setupDom();
	const res = lineChart({ data: DATA });
	const svg = svgOf(res);
	// Alpha has no nulls: one polyline. Beta has a gap in the middle: two.
	const polylines = [...svg.querySelectorAll("polyline")];
	assert.equal(polylines.length, 3);
	const alpha = polylines.find((p) => p.getAttribute("stroke") === autoTheme().series(0))!;
	assert.equal(alpha.getAttribute("points")!.split(" ").length, 3);
	const betaPolys = polylines.filter((p) => p.getAttribute("stroke") === autoTheme().series(1));
	assert.equal(betaPolys.length, 2);
	assert.equal(betaPolys[0]!.getAttribute("points")!.split(" ").length, 1);
	assert.equal(betaPolys[1]!.getAttribute("points")!.split(" ").length, 1);
	t.after(() => res.dispose());
});

test("areaChart draws an area polygon plus its line per segment", (t) => {
	setupDom();
	const res = areaChart({ data: DATA });
	const svg = svgOf(res);
	// Alpha: 1 segment; Beta: 2 segments — three polygons, three polylines.
	assert.equal(svg.querySelectorAll("polygon").length, 3);
	assert.equal(svg.querySelectorAll("polyline").length, 3);
	t.after(() => res.dispose());
});

test("mismatched units get their own lanes on one x axis", (t) => {
	setupDom();
	const data: ChartData = {
		columns: [
			{ id: "t", label: "Time", role: "x" },
			{ id: "deg", label: "Degrees", role: "metric" },
			{ id: "pct", label: "Utilization", role: "metric", format: { kind: "percent" } },
		],
		rows: DATA.rows.map((r) => [r[0] as Cell, r[1] as Cell, 0.4 as Cell]),
	};
	const res = lineChart({ data });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const svgs = [...host.querySelectorAll("svg")];
	assert.equal(svgs.length, 2, "one lane per unit");
	// x labels print on the last lane only: exactly one axis prints HH:MM.
	const withTime = svgs.filter((s) => (s.textContent ?? "").includes("00:00"));
	assert.equal(withTime.length, 1);
	// The percent lane formats its ticks as percents.
	const pctLane = svgs.find((s) => (s.textContent ?? "").includes("%"));
	assert.ok(pctLane, "a percent lane shows percent tick labels");
});

test("y ticks are nice numbers and grid lines ride the theme", (t) => {
	setupDom();
	const theme = autoTheme();
	const res = lineChart({ data: DATA, theme });
	const svg = svgOf(res);
	const texts = [...svg.querySelectorAll("text")].map((el) => el.textContent);
	// yMax = niceMax(5 * 1.02) = 10 -> ticks 0, 5, 10.
	assert.ok(texts.includes("0") && texts.includes("5") && texts.includes("10"), texts.join(","));
	const lines = [...svg.querySelectorAll("line")];
	assert.ok(lines.length >= 3);
	assert.equal(lines[0]!.getAttribute("stroke"), theme.grid());
	t.after(() => res.dispose());
});

test("explicit series selection, colorOf, and legend=false", (t) => {
	setupDom();
	const res = lineChart({
		data: DATA,
		series: [{ column: "a" }],
		colorOf: (id) => (id === "a" ? "#ff0000" : undefined),
		legend: false,
	});
	const svg = svgOf(res);
	assert.equal(svg.querySelectorAll("polyline").length, 1);
	assert.equal(svg.querySelector("polyline")!.getAttribute("stroke"), "#ff0000");
	const host = document.createElement("div");
	mount(res, host);
	assert.doesNotMatch(host.textContent ?? "", /Alpha|Beta/);
	t.after(() => res.dispose());
});

test("numeric x axis prints numeric tick labels", (t) => {
	setupDom();
	const data: ChartData = {
		columns: [
			{ id: "x", label: "X" },
			{ id: "y", label: "Y" },
		],
		rows: [
			[0, 1],
			[50, 3],
			[100, 2],
		],
	};
	const res = lineChart({ data });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const text = host.textContent ?? "";
	assert.match(text, /0/);
	assert.match(text, /100/);
});

test("token theme colors flow to series strokes and vars land on the root", (t) => {
	setupDom();
	const theme = tokenTheme({ accents: ["#111111"] });
	const res = lineChart({ data: DATA, theme });
	const root = res.fragment.firstElementChild as HTMLElement;
	assert.equal(root.style.getPropertyValue("--ordito-chart-accent-0"), "#111111");
	const svg = svgOf(res);
	const stroke = svg.querySelector("polyline")!.getAttribute("stroke");
	assert.equal(stroke, "var(--ordito-chart-accent-0, #111111)");
	t.after(() => res.dispose());
});

test("xy edge cases: empty rows, missing x column, no series, all-null series, single point, degenerate x", (t) => {
	setupDom();
	const mk = (res: TemplateResult): HTMLElement => {
		const host = document.createElement("div");
		mount(res, host);
		return host;
	};
	const empty = lineChart({ data: { columns: DATA.columns, rows: [] } });
	assert.equal(empty.fragment.firstElementChild!.tagName, "DIV");

	const missingX = lineChart({ data: DATA, x: "nope" });
	assert.equal(missingX.fragment.firstElementChild!.tagName, "DIV");

	const noSeries = lineChart({
		data: {
			columns: [
				{ id: "t", label: "T" },
				{ id: "s", label: "S", type: "string" },
			],
			rows: [["a", "x"]],
		},
	});
	assert.equal(noSeries.fragment.firstElementChild!.tagName, "DIV");

	const allNull: ChartData = {
		columns: DATA.columns,
		rows: DATA.rows.map((r) => [r[0] as Cell, null as Cell, null as Cell]),
	};
	// Default series detection finds no numeric column: an honest empty chart.
	const noUsable = lineChart({ data: allNull });
	assert.equal(noUsable.fragment.firstElementChild!.tagName, "DIV");
	// With an explicit series the axes still render — gaps, not zeros.
	const nulls = lineChart({ data: allNull, series: [{ column: "a" }, { column: "b" }] });
	const nullsHost = mk(nulls);
	assert.ok(nullsHost.querySelector("svg"), "the axes still render");
	assert.equal(nullsHost.querySelectorAll("polyline").length, 0, "no marks for an all-null series");

	const single: ChartData = {
		columns: DATA.columns,
		rows: [[DATA.rows[0]![0] as Cell, 1 as Cell, 2 as Cell]],
	};
	const one = lineChart({ data: single });
	const oneHost = mk(one);
	assert.ok(oneHost.querySelector("polyline"), "a single point still renders its mark");

	const degenerateX: ChartData = {
		columns: DATA.columns,
		rows: [
			["2026-01-01T00:00:00Z", 1 as Cell, 2 as Cell],
			["2026-01-01T00:00:00Z", 2 as Cell, 3 as Cell],
		],
	};
	const degen = lineChart({ data: degenerateX });
	assert.ok(degen.fragment.querySelector("svg"), "a zero-width x domain renders");
	t.after(() => {
		empty.dispose();
		missingX.dispose();
		noSeries.dispose();
		noUsable.dispose();
		nulls.dispose();
		one.dispose();
		degen.dispose();
	});
});