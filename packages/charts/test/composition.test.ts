import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import { compositionChart, barChart, metricChart, autoTheme, tokenTheme } from "../src/index.ts";
import type { ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const DATA: ChartData = {
	columns: [
		{ id: "host", label: "Host", role: "dimension" },
		{ id: "requests", label: "Requests", role: "metric" },
	],
	rows: [
		["edge-1", 12400],
		["edge-2", 8900],
	],
};

const METRIC_DATA: ChartData = {
	columns: [{ id: "cpu", label: "CPU", role: "metric", format: { kind: "percent" } }],
	rows: [[0.42]],
};

const samplePanels = () => [
	{ title: "Fleet CPU", kind: "metric" as const, view: metricChart({ data: METRIC_DATA, value: "cpu" }) },
	{ title: "By host", view: barChart({ data: DATA }) },
	{ view: barChart({ data: DATA }) },
];

test("compositionChart groups metric panels and chart panels into their grids", (t) => {
	setupDom();
	const res = compositionChart({ title: "Overview", panels: samplePanels() });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const section = host.querySelector("section")!;
	assert.equal(section.namespaceURI, "http://www.w3.org/1999/xhtml");
	assert.match(section.textContent ?? "", /Overview/);
	assert.match(section.textContent ?? "", /Fleet CPU/);
	assert.match(section.textContent ?? "", /By host/);

	// Two grids: the metric grid (display:grid) and the auto-fit chart grid.
	const grids = [...section.querySelectorAll("div")].filter((d) => {
		const style = (d as HTMLElement).style;
		return style.display === "grid" && style.gap === "8px";
	});
	assert.ok(grids.length >= 2, "a metric grid and a chart grid render");
	// Both charts and the metric render their content.
	assert.equal(section.querySelectorAll("svg").length >= 2, true);
});

test("compositionChart panels carry the theme's surface and border", (t) => {
	setupDom();
	const theme = autoTheme();
	const res = compositionChart({ panels: [{ view: barChart({ data: DATA }), wide: true }] });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const panel = (host.querySelector("section > div > div") as HTMLElement) ?? null;
	assert.ok(panel, "the chart panel renders");
	const style = panel!.style;
	assert.match(style.border, /rgba\(127, 127, 127, 0\.22\)|rgba\(127,127,127,0\.22\)/, style.border);
	assert.match(style.background, /rgba\(127, 127, 127, 0\.06\)|rgba\(127,127,127,0\.06\)/, style.background);
	assert.equal(style.gridColumn, "1 / -1", "a wide panel spans the row");
	void theme;
});

test("compositionChart applies token theme vars to its root", (t) => {
	setupDom();
	const theme = tokenTheme({ accents: ["#00BDA0"], surface: "#101010", border: "#333333" });
	const res = compositionChart({ panels: [{ view: barChart({ data: DATA }) }], theme });
	const root = res.fragment.firstElementChild as HTMLElement;
	assert.equal(root.style.getPropertyValue("--ordito-chart-accent-0"), "#00BDA0");
	assert.equal(root.style.getPropertyValue("--ordito-chart-surface"), "#101010");
	assert.equal(root.style.getPropertyValue("--ordito-chart-border"), "#333333");
	t.after(() => res.dispose());
});

test("compositionChart escapes: class, style, per-panel order preserved", (t) => {
	setupDom();
	const res = compositionChart({
		panels: [
			{ title: "One", view: barChart({ data: DATA }) },
			{ title: "Two", view: barChart({ data: DATA }) },
		],
		class: "dash",
		style: "margin-bottom:8px",
	});
	const root = res.fragment.firstElementChild as HTMLElement;
	assert.equal(root.getAttribute("class"), "dash");
	assert.match(root.style.cssText, /margin-bottom/);
	const host = document.createElement("div");
	mount(res, host);
	const titles = [...host.querySelectorAll("div")].map((d) => d.textContent).filter((x) => x === "One" || x === "Two");
	assert.deepEqual(titles, ["One", "Two"], "panels render in order");
	t.after(() => res.dispose());
});

test("compositionChart with no panels renders an empty div", (t) => {
	setupDom();
	const res = compositionChart({ panels: [] });
	assert.equal(res.fragment.firstElementChild!.tagName, "DIV");
	t.after(() => res.dispose());
});

test("compositionChart metric-only composition still renders the chart-free layout", (t) => {
	setupDom();
	const res = compositionChart({
		panels: [
			{ kind: "metric", view: metricChart({ data: METRIC_DATA, value: "cpu" }) },
			{ kind: "metric", view: metricChart({ data: METRIC_DATA, value: "cpu" }) },
		],
	});
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	assert.match(host.textContent ?? "", /42%/);
	assert.equal(host.querySelector("svg"), null, "no charts, no svgs");
});