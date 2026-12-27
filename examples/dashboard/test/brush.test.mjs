/**
 * Drag-brush crossfilter test: boot the real app in jsdom against the real
 * dataset, then synthesize pointer gestures on the charts and assert that
 * brushing cross-filters the dashboard LIVE — mid-gesture, before pointerup.
 *
 * Covers: (a) filter changes land during the drag, (b) other charts' overlays
 * and the stats panel reflect it, (c) tiny movement takes the click-toggle
 * path, (d) inverted drags normalize, plus release-outside / drag-from-
 * outside clamping, category-span brushing and the heatmap bounding box.
 *
 * jsdom has no layout and no PointerEvent — gestures are dispatched as
 * MouseEvent with pointer type names, and each svg is given the real viewBox
 * geometry so pointer coordinates map to bars/cells. jsdom also lacks
 * requestAnimationFrame, which exercises charts.js' setTimeout frame
 * fallback (the browser path uses rAF; either way, one write per frame).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const binPath = join(root, "data", "trips.bin");

// Chart geometry constants, mirrored from src/charts.js.
const VB_W = 340, VB_H = 150, PLOT_X = 6, PLOT_W = 328;
const FARE_BINS = 36;
const CAT_N = 6, CAT_GAP = 10;
const CAT_BAR_W = (PLOT_W - CAT_GAP * (CAT_N - 1)) / CAT_N;
const HEAT_W = VB_W, HEAT_H = 8 + 7 * 12.5 + 22; // viewBox height of heatmap
const HEAT_X0 = 26, HEAT_CELL_W = (PLOT_W - 26) / 24, HEAT_CELL_H = 12.5;

test("drag-brush cross-filters live during the gesture", async (t) => {
  if (!existsSync(binPath)) {
    t.skip("data/trips.bin not generated — run node scripts/generate-data.ts");
    return;
  }

  // --- a browser-shaped global environment ----------------------------------
  const dom = new JSDOM(`<!doctype html><html><body><div id="app"></div></body></html>`, {
    url: "http://localhost:4173/",
  });
  const saved = {};
  for (const key of ["window", "document", "DOMParser", "HTMLElement", "Node", "Event", "MouseEvent"]) {
    saved[key] = globalThis[key];
    if (key === "window") {
      globalThis.window = dom.window;
    } else {
      globalThis[key] = dom.window[key];
    }
  }
  const bin = readFileSync(binPath);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(bin, {
      status: 200,
      headers: { "content-length": String(bin.byteLength) },
    });

  try {
    // --- boot the app --------------------------------------------------------
    await import(join(root, "src", "app.js"));
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 10));
      if (dom.window.document.querySelectorAll(".chart-svg").length >= 4) break;
    }

    const doc = dom.window.document;
    const app = doc.getElementById("app");

    // --- helpers -------------------------------------------------------------
    const chartByTitle = (title) =>
      [...app.querySelectorAll(".chart")].find((c) => c.querySelector("h3")?.textContent === title);
    // jsdom has no layout: give each svg its real viewBox geometry.
    const stubRect = (svg, width = VB_W, height = VB_H) => {
      svg.getBoundingClientRect = () => ({
        left: 0, top: 0, width, height, right: width, bottom: height,
        x: 0, y: 0, toJSON() {},
      });
    };
    const settle = () => new Promise((r) => setTimeout(r, 60));
    const ptr = (el, type, clientX, clientY = 60) =>
      el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, clientX, clientY }));
    const chips = () => app.querySelectorAll(".chip");
    const chipText = () => chips()[0].textContent;
    const shownStat = () =>
      app.querySelectorAll(".stat")[1].querySelector(".stat-value").textContent;
    const shownOf = (chart) =>
      chart.querySelector("[data-total]").textContent.split(" / ")[0];
    const clearAll = async () => {
      app.querySelector(".clear").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await settle();
      assert.equal(chips().length, 0, "cleared");
    };

    const fareChart = chartByTitle("Fare per trip");
    const fareSvg = fareChart.querySelector("svg");
    stubRect(fareSvg);
    const fareBinX = (b) => PLOT_X + b * (PLOT_W / FARE_BINS) + PLOT_W / FARE_BINS / 2;

    const boroughChart = chartByTitle("Borough");
    const boroughSvg = boroughChart.querySelector("svg");
    stubRect(boroughSvg);
    const catX = (b) => PLOT_X + b * (CAT_BAR_W + CAT_GAP) + CAT_BAR_W / 2;

    const heatChart = chartByTitle("Weekday × hour");
    const heatSvg = heatChart.querySelector("svg");
    stubRect(heatSvg, HEAT_W, HEAT_H);
    const cellXY = (h, wd) => [
      HEAT_X0 + h * HEAT_CELL_W + HEAT_CELL_W / 2,
      8 + wd * HEAT_CELL_H + HEAT_CELL_H / 2,
    ];

    // -----------------------------------------------------------------------
    // (a) + (b): the filter commits DURING the drag, and the rest of the
    // dashboard reacts before pointerup.
    // -----------------------------------------------------------------------
    ptr(fareSvg, "pointerdown", fareBinX(8));
    ptr(fareSvg, "pointermove", fareBinX(10));
    await settle(); // let the frame-throttled brush write flush
    assert.equal(chips().length, 1, "filter committed mid-gesture, before pointerup");
    assert.match(chipText(), /fare/);
    assert.notEqual(shownOf(boroughChart), "200,000", "borough chart cross-filtered mid-drag");
    assert.notEqual(shownStat(), "200,000", "stats panel updated mid-drag");
    const band = fareSvg.querySelector(".brush-band");
    assert.equal(band.getAttribute("visibility"), "visible", "brush band tracks the drag");
    assert.ok(Number(band.getAttribute("width")) > 0, "band covers the brushed bins");

    // Extending the drag updates again; release finalizes without a second chip.
    ptr(fareSvg, "pointermove", fareBinX(14));
    await settle();
    ptr(fareSvg, "pointerup", fareBinX(14));
    await settle();
    assert.equal(chips().length, 1, "release keeps exactly one fare filter");
    const wideText = chipText();

    // -----------------------------------------------------------------------
    // (d): an inverted drag (high → low) normalizes to the same range.
    // -----------------------------------------------------------------------
    await clearAll();
    ptr(fareSvg, "pointerdown", fareBinX(14));
    ptr(fareSvg, "pointermove", fareBinX(8));
    await settle();
    ptr(fareSvg, "pointerup", fareBinX(8));
    await settle();
    assert.equal(chips().length, 1);
    assert.equal(chipText(), wideText, "inverted drag normalizes to the same range");

    // -----------------------------------------------------------------------
    // (c): movement below the ~4px slop is a click — single-bin toggle path.
    // -----------------------------------------------------------------------
    await clearAll();
    ptr(fareSvg, "pointerdown", fareBinX(5));
    ptr(fareSvg, "pointermove", fareBinX(5) + 2); // 2px < slop
    ptr(fareSvg, "pointerup", fareBinX(5) + 2);
    await settle();
    assert.equal(chips().length, 1, "tiny movement took the click path");
    // Same click again toggles the single-bin filter off.
    ptr(fareSvg, "pointerdown", fareBinX(5));
    ptr(fareSvg, "pointermove", fareBinX(5) + 2);
    ptr(fareSvg, "pointerup", fareBinX(5) + 2);
    await settle();
    assert.equal(chips().length, 0, "second identical click toggles the bin off");

    // -----------------------------------------------------------------------
    // Edge cases: release far outside the chart still finalizes; a drag
    // starting outside the bars clamps across the axis.
    // -----------------------------------------------------------------------
    await clearAll();
    ptr(fareSvg, "pointerdown", fareBinX(30));
    ptr(fareSvg, "pointermove", fareBinX(32));
    ptr(fareSvg, "pointerup", 5000); // released outside the chart → clamps to the last bin
    await settle();
    assert.equal(chips().length, 1, "release outside the chart finalizes the brush");
    assert.notEqual(shownStat(), "200,000", "and the crossfilter applied");

    await clearAll();
    ptr(fareSvg, "pointerdown", -80); // starts left of the plot: clamps to bin 0
    ptr(fareSvg, "pointermove", fareBinX(3));
    await settle();
    ptr(fareSvg, "pointerup", fareBinX(3));
    await settle();
    assert.equal(chips().length, 1, "drag from outside the bars works");
    assert.match(chipText(), /^\s*fare \$0–\$/, `range starts at $0, got: ${chipText()}`);

    // Double-click clears the dimension.
    fareSvg.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true }));
    await settle();
    assert.equal(chips().length, 0, "double-click clears the dimension");

    // -----------------------------------------------------------------------
    // Category chart: drag brushes a contiguous span; click still toggles.
    // -----------------------------------------------------------------------
    ptr(boroughSvg, "pointerdown", catX(0));
    ptr(boroughSvg, "pointermove", catX(2));
    await settle();
    ptr(boroughSvg, "pointerup", catX(2));
    await settle();
    assert.equal(chips().length, 1, "category drag produced one chip");
    assert.match(chipText(), /Manhattan, Brooklyn, Queens/);
    assert.notEqual(shownOf(fareChart), "200,000", "fare chart cross-filtered by the span");

    await clearAll();
    ptr(boroughSvg, "pointerdown", catX(4)); // JFK
    ptr(boroughSvg, "pointerup", catX(4));
    await settle();
    assert.match(chipText(), /JFK/, "click toggles a single borough");
    ptr(boroughSvg, "pointerdown", catX(4));
    ptr(boroughSvg, "pointerup", catX(4));
    await settle();
    assert.equal(chips().length, 0, "clicking it again toggles off");

    // -----------------------------------------------------------------------
    // Heatmap: drag brushes the bounding box of cells (3 weekdays × 3 hours).
    // -----------------------------------------------------------------------
    const [h8x, wd1y] = cellXY(8, 1);
    const [h10x, wd3y] = cellXY(10, 3);
    ptr(heatSvg, "pointerdown", h8x, wd1y);
    ptr(heatSvg, "pointermove", h10x, wd3y);
    await settle();
    ptr(heatSvg, "pointerup", h10x, wd3y);
    await settle();
    assert.equal(chips().length, 1, "heatmap drag produced one chip");
    assert.match(chipText(), /Mon 08:00/, "bounding box starts at the first cell");
    assert.match(chipText(), /\+6 more/, "3×3 = 9 cells, chip summarizes");
    assert.notEqual(shownStat(), "200,000", "heatmap brush cross-filtered the set");
    // Inverted heatmap drag (bottom-right → top-left) yields the same box.
    const boxText = chipText();
    await clearAll();
    ptr(heatSvg, "pointerdown", h10x, wd3y);
    ptr(heatSvg, "pointermove", h8x, wd1y);
    await settle();
    ptr(heatSvg, "pointerup", h8x, wd1y);
    await settle();
    assert.equal(chipText(), boxText, "inverted heatmap drag normalizes");

    // The perf toggle is wired (requirement 7): it shows without crashing.
    const toggle = app.querySelector(".perf-toggle");
    assert.ok(toggle, "recompute-ms toggle present");
    toggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await settle();
    assert.ok(!app.querySelector(".perf-hud").hasAttribute("hidden"), "perf hud shows");
    assert.match(app.querySelector(".perf-hud").textContent, /filter recompute: .* ms/);
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(saved)) globalThis[key] = value;
    dom.window.close();
  }
});