import { test } from "node:test";
import assert from "node:assert/strict";
import { html, mount, signal } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import { graphChart, tokenTheme } from "../src/index.ts";
import { setupDom } from "./env.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

test("graphChart renders manual nodes, edges, labels, accessibility text, and pulse", (t) => {
	setupDom();
	const res = graphChart({
		viewBox: "0 0 200 100",
		title: "Graph title",
		description: "Graph description",
		titleId: "graph-title",
		descriptionId: "graph-description",
		ariaLabelledBy: "graph-title graph-description",
		class: "graph-widget",
		nodes: [
			{ id: "a", x: 10, y: 20, width: 50, height: 30, kicker: "K", label: "A", lines: ["one", "two"], active: true },
			{ id: "b", x: 120, y: 50, label: "B", lines: ["x", "y"], valueOffsetY: 58, lineHeight: 10 },
		],
		edges: [
			{ from: "a", to: "b", path: "M60 35 L120 65", label: "link", labelX: 80, labelY: 30, active: true },
		],
		pulse: { x: 40, y: 50, opacity: 0.5 },
	});
	t.after(() => res.dispose());

	const svg = res.fragment.firstElementChild as SVGElement;
	assert.equal(svg.namespaceURI, SVG_NS);
	assert.equal(svg.getAttribute("viewBox"), "0 0 200 100");
	assert.equal(svg.getAttribute("class"), "graph-widget");
	assert.equal(svg.getAttribute("aria-labelledby"), "graph-title graph-description");
	assert.equal(svg.querySelector("title")?.textContent, "Graph title");
	assert.equal(svg.querySelector("desc")?.textContent, "Graph description");

	const nodes = svg.querySelectorAll("g.ordito-graph-node");
	assert.equal(nodes.length, 2);
	const rect = nodes[0]!.querySelector("rect")!;
	assert.equal(rect.getAttribute("x"), "10");
	assert.equal(rect.getAttribute("y"), "20");
	assert.equal(rect.getAttribute("width"), "50");
	assert.equal(rect.getAttribute("height"), "30");
	assert.equal(nodes[0]!.getAttribute("data-active"), "true");
	const texts = [...nodes[0]!.querySelectorAll("text")].map((el) => el.textContent);
	assert.deepEqual(texts, ["K", "A", "one", "two"]);
	const secondaryLines = [...nodes[1]!.querySelectorAll("text")].slice(-2);
	assert.deepEqual(secondaryLines.map((el) => el.getAttribute("y")), ["108", "118"]);

	const path = svg.querySelector("path")!;
	assert.equal(path.getAttribute("d"), "M60 35 L120 65");
	assert.equal(path.getAttribute("data-active"), "true");
	const label = svg.querySelector("g.ordito-graph-edge-labels text")!;
	assert.equal(label.textContent, "link");
	assert.equal(label.getAttribute("x"), "80");
	assert.equal(label.getAttribute("y"), "30");
	const pulse = svg.querySelector("circle")!;
	assert.equal(pulse.getAttribute("cx"), "40");
	assert.equal(pulse.getAttribute("cy"), "50");
	assert.equal(pulse.getAttribute("opacity"), "0.5");
});

test("graphChart infers straight edges from manual node positions", (t) => {
	setupDom();
	const res = graphChart({
		nodes: [
			{ id: "a", x: 0, y: 0, width: 20, height: 20 },
			{ id: "b", x: 100, y: 100, width: 20, height: 20 },
		],
		edges: [{ from: "a", to: "b" }],
	});
	t.after(() => res.dispose());
	assert.equal(res.fragment.querySelector("path")?.getAttribute("d"), "M20 20 L100 100");
});

test("graphChart routes inferred edges between node boundaries and offsets labels", (t) => {
	setupDom();
	const res = graphChart({
		nodes: [
			{ id: "a", x: 20, y: 20, width: 142, height: 76 },
			{ id: "b", x: 180, y: 80, width: 142, height: 76 },
		],
		edges: [{ from: "a", to: "b", label: "edge" }],
	});
	t.after(() => res.dispose());

	const path = res.fragment.querySelector("path")!;
	const [startX, startY, endX, endY] = path.getAttribute("d")!.match(/-?\d+(?:\.\d+)?/g)!.map(Number) as [number, number, number, number];
	assert.ok(Math.abs(startX - 162) < 1e-9, "starts on A's right boundary");
	assert.ok(Math.abs(startY - 84.625) < 1e-9);
	assert.ok(Math.abs(endX - 180) < 1e-9, "ends on B's left boundary");
	assert.ok(Math.abs(endY - 91.375) < 1e-9);

	const label = res.fragment.querySelector("g.ordito-graph-edge-labels text")!;
	assert.equal(label.getAttribute("text-anchor"), "middle");
	assert.ok(Number(label.getAttribute("x")) > (startX + endX) / 2);
	assert.ok(Number(label.getAttribute("y")) < (startY + endY) / 2);
});

