/**
 * The SVG strategy, proven (priority 1 of the package brief):
 *
 * 1. A single `html` template rooted at <svg> renders in the SVG namespace —
 *    the HTML parser's foreign-content mode namespaces the root and its
 *    children — and ordito's attribute/text bindings update those nodes
 *    reactively.
 * 2. A nested `html` template parsed in isolation (a bare <rect>) lands in the
 *    XHTML namespace and would draw nothing — the gap svgPart() exists to close.
 * 3. svgPart() pieces keep their namespace AND their reactivity after being
 *    extracted from the <svg> parse shell.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { signal, computed, mount, html, type TemplateResult } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import { svgRoot, svgPart, isSvgElement } from "../src/svg.ts";
import { setupDom } from "./env.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

test("an <svg>-rooted template renders children in the SVG namespace", (t) => {
	setupDom();
	const w = signal(10);
	const res = html`<svg viewBox="0 0 100 50"><rect width="1" height="1"></rect></svg>`;
	const svg = res.fragment.firstElementChild as SVGElement;
	assert.equal(svg.namespaceURI, SVG_NS);
	const rect = svg.firstElementChild as SVGElement;
	assert.equal(rect.namespaceURI, SVG_NS);
	assert.ok(isSvgElement(rect));
	t.after(() => res.dispose());
});

test("attribute and text bindings on SVG children update reactively from signals", async (t) => {
	setupDom();
	const w = signal(10);
	const res = svgRoot`<svg viewBox="0 0 100 50">
		<rect width=${computed(() => w())} height="10" fill="currentColor"></rect>
		<text x="5" y="20">${computed(() => `v${w()}`)}</text>
	</svg>`;
	const svg = res.fragment.firstElementChild as SVGElement;
	const rect = svg.querySelector("rect")!;
	const text = svg.querySelector("text")!;
	assert.equal(rect.getAttribute("width"), "10");
	assert.equal(text.textContent, "v10");
	const host = document.createElement("div");
	mount(res, host);
	assert.equal(host.firstElementChild, svg);
	w.set(42);
	await settle();
	assert.equal(rect.getAttribute("width"), "42");
	assert.equal(text.textContent, "v42");
	assert.equal(rect.namespaceURI, SVG_NS, "the namespace survives the update");
	t.after(() => res.dispose());
});

test("a nested html template parsed in isolation lands in the XHTML namespace (the gap)", (t) => {
	setupDom();
	const stray = html`<rect width="5"></rect>`;
	assert.equal(stray.fragment.firstElementChild!.namespaceURI, XHTML_NS);
	t.after(() => stray.dispose());
});

test("svgPart keeps the namespace and stays reactive after extraction", async (t) => {
	setupDom();
	const w = signal(3);
	const piece = svgPart`<rect width=${w} height="4" fill="currentColor"></rect>`;
	const rect = piece.fragment.firstElementChild as SVGElement;
	assert.equal(rect.namespaceURI, SVG_NS);
	assert.equal(rect.getAttribute("width"), "3");
	// Compose the piece into an svg-rooted chart and drive it from a signal change.
	const res = svgRoot`<svg viewBox="0 0 100 10">${piece}</svg>`;
	const svg = res.fragment.firstElementChild as SVGElement;
	assert.equal(svg.querySelector("rect"), rect, "the extracted node is the one wired up");
	const host = document.createElement("div");
	mount(res, host);
	w.set(9);
	await settle();
	assert.equal(rect.getAttribute("width"), "9");
	t.after(() => res.dispose());
});

test("svgPart preserves interpolation arity without undefined text", async (t) => {
	setupDom();
	const value = signal("ok");
	const piece = svgPart`<text>${value}</text>`;
	const res = svgRoot`<svg>${piece}</svg>`;
	const host = document.createElement("div");
	mount(res, host);
	t.after(() => res.dispose());
	assert.equal(host.textContent, "ok");
	value.set("updated");
	await settle();
	assert.equal(host.textContent, "updated");
});

test("svgPart pieces dispose with the owning template", (t) => {
	setupDom();
	let disposed = false;
	const inner = svgPart`<rect width="1"></rect>`;
	// Disposal cascades: the root template owns the nested piece. Track whether
	// the piece's own disposer ran by spying on the nested TemplateResult.
	const tracked: TemplateResult = {
		get fragment() {
			return inner.fragment;
		},
		dispose() {
			disposed = true;
			inner.dispose();
		},
	};
	const res = svgRoot`<svg><g>${tracked}</g></svg>`;
	res.dispose();
	assert.ok(disposed);
});