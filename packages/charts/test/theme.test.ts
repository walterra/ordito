import { test } from "node:test";
import assert from "node:assert/strict";
import { autoTheme, tokenTheme, applyChartVars, DEFAULT_ACCENTS } from "../src/theme.ts";
import { setupDom } from "./env.ts";

test("autoTheme inks come from currentColor, opacity mixes, or neutral rgba", () => {
	const theme = autoTheme();
	assert.equal(theme.ink(), "currentColor");
	assert.match(theme.ink(0.65), /^color-mix\(in srgb, currentColor 65%, transparent\)$/);
	assert.match(theme.grid(), /^rgba\(127,127,127,/);
	assert.match(theme.track(), /^rgba\(127,127,127,/);
	assert.deepEqual(theme.vars(), {});
});

test("autoTheme series accents cycle a fixed, theme-readable palette", () => {
	const theme = autoTheme();
	assert.equal(theme.series(0), DEFAULT_ACCENTS[0]);
	assert.equal(theme.series(1), DEFAULT_ACCENTS[1]);
	assert.equal(theme.series(2), DEFAULT_ACCENTS[2]);
	assert.equal(theme.series(3), DEFAULT_ACCENTS[0]);
	assert.equal(theme.series(-1), DEFAULT_ACCENTS[DEFAULT_ACCENTS.length - 1]);
});

test("tokenTheme colors reference --ordito-chart-* variables with working fallbacks", () => {
	const theme = tokenTheme({ accents: ["#111111", "#222222"], ink: "#333333" });
	assert.equal(theme.series(0), "var(--ordito-chart-accent-0, #111111)");
	assert.equal(theme.series(1), "var(--ordito-chart-accent-1, #222222)");
	assert.equal(theme.series(2), "var(--ordito-chart-accent-0, #111111)");
	assert.equal(theme.ink(), "var(--ordito-chart-ink, currentColor)");
	assert.match(theme.ink(0.5), /^color-mix\(in srgb, var\(--ordito-chart-ink, currentColor\) 50%, transparent\)$/);
	const vars = theme.vars();
	assert.equal(vars["--ordito-chart-accent-0"], "#111111");
	assert.equal(vars["--ordito-chart-ink"], "#333333");
});

test("a token theme with no palette still falls back to currentColor everywhere", () => {
	const theme = tokenTheme();
	assert.equal(theme.ink(), "var(--ordito-chart-ink, currentColor)");
	assert.equal(theme.series(0), `var(--ordito-chart-accent-0, ${DEFAULT_ACCENTS[0]})`);
});

test("applyChartVars writes custom properties through CSSOM (no stylesheet)", (t) => {
	setupDom();
	const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	applyChartVars(el, tokenTheme({ accents: ["#00BDA0"], ink: "#eee" }));
	assert.equal(el.style.getPropertyValue("--ordito-chart-accent-0"), "#00BDA0");
	assert.equal(el.style.getPropertyValue("--ordito-chart-ink"), "#eee");
	// The auto theme has no vars: applying it writes nothing.
	applyChartVars(el, autoTheme());
	assert.equal(el.style.getPropertyValue("--ordito-chart-accent-1"), "");
	t.after(() => el.remove());
});