test("graphChart updates reactive node, edge, label, and pulse bindings", async (t) => {
	setupDom();
	const active = signal(true);
	const edgeActive = signal(true);
	const label = signal("before");
	const x = signal(10);
	const opacity = signal("1");
	const res = graphChart({
		nodes: [
			{ id: "a", x: 0, y: 0, label, lines: [label], active },
			{ id: "b", x: 100, y: 0, label: "B" },
		],
		edges: [{ from: "a", to: "b", active: edgeActive }],
		pulse: { x, y: 20, opacity },
	});
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const node = host.querySelector("g.ordito-graph-node")!;
	const path = host.querySelector("path")!;
	const pulse = host.querySelector("circle")!;
	assert.equal(node.getAttribute("data-active"), "true");
	assert.equal(path.getAttribute("data-active"), "true");
	assert.equal(pulse.getAttribute("cx"), "10");
	assert.ok([...node.querySelectorAll("text")].some((el) => el.textContent === "before"));

	active.set(false);
	edgeActive.set(false);
	label.set("after");
	x.set(42);
	opacity.set("0");
	await settle();

	assert.equal(node.hasAttribute("data-active"), false);
	assert.equal(path.hasAttribute("data-active"), false);
	assert.equal(pulse.getAttribute("cx"), "42");
	assert.equal(pulse.getAttribute("opacity"), "0");
	assert.ok([...node.querySelectorAll("text")].some((el) => el.textContent === "after"));
});

test("graphChart composes inside an HTML template with SVG namespace and disposal intact", async (t) => {
	setupDom();
	const label = signal("before");
	const graph = graphChart({ nodes: [{ id: "a", x: 0, y: 0, label }] });
	const res = html`<div>${graph}</div>`;
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const svg = host.querySelector("svg")!;
	assert.equal(svg.namespaceURI, SVG_NS);
	assert.equal(svg.querySelector(".ordito-graph-node-title")?.textContent, "before");
	label.set("after");
	await settle();
	assert.equal(svg.querySelector(".ordito-graph-node-title")?.textContent, "after");
});

test("graphChart provides theme-aware default styling and active states", async (t) => {
	setupDom();
	const active = signal(false);
	const res = graphChart({
		nodes: [{ id: "a", x: 0, y: 0, label: "A", active }],
		edges: [{ from: "a", to: "a", active }],
		pulse: { x: 1, y: 2 },
		theme: tokenTheme({ accents: ["#123456"], surface: "#101010", border: "#222222", ink: "#eeeeee" }),
	});
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());

	const rect = host.querySelector("rect")!;
	const path = host.querySelector("path")!;
	const title = host.querySelector(".ordito-graph-node-title")!;
	assert.equal(rect.getAttribute("fill"), "var(--ordito-chart-surface, #101010)");
	assert.equal(rect.getAttribute("stroke"), "var(--ordito-chart-border, #222222)");
	assert.equal(path.getAttribute("stroke"), "var(--ordito-chart-grid, rgba(127,127,127,0.18))");
	assert.equal(title.getAttribute("fill"), "var(--ordito-chart-ink, currentColor)");
	assert.equal((host.querySelector("svg") as SVGElement).style.fontFamily, "var(--ordito-chart-font, inherit)");

	active.set(true);
	await settle();
	assert.match(rect.getAttribute("fill")!, /color-mix/);
	assert.equal(rect.getAttribute("stroke"), "var(--ordito-chart-accent-0, #123456)");
	assert.equal(path.getAttribute("stroke"), "var(--ordito-chart-accent-0, #123456)");
	assert.equal(title.getAttribute("fill"), "var(--ordito-chart-accent-0, #123456)");
});

test("graphChart validates node ids and edge references", () => {
	assert.throws(
		() => graphChart({ nodes: [{ id: "a", x: 0, y: 0 }, { id: "a", x: 1, y: 1 }] }),
		/Duplicate graph node id/,
	);
	assert.throws(
		() => graphChart({ nodes: [{ id: "a", x: 0, y: 0 }], edges: [{ from: "a", to: "missing" }] }),
		/unknown target node/,
	);
	assert.throws(() => graphChart({ nodes: [], edges: [{}] }), /from.*to/);
});

test("graphChart applies token theme variables to the root SVG", (t) => {
	setupDom();
	const res = graphChart({
		nodes: [],
		theme: tokenTheme({ accents: ["#123456"] }),
	});
	t.after(() => res.dispose());
	const svg = res.fragment.firstElementChild as SVGElement;
	assert.equal(svg.style.getPropertyValue("--ordito-chart-accent-0"), "#123456");
});
