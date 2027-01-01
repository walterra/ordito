import { test } from "node:test";
import assert from "node:assert/strict";
import { mount } from "@orditojs/core";
import { barChart, autoTheme, tokenTheme } from "../src/index.ts";
import type { ChartData } from "../src/index.ts";
import { setupDom } from "./env.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

const DATA: ChartData = {
	columns: [
		{ id: "host", label: "Host", role: "dimension" },
		{ id: "requests", label: "Requests", role: "metric", format: { kind: "number", notation: "compact" } },
	],
	rows: [
		["edge-1", 12_400],
		["edge-2", 8_900],
		["edge-3", 2_300],
	],
};

test("barChart renders an SVG chart from columnar data, mounted the way consumers mount", (t) => {
	setupDom();
	const res = barChart({ data: DATA });
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.ok(svg, "an <svg> renders");
	assert.equal(svg.namespaceURI, SVG_NS);
	assert.equal(svg.getAttribute("role"), "img");
	assert.equal(svg.getAttribute("aria-label"), "Requests by Host");
	const viewBox = svg.getAttribute("viewBox")!;
	assert.match(viewBox, /^0 0 600 \d+$/);

	// One bar <g> per row, plus grid lines.
	const groups = svg.querySelectorAll("g");
	assert.equal(groups.length, 3);

	// Dimension labels and formatted value labels are present.
	const texts = [...svg.querySelectorAll("text")].map((el) => el.textContent);
	assert.ok(texts.includes("edge-1"));
	assert.ok(texts.includes("edge-3"));
	assert.ok(texts.includes("12.4K"), "compact notation formats the metric");

	// Bars scale to the nice domain max (12,400 * 1.02 -> niceMax 20,000... check a real value):
	// bar widths are proportional to values within a row.
	const bars = [...groups].map((g) => {
		const rects = g.querySelectorAll("rect");
		return Number(rects[1]!.getAttribute("width"));
	});
	assert.ok(bars[0]! > bars[1]!, "bigger value -> wider bar");
	assert.ok(bars[1]! > bars[2]!);
	const ratio = bars[2]! / bars[0]!;
	assert.ok(Math.abs(ratio - 2300 / 12400) < 0.01, "widths are proportional to values");

	// Theme-aware fills: currentColor-family inks, neutral rgba track, accent series colors.
	const firstBarFill = groups[0]!.querySelectorAll("rect")[1]!.getAttribute("fill");
	assert.equal(firstBarFill, autoTheme().series(0));
	const trackFill = groups[0]!.querySelectorAll("rect")[0]!.getAttribute("fill");
	assert.match(trackFill!, /^rgba\(127,127,127,/);
});

test("barChart with a token theme emits --ordito-chart-* vars on the root and var() fills", (t) => {
	setupDom();
	const theme = tokenTheme({ accents: ["#111111"] });
	const res = barChart({ data: DATA, theme });
	const svg = res.fragment.firstElementChild as SVGElement;
	assert.equal(svg.style.getPropertyValue("--ordito-chart-accent-0"), "#111111");
	const group = svg.querySelector("g")!;
	const bar = group.querySelectorAll("rect")[1]!;
	assert.equal(bar.getAttribute("fill"), "var(--ordito-chart-accent-0, #111111)");
	t.after(() => res.dispose());
});

test("barChart leaves host grid, track, and font variables inheritable", (t) => {
	setupDom();
	const host = document.createElement("div");
	host.style.setProperty("--ordito-chart-grid", "#abcdef");
	host.style.setProperty("--ordito-chart-track", "#123456");
	host.style.setProperty("--ordito-chart-font", "Host Font");
	const res = barChart({ data: DATA, theme: tokenTheme({ accents: ["#111111"] }) });
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.equal(svg.style.getPropertyValue("--ordito-chart-grid"), "");
	assert.equal(svg.style.getPropertyValue("--ordito-chart-track"), "");
	assert.equal(svg.style.getPropertyValue("--ordito-chart-font"), "");
	assert.equal(svg.querySelector("line")!.getAttribute("stroke"), "var(--ordito-chart-grid, rgba(127,127,127,0.18))");
	const track = svg.querySelector("g")!.querySelectorAll("rect")[0]!;
	assert.equal(track.getAttribute("fill"), "var(--ordito-chart-track, rgba(127,127,127,0.16))");
	assert.equal(svg.style.fontFamily, "var(--ordito-chart-font, inherit)");
	assert.equal(host.style.getPropertyValue("--ordito-chart-grid"), "#abcdef");
	assert.equal(host.style.getPropertyValue("--ordito-chart-track"), "#123456");
	assert.equal(host.style.getPropertyValue("--ordito-chart-font"), "Host Font");
});

test("barChart escape hatches: colorOf, class, style", (t) => {
	setupDom();
	const res = barChart({
		data: DATA,
		colorOf: (key) => (key === "edge-2" ? "#ff0000" : undefined),
		class: "chart-widget",
		style: "max-width:600px",
	});
	const svg = res.fragment.firstElementChild as SVGElement;
	const groups = [...svg.querySelectorAll("g")];
	assert.equal(groups[0]!.querySelectorAll("rect")[1]!.getAttribute("fill"), autoTheme().series(0));
	assert.equal(groups[1]!.querySelectorAll("rect")[1]!.getAttribute("fill"), "#ff0000");
	assert.equal(svg.getAttribute("class"), "chart-widget");
	t.after(() => res.dispose());
});

test("barChart picks columns by id or by role", (t) => {
	setupDom();
	const byRole = barChart({ data: DATA });
	const byId = barChart({ data: DATA, dimension: "host", metric: "requests" });
	assert.equal(byRole.fragment.childNodes.length, byId.fragment.childNodes.length);
	assert.ok(byRole.fragment.querySelector("svg"));
	t.after(() => {
		byRole.dispose();
		byId.dispose();
	});
});

test("barChart with no usable data renders an empty div", (t) => {
	setupDom();
	const res = barChart({ data: { columns: [], rows: [] } });
	const host = document.createElement("div");
	mount(res, host);
	assert.equal(host.firstElementChild?.tagName, "DIV");
	assert.equal(host.querySelector("svg"), null);
	t.after(() => res.dispose());
});

test("barChart edge cases: single row, all-null metric, degenerate width", (t) => {
	setupDom();
	const single = barChart({
		data: { columns: DATA.columns, rows: [["only", 7]] },
	});
	const singleHost = document.createElement("div");
	mount(single, singleHost);
	assert.equal(singleHost.querySelectorAll("g").length, 1);
	assert.match(singleHost.textContent ?? "", /7/);

	const allNull: ChartData = {
		columns: DATA.columns,
		rows: [
			["edge-1", null],
			["edge-2", null],
		],
	};
	const nulls = barChart({ data: allNull });
	const nullsHost = document.createElement("div");
	mount(nulls, nullsHost);
	const widths = [...nullsHost.querySelectorAll("g")].map((g) =>
		Number(g.querySelectorAll("rect")[1]!.getAttribute("width")),
	);
	assert.ok(widths.every((w) => w === 0), "null values are gaps: zero-width bars");
	assert.ok(widths.every((w) => Number.isFinite(w)));

	// A viewBox narrower than the label gutter must not produce negative geometry.
	const tiny = barChart({ data: DATA, width: 40, labelWidth: 100 });
	const tinyWidths = [...tiny.fragment.querySelectorAll("rect")].map((r) =>
		Number(r.getAttribute("width")),
	);
	assert.ok(tinyWidths.every((w) => w >= 0), "no negative rect widths");
	t.after(() => {
		single.dispose();
		nulls.dispose();
		tiny.dispose();
	});
});