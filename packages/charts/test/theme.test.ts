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

test("tokenTheme routes grid, tracks, delta tracks, and font through host variables", () => {
	const theme = tokenTheme({
		grid: "#111111",
		track: "#222222",
		deltaTrackUp: "#333333",
		deltaTrackDown: "#444444",
		font: "Host Sans, sans-serif",
	});
	assert.equal(theme.grid(), "var(--ordito-chart-grid, #111111)");
	assert.equal(theme.track(), "var(--ordito-chart-track, #222222)");
	assert.equal(theme.deltaTrack("up"), "var(--ordito-chart-delta-track-up, #333333)");
	assert.equal(theme.deltaTrack("down"), "var(--ordito-chart-delta-track-down, #444444)");
	const vars = theme.vars();
	assert.equal(vars["--ordito-chart-grid"], "#111111");
	assert.equal(vars["--ordito-chart-track"], "#222222");
	assert.equal(vars["--ordito-chart-delta-track-up"], "#333333");
	assert.equal(vars["--ordito-chart-delta-track-down"], "#444444");
	assert.equal(vars["--ordito-chart-font"], "Host Sans, sans-serif");
});

test("tokenTheme keeps working fallbacks for host-inherited tokens", () => {
	const theme = tokenTheme();
	assert.equal(theme.grid(), "var(--ordito-chart-grid, rgba(127,127,127,0.18))");
	assert.equal(theme.track(), "var(--ordito-chart-track, rgba(127,127,127,0.16))");
	assert.equal(theme.deltaTrack("up"), "var(--ordito-chart-delta-track-up, rgba(231,182,76,0.18))");
	assert.equal(theme.deltaTrack("down"), "var(--ordito-chart-delta-track-down, rgba(84,179,153,0.16))");
	const vars = theme.vars();
	assert.equal(vars["--ordito-chart-grid"], undefined);
	assert.equal(vars["--ordito-chart-track"], undefined);
	assert.equal(vars["--ordito-chart-delta-track-up"], undefined);
	assert.equal(vars["--ordito-chart-delta-track-down"], undefined);
	assert.equal(vars["--ordito-chart-font"], undefined);
});

test("autoTheme surfaces, borders, and delta chips stay theme-neutral", () => {
	const theme = autoTheme();
	assert.match(theme.surface(), /^rgba\(127,127,127,/);
	assert.match(theme.border(), /^rgba\(127,127,127,/);
	assert.equal(theme.delta("up"), "#B47F1E");
	assert.equal(theme.delta("down"), "#2E8F7A");
	assert.match(theme.deltaTrack("up"), /^rgba\(231,182,76,/);
	assert.match(theme.deltaTrack("down"), /^rgba\(84,179,153,/);
});

test("tokenTheme exposes surface, border, and delta variables", () => {
	const theme = tokenTheme({ surface: "#101010", border: "#333", deltaUp: "#aaa", deltaDown: "#bbb" });
	assert.equal(theme.surface(), "var(--ordito-chart-surface, #101010)");
	assert.equal(theme.border(), "var(--ordito-chart-border, #333)");
	assert.equal(theme.delta("up"), "var(--ordito-chart-delta-up, #aaa)");
	assert.equal(theme.delta("down"), "var(--ordito-chart-delta-down, #bbb)");
	const vars = theme.vars();
	assert.equal(vars["--ordito-chart-surface"], "#101010");
	assert.equal(vars["--ordito-chart-delta-up"], "#aaa");
	assert.equal(vars["--ordito-chart-delta-down"], "#bbb");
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