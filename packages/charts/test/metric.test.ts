import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import { metricChart, autoTheme, tokenTheme } from "../src/index.ts";
import type { ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const DATA: ChartData = {
	columns: [
		{ id: "cpu", label: "CPU", role: "metric", format: { kind: "percent" } },
		{ id: "trend", label: "Trend" },
		{ id: "prev", label: "Previous" },
	],
	rows: [[0.42, [1, 2, 3], 0.3]],
};

test("metricChart renders the headline value with the column format", (t) => {
	setupDom();
	const res = metricChart({ data: DATA, value: "cpu" });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const text = host.textContent ?? "";
	assert.match(text, /CPU/, "the column label is the default title");
	assert.match(text, /42%/, "the value formats with the column's percent format");
	assert.equal(host.querySelector("svg"), null, "no sparkline without trend data");
});

test("metricChart draws the delta chip with theme colors", (t) => {
	setupDom();
	const theme = autoTheme();
	const res = metricChart({ data: DATA, value: "cpu", secondary: "prev", theme });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const text = host.textContent ?? "";
	assert.match(text, /▲/, "a rising delta points up");
	assert.match(text, /12%/, "the chip shows |delta| formatted");
	const chip = [...host.querySelectorAll("span")].find((s) => (s.textContent ?? "").includes("▲"))! as HTMLElement;
	// Style reaches the element through CSSOM (core's CSP-safe path), so assert
	// on the CSSOM properties, never the attribute. jsdom normalizes hex to rgb.
	assert.equal(chip.style.color, "rgb(180, 127, 30)");
	assert.equal(chip.style.background, "rgba(231, 182, 76, 0.18)");
});

test("metricChart delta points down for a falling value", (t) => {
	setupDom();
	const data: ChartData = {
		columns: DATA.columns,
		rows: [[0.3, [1, 2, 3], 0.42]],
	};
	const res = metricChart({ data, value: "cpu", secondary: "prev" });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	assert.match(host.textContent ?? "", /▼ 12%/);
});

test("metricChart sparkline maps the trend array to polyline + area", (t) => {
	setupDom();
	const theme = autoTheme();
	const res = metricChart({ data: DATA, value: "cpu", trend: "trend", theme });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const svg = host.querySelector("svg")!;
	assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
	assert.equal(svg.getAttribute("viewBox"), "0 0 100 26");
	const line = svg.querySelector("polyline")!;
	// [1,2,3] over 26px: y = 24 - (v-min)/span*20 -> 24, 14, 4; x = 0, 50, 100.
	assert.equal(line.getAttribute("points"), "0,24 50,14 100,4");
	assert.equal(line.getAttribute("stroke"), theme.series(0));
	const area = svg.querySelector("polygon")!;
	assert.equal(area.getAttribute("points"), `0,26 0,24 50,14 100,4 100,26`);
	assert.equal(area.getAttribute("fill"), theme.series(0));
});

test("metricChart honors title and format overrides", (t) => {
	setupDom();
	const res = metricChart({ data: DATA, value: "cpu", title: "Fleet CPU", format: { kind: "percent", maximumFractionDigits: 0 } });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	const text = host.textContent ?? "";
	assert.match(text, /Fleet CPU/);
	assert.match(text, /42%/);
	assert.doesNotMatch(text, /CPU$/, "the override title replaces the column label position");
});

test("metricChart applies token theme vars to its root", (t) => {
	setupDom();
	const theme = tokenTheme({ accents: ["#00BDA0"], ink: "#eee", surface: "#101010" });
	const res = metricChart({ data: DATA, value: "cpu", theme });
	const root = res.fragment.firstElementChild as HTMLElement;
	assert.equal(root.style.getPropertyValue("--ordito-chart-accent-0"), "#00BDA0");
	assert.equal(root.style.getPropertyValue("--ordito-chart-surface"), "#101010");
	t.after(() => res.dispose());
});

test("metricChart inherits host delta-track variables without shadowing them", (t) => {
	setupDom();
	const host = document.createElement("div");
	host.style.setProperty("--ordito-chart-delta-track-up", "#654321");
	const res = metricChart({ data: DATA, value: "cpu", secondary: "prev", theme: tokenTheme() });
	mount(res, host);
	t.after(() => res.dispose());

	const root = host.firstElementChild as HTMLElement;
	const chip = [...host.querySelectorAll("span")].find((s) => (s.textContent ?? "").includes("▲"))! as HTMLElement;
	assert.equal(root.style.getPropertyValue("--ordito-chart-delta-track-up"), "");
	assert.equal(chip.style.background, "var(--ordito-chart-delta-track-up, rgba(231,182,76,0.18))");
	assert.equal(host.style.getPropertyValue("--ordito-chart-delta-track-up"), "#654321");
});

test("metricChart edge cases: empty rows, missing column, flat/all-null trend, no secondary", (t) => {
	setupDom();
	const empty = metricChart({ data: { columns: DATA.columns, rows: [] }, value: "cpu" });
	assert.equal(empty.fragment.querySelector("div"), empty.fragment.firstElementChild);
	assert.equal(empty.fragment.querySelector("svg"), null);

	const missing = metricChart({ data: DATA, value: "nope" });
	assert.equal(missing.fragment.querySelector("svg"), null);

	const flat: ChartData = { columns: DATA.columns, rows: [[0.42, [7], 0.3]] }; // a single point is not a line
	const single = metricChart({ data: flat, value: "cpu", trend: "trend" });
	assert.equal(single.fragment.querySelector("svg"), null);

	const nullTrend: ChartData = { columns: DATA.columns, rows: [[0.42, null, 0.3]] };
	const nulls = metricChart({ data: nullTrend, value: "cpu", trend: "trend" });
	assert.equal(nulls.fragment.querySelector("svg"), null);

	const nullValue: ChartData = { columns: DATA.columns, rows: [[null, [1, 2, 3], 0.3]] };
	const gap = metricChart({ data: nullValue, value: "cpu", secondary: "prev" });
	assert.match(gap.fragment.textContent ?? "", /\(null\)/, "a null value prints as (null)");
	t.after(() => {
		empty.dispose();
		missing.dispose();
		single.dispose();
		nulls.dispose();
		gap.dispose();
	});
});