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
 * Also covers header/readout counting semantics: brushing a chart makes its
 * own header count include its own filter ("N / 200,000" reports the fully
 * filtered set), while the bars stay exclude-self (crossfilter).
 *
 * Also covers MANIPULATING an existing selection: a drag started INSIDE the
 * current brush band translates it (live), a drag started near either EDGE
 * (~6px) resizes that edge, drags outside the band keep the create-new
 * behavior, and double-click clears. Assertions on movement use the brush
 * band's viewBox geometry (exact), not the rounded chip labels.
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
const VB_W = 340, VB_H = 104, PLOT_X = 4, PLOT_W = VB_W - PLOT_X - 4;
const PLOT_Y = 3, PLOT_H = 86;
const FARE_BINS = 36;
const FARE_BIN_W = PLOT_W / FARE_BINS;
// Category chart: horizontal bars — rows split the plot height, dragging
// moves along Y.
const CAT_N = 6;
const CAT_LBL_W = 58;
const CAT_ROW_H = PLOT_H / CAT_N;
const HEAT_Y0 = 3;
const HEAT_X0 = 16;
const HEAT_W = VB_W;
const HEAT_H = VB_H; // heatmap shares the standard viewBox height
const HEAT_CELL_W = (VB_W - HEAT_X0 - 6) / 24, HEAT_CELL_H = 12;

test("dashboard brush gestures", async (t) => {
  if (!existsSync(binPath)) {
    t.skip("data/trips.bin not generated — run node scripts/build-real-data.ts");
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
    const bandOf = (svg) => {
      const b = svg.querySelector(".brush-band");
      return {
        visible: b.getAttribute("visibility") === "visible",
        x: Number(b.getAttribute("x")),
        y: Number(b.getAttribute("y")),
        w: Number(b.getAttribute("width")),
        h: Number(b.getAttribute("height")),
      };
    };
    const clearAll = async () => {
      app.querySelector(".clear").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await settle();
      assert.equal(chips().length, 0, "cleared");
    };

    const fareChart = chartByTitle("Fare per trip");
    const fareSvg = fareChart.querySelector("svg");
    stubRect(fareSvg);
    const fareBinX = (b) => PLOT_X + b * FARE_BIN_W + FARE_BIN_W / 2;
    const fareBandX = (lo) => PLOT_X + lo * FARE_BIN_W;

    const boroughChart = chartByTitle("Borough");
    const boroughSvg = boroughChart.querySelector("svg");
    stubRect(boroughSvg);
    const catY = (b) => PLOT_Y + b * CAT_ROW_H + CAT_ROW_H / 2;

    const heatChart = chartByTitle("Weekday × hour");
    const heatSvg = heatChart.querySelector("svg");
    stubRect(heatSvg, HEAT_W, HEAT_H);
    const cellXY = (h, wd) => [
      HEAT_X0 + h * HEAT_CELL_W + HEAT_CELL_W / 2,
      HEAT_Y0 + wd * HEAT_CELL_H + HEAT_CELL_H / 2,
    ];

    // -----------------------------------------------------------------------
    await t.test("drag-brush cross-filters live during the gesture", async () => {
      // (a) + (b): the filter commits DURING the drag, and the rest of the
      // dashboard reacts before pointerup.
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
    });

    await t.test("inverted create-drags normalize to the same range", async () => {
      await clearAll();
      ptr(fareSvg, "pointerdown", fareBinX(8)); // forward drag 8 → 14
      ptr(fareSvg, "pointermove", fareBinX(14));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(14));
      await settle();
      assert.equal(chips().length, 1);
      const forwardText = chipText();
      await clearAll();
      ptr(fareSvg, "pointerdown", fareBinX(14)); // inverted drag 14 → 8
      ptr(fareSvg, "pointermove", fareBinX(8));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(8));
      await settle();
      assert.equal(chips().length, 1);
      assert.equal(chipText(), forwardText, "inverted drag normalizes to the same range");
      assert.ok(Math.abs(bandOf(fareSvg).x - fareBandX(8)) < 1e-6, "normalized band starts at bin 8");
    });

    await t.test("movement below slop is a click (single-bin toggle)", async () => {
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
    });

    await t.test("release outside / drag from outside clamp to the edges", async () => {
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
    });

    // -----------------------------------------------------------------------
    // Manipulating an existing selection.
    // -----------------------------------------------------------------------

    /** Brush [8,10] on the fare chart and return its starting band geometry. */
    const brushFare = async (lo = 8, hi = 10) => {
      ptr(fareSvg, "pointerdown", fareBinX(lo));
      ptr(fareSvg, "pointermove", fareBinX(hi));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(hi));
      await settle();
      assert.equal(chips().length, 1, "brush produced one chip");
      return bandOf(fareSvg);
    };

    await t.test("drag inside the band moves the selection (live)", async () => {
      await clearAll();
      const start = await brushFare();
      assert.equal(start.x, fareBandX(8), "band starts at bin 8");
      const width = start.w;

      // Press INSIDE the band (bin 9), drag to bin 12 → [11,13]: the band
      // translates by exactly +3 bins, committed mid-gesture.
      ptr(fareSvg, "pointerdown", fareBinX(9));
      ptr(fareSvg, "pointermove", fareBinX(12));
      await settle();
      const moved = bandOf(fareSvg);
      assert.equal(chips().length, 1, "moving keeps exactly one fare filter");
      assert.ok(Math.abs(moved.x - (start.x + 3 * FARE_BIN_W)) < 1e-6, "band moved right by 3 bins mid-drag");
      assert.ok(Math.abs(moved.w - width) < 1e-6, "band width preserved while moving");
      ptr(fareSvg, "pointerup", fareBinX(12));
      await settle();
      assert.ok(Math.abs(bandOf(fareSvg).x - (start.x + 3 * FARE_BIN_W)) < 1e-6, "release keeps the moved band");

      // Drag it back left by 3 bins → [8,10] again.
      ptr(fareSvg, "pointerdown", fareBinX(12));
      ptr(fareSvg, "pointermove", fareBinX(9));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(9));
      await settle();
      assert.ok(Math.abs(bandOf(fareSvg).x - start.x) < 1e-6, "band moved back left");

      // Inverted mid-drag: go right 2 bins, then back left 1 → net +1.
      ptr(fareSvg, "pointerdown", fareBinX(9));
      ptr(fareSvg, "pointermove", fareBinX(11));
      await settle();
      ptr(fareSvg, "pointermove", fareBinX(10));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(10));
      await settle();
      assert.ok(Math.abs(bandOf(fareSvg).x - (start.x + FARE_BIN_W)) < 1e-6, "reversed drag lands at the net delta");
    });

    await t.test("moving a band clamps at the chart edges", async () => {
      await clearAll();
      const start = await brushFare(8, 10); // width = 3 bins
      ptr(fareSvg, "pointerdown", fareBinX(9));
      ptr(fareSvg, "pointermove", fareBinX(35)); // far right → clamps to the last bins
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(35));
      await settle();
      const band = bandOf(fareSvg);
      assert.ok(Math.abs(band.x - fareBandX(FARE_BINS - 3)) < 1e-6, "band pinned to the right edge");
      assert.ok(Math.abs(band.w - start.w) < 1e-6, "clamped move keeps the band width");
      // And the mirror: far left clamps at bin 0.
      ptr(fareSvg, "pointerdown", fareBinX(34));
      ptr(fareSvg, "pointermove", fareBinX(-50));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(-50));
      await settle();
      assert.ok(Math.abs(bandOf(fareSvg).x - PLOT_X) < 1e-6, "band pinned to the left edge");
    });

    await t.test("dragging a band edge resizes that edge (live)", async () => {
      await clearAll();
      const start = await brushFare(8, 10);

      // LEFT edge (within 6px of the band's left boundary): drag it 4 bins
      // left → [4,10], committed mid-gesture.
      ptr(fareSvg, "pointerdown", start.x + 2); // 2px inside the left edge
      ptr(fareSvg, "pointermove", fareBinX(4));
      await settle();
      const widened = bandOf(fareSvg);
      assert.equal(chips().length, 1, "resize keeps exactly one fare filter");
      assert.ok(Math.abs(widened.x - fareBandX(4)) < 1e-6, "left edge followed the drag mid-gesture");
      assert.ok(Math.abs(widened.w - 7 * FARE_BIN_W) < 1e-6, "band now spans bins 4..10");
      ptr(fareSvg, "pointerup", fareBinX(4));
      await settle();
      assert.ok(Math.abs(bandOf(fareSvg).x - fareBandX(4)) < 1e-6, "release keeps the resized band");

      // RIGHT edge: drag it 5 bins right → [4,15].
      ptr(fareSvg, "pointerdown", fareBandX(11) - 2); // 2px inside the right edge
      ptr(fareSvg, "pointermove", fareBinX(15));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(15));
      await settle();
      const grown = bandOf(fareSvg);
      assert.ok(Math.abs(grown.x - fareBandX(4)) < 1e-6, "left edge stays put while resizing right");
      assert.ok(Math.abs(grown.w - 12 * FARE_BIN_W) < 1e-6, "band now spans bins 4..15");
    });

    await t.test("resizing past the opposite edge clamps (never inverts)", async () => {
      await clearAll();
      await brushFare(8, 10);
      // Drag the left edge far right, past the right edge → collapses to bin 10.
      ptr(fareSvg, "pointerdown", fareBandX(8) + 2);
      ptr(fareSvg, "pointermove", fareBinX(20));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(20));
      await settle();
      const band = bandOf(fareSvg);
      assert.ok(Math.abs(band.x - fareBandX(10)) < 1e-6, "left edge clamped to the right edge");
      assert.ok(Math.abs(band.w - FARE_BIN_W) < 1e-6, "collapsed to a single bin");
      assert.equal(chips().length, 1, "still exactly one fare filter");
    });

    await t.test("drag outside the band creates a new selection", async () => {
      await clearAll();
      await brushFare(8, 10);
      const oldX = bandOf(fareSvg).x;
      // Press well OUTSIDE the band and brush bins 20..23: create-new
      // behavior replaces the filter (the old band is not moved or resized).
      ptr(fareSvg, "pointerdown", fareBinX(20));
      ptr(fareSvg, "pointermove", fareBinX(23));
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(23));
      await settle();
      assert.equal(chips().length, 1, "still exactly one fare filter");
      const band = bandOf(fareSvg);
      assert.ok(Math.abs(band.x - fareBandX(20)) < 1e-6, "new band starts at bin 20");
      assert.ok(Math.abs(band.w - 4 * FARE_BIN_W) < 1e-6, "new band spans 4 bins");
      assert.notEqual(band.x, oldX, "the filter was replaced, not moved");
    });

    await t.test("click inside the selection clears it; outside starts a new single bin", async () => {
      // The reported bug: with a range brushed, the first click INSIDE the
      // selection collapsed it to one bin at the click point. It must clear
      // the dimension in ONE click instead.
      await clearAll();
      await brushFare(8, 12);
      ptr(fareSvg, "pointerdown", fareBinX(10));
      ptr(fareSvg, "pointermove", fareBinX(10) + 2); // below slop: the click path
      ptr(fareSvg, "pointerup", fareBinX(10) + 2);
      await settle();
      assert.equal(chips().length, 0, "click inside the brushed range clears in one click");
      assert.equal(bandOf(fareSvg).visible, false, "band hidden after the clear");

      // Outside the selection the existing convention stands: a click selects
      // that single bin (replacing the selection), and a click on the
      // resulting single bin toggles it off — both preserved.
      await clearAll();
      await brushFare(8, 10);
      ptr(fareSvg, "pointerdown", fareBinX(20));
      ptr(fareSvg, "pointermove", fareBinX(20) + 2);
      ptr(fareSvg, "pointerup", fareBinX(20) + 2);
      await settle();
      assert.equal(chips().length, 1, "click outside the selection picks the single bin");
      ptr(fareSvg, "pointerdown", fareBinX(20));
      ptr(fareSvg, "pointermove", fareBinX(20) + 2);
      ptr(fareSvg, "pointerup", fareBinX(20) + 2);
      await settle();
      assert.equal(chips().length, 0, "click on the single bin toggles it off");

      // … and drags above the slop threshold still brush — the click path
      // never hijacks a drag, inside or outside the current selection.
      await clearAll();
      await brushFare(8, 10);
      ptr(fareSvg, "pointerdown", fareBinX(9));
      ptr(fareSvg, "pointermove", fareBinX(16)); // above slop inside the band: MOVE the band
      await settle();
      ptr(fareSvg, "pointerup", fareBinX(16));
      await settle();
      assert.equal(chips().length, 1, "a drag inside the band still manipulates it");
    });

    await t.test("double-click clears the dimension", async () => {
      fareSvg.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true }));
      await settle();
      assert.equal(chips().length, 0, "double-click clears the dimension");
      assert.equal(bandOf(fareSvg).visible, false, "band hidden after clear");
    });

    // -----------------------------------------------------------------------
    // Category chart: move / resize an existing span.
    // -----------------------------------------------------------------------

    await t.test("borough span: drag moves the span, edge drag resizes it", async () => {
      await clearAll();
      // Brush span 0..2.
      ptr(boroughSvg, "pointerdown", 60, catY(0));
      ptr(boroughSvg, "pointermove", 60, catY(2));
      await settle();
      ptr(boroughSvg, "pointerup", 60, catY(2));
      await settle();
      assert.equal(chips().length, 1);
      assert.ok(Math.abs(bandOf(boroughSvg).y - PLOT_Y) < 1e-6, "span band starts at category 0");

      // Press inside the span (category 1), drag one category down → 1..3.
      ptr(boroughSvg, "pointerdown", 60, catY(1));
      ptr(boroughSvg, "pointermove", 60, catY(2));
      await settle();
      ptr(boroughSvg, "pointerup", 60, catY(2));
      await settle();
      assert.match(chipText(), /Brooklyn, Queens, Bronx/, "span translated by one category");
      assert.ok(Math.abs(bandOf(boroughSvg).y - (PLOT_Y + CAT_ROW_H)) < 1e-6, "band moved one row down");

      // Top edge of the band: 2px inside, drag one category up → 0..3.
      ptr(boroughSvg, "pointerdown", 60, PLOT_Y + CAT_ROW_H + 2);
      ptr(boroughSvg, "pointermove", 60, catY(0));
      await settle();
      ptr(boroughSvg, "pointerup", 60, catY(0));
      await settle();
      assert.match(chipText(), /Manhattan, Brooklyn, Queens/, "top edge dragged to include Manhattan");
      assert.ok(Math.abs(bandOf(boroughSvg).y - PLOT_Y) < 1e-6, "band resized back to category 0");
      assert.ok(Math.abs(bandOf(boroughSvg).h - (4 * CAT_ROW_H)) < 1e-6, "band spans categories 0..3");
      await clearAll();
    });

    // -----------------------------------------------------------------------
    // Heatmap: move / resize an existing box.
    // -----------------------------------------------------------------------

    await t.test("heatmap box: drag moves the box, edge drags resize it", async () => {
      await clearAll();
      // Brush weekdays 1..3 × hours 8..10 (as the create-new test above).
      const [h8x, wd1y] = cellXY(8, 1);
      const [h10x, wd3y] = cellXY(10, 3);
      ptr(heatSvg, "pointerdown", h8x, wd1y);
      ptr(heatSvg, "pointermove", h10x, wd3y);
      await settle();
      ptr(heatSvg, "pointerup", h10x, wd3y);
      await settle();
      assert.equal(chips().length, 1);
      const bx0 = HEAT_X0 + 8 * HEAT_CELL_W;
      const by0 = HEAT_Y0 + 1 * HEAT_CELL_H;

      // Press INSIDE the box (Tue 09), drag +2 hours / +1 weekday →
      // Tue..Thu × 10..12.
      const [cx, cy] = cellXY(9, 2);
      const [nx, ny] = cellXY(11, 3);
      ptr(heatSvg, "pointerdown", cx, cy);
      ptr(heatSvg, "pointermove", nx, ny);
      await settle();
      ptr(heatSvg, "pointerup", nx, ny);
      await settle();
      assert.match(chipText(), /Tue 10:00/, "box translated by (+1 weekday, +2 hours)");
      const movedBox = bandOf(heatSvg);
      assert.ok(Math.abs(movedBox.x - (HEAT_X0 + 10 * HEAT_CELL_W)) < 1e-6, "box moved right by 2 hours");
      assert.ok(Math.abs(movedBox.y - (HEAT_Y0 + 2 * HEAT_CELL_H)) < 1e-6, "box moved down by 1 weekday");

      // LEFT (hour) edge: 2px inside, drag 3 hours left → hours 7..12.
      ptr(heatSvg, "pointerdown", HEAT_X0 + 10 * HEAT_CELL_W + 2, HEAT_Y0 + 2 * HEAT_CELL_H + 6);
      const [lx, ly] = cellXY(7, 2);
      ptr(heatSvg, "pointermove", lx, ly);
      await settle();
      ptr(heatSvg, "pointerup", lx, ly);
      await settle();
      assert.match(chipText(), /Tue 07:00/, "left edge resized to hour 7");
      assert.ok(Math.abs(bandOf(heatSvg).x - (HEAT_X0 + 7 * HEAT_CELL_W)) < 1e-6, "hour edge followed the drag");

      // TOP (weekday) edge: 2px inside, drag up to Sunday → weekdays 0..4.
      ptr(heatSvg, "pointerdown", 160, HEAT_Y0 + 2 * HEAT_CELL_H + 2);
      ptr(heatSvg, "pointermove", 160, HEAT_Y0 + 1);
      await settle();
      ptr(heatSvg, "pointerup", 160, HEAT_Y0 + 1);
      await settle();
      assert.match(chipText(), /Sun 07:00/, "top edge resized to Sunday");
      assert.ok(Math.abs(bandOf(heatSvg).y - HEAT_Y0) < 1e-6, "weekday edge followed the drag");
      await clearAll();
    });

    // -----------------------------------------------------------------------
    // Map: 2-D box brush (the hand-rolled gesture, on boxFilter values).
    // -----------------------------------------------------------------------

    await t.test("map box brush: drag creates the box, drag inside moves it", async () => {
      await clearAll();
      const mapChart = chartByTitle("Pickup map");
      const mapSvg = mapChart.querySelector("svg");
      // The map's viewBox is data-extent derived (0 0 340 H); give the svg
      // exactly that geometry so client px map 1:1 to viewBox units.
      const vb = mapSvg.getAttribute("viewBox").split(/\s+/).map(Number);
      const H = vb[3];
      stubRect(mapSvg, 340, H);
      const mx = (fx) => 340 * fx;
      const my = (fy) => H * fy;

      // Create-new: drag a rectangle.
      ptr(mapSvg, "pointerdown", mx(0.42), my(0.30));
      ptr(mapSvg, "pointermove", mx(0.62), my(0.52));
      await settle();
      ptr(mapSvg, "pointerup", mx(0.62), my(0.52));
      await settle();
      assert.equal(chips().length, 1, "one geo chip");
      assert.match(chipText(), /geo .* lat, .* lon/);
      const band = bandOf(mapSvg);
      assert.equal(band.visible, true, "brush band visible");
      assert.ok(band.w > 0 && band.h > 0, "band covers the brushed box");
      assert.notEqual(shownStat(), "200,000", "geo filter cross-filtered the dashboard");

      // Manipulate: a press INSIDE the box moves it (the band tracks live).
      // The drag delta is +0.05 in both axes → the band translates by
      // exactly that many viewBox units (the projection is linear, scale 1).
      const before = bandOf(mapSvg);
      ptr(mapSvg, "pointerdown", mx(0.52), my(0.41));
      ptr(mapSvg, "pointermove", mx(0.57), my(0.46));
      await settle();
      const moved = bandOf(mapSvg);
      assert.equal(chips().length, 1, "moving keeps exactly one geo filter");
      assert.ok(Math.abs(moved.x - (before.x + 0.05 * 340)) < 1e-6, "band translated right with the drag");
      assert.ok(Math.abs(moved.y - (before.y + 0.05 * H)) < 1e-6, "band translated down with the drag");
      ptr(mapSvg, "pointerup", mx(0.57), my(0.46));
      await settle();
      assert.equal(chips().length, 1, "release keeps the moved box");

      // Double-click clears the geo dimension.
      mapSvg.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true }));
      await settle();
      assert.equal(chips().length, 0, "double-click clears the geo filter");
      assert.equal(bandOf(mapSvg).visible, false, "band hidden after clear");
    });

    // -----------------------------------------------------------------------
    // Header counts include the chart's own filter (regression: brushing the
    // hour chart used to leave its header at "200,000 / 200,000").
    // -----------------------------------------------------------------------

    await t.test("chart header counts include the chart's own filter", async () => {
      await clearAll();
      const hourChart = chartByTitle("Pickup hour of day");
      const hourSvg = hourChart.querySelector("svg");
      stubRect(hourSvg);
      const HOUR_BINS = 24;
      const hourBinX = (b) => PLOT_X + b * (PLOT_W / HOUR_BINS) + PLOT_W / (2 * HOUR_BINS);
      const num = (s) => Number(s.replace(/,/g, ""));

      // Brush hours 08:00–13:00 (bins 8..12).
      ptr(hourSvg, "pointerdown", hourBinX(8));
      ptr(hourSvg, "pointermove", hourBinX(12));
      await settle();
      ptr(hourSvg, "pointerup", hourBinX(12));
      await settle();
      assert.equal(chips().length, 1, "hour brush produced one chip");
      assert.match(chipText(), /hour 08:00–13:00/);

      // The hour chart's header now reflects its OWN filter: below the
      // dataset total and equal to the fully filtered set (the stats panel).
      const hourHeader = shownOf(hourChart);
      const hourCount = num(hourHeader);
      assert.ok(hourCount > 0 && hourCount < 200000,
        `hour header is a filtered subset, got: ${hourHeader}`);
      assert.equal(hourCount, num(shownStat()), "hour header = filtered trips stat");

      // Other charts are unchanged in meaning: their headers also equal the
      // fully filtered count (their dimensions aren't the brushed one).
      assert.equal(shownOf(fareChart), hourHeader, "fare header = filtered count");
      assert.equal(shownOf(boroughChart), hourHeader, "borough header = filtered count");
      assert.equal(shownOf(heatChart), hourHeader, "heatmap header = filtered count");

      // The BARS stay exclude-self (crossfilter): with only the hour filter
      // active and hour excluded, every hour bar's overlay equals its full
      // bar — the distribution stays extensible.
      const fullBars = hourSvg.querySelectorAll("g")[0].querySelectorAll("rect");
      const filterBars = hourSvg.querySelectorAll("g")[1].querySelectorAll("rect");
      assert.equal(
        filterBars[10].getAttribute("height"), fullBars[10].getAttribute("height"),
        "in-range bar overlay equals the full bar (exclude-self)",
      );
      assert.equal(
        filterBars[3].getAttribute("height"), fullBars[3].getAttribute("height"),
        "out-of-range bar overlay equals the full bar too (exclude-self)",
      );

      // Hover semantics (now surfaced in the consolidated header): "shown"
      // = visible in the selection (include-self, matching the header count).
      // Bins inside the brushed range sum to the header count; bins outside
      // read 0.
      const readShown = async (b) => {
        ptr(hourSvg, "pointermove", hourBinX(b));
        await settle();
        const m = hourChart.querySelector("[data-hover]")
          .textContent.match(/— ([\d,]+) shown/);
        assert.ok(m, `hover label parsed: ${hourChart.querySelector("[data-hover]").textContent}`);
        return num(m[1]);
      };
      assert.equal(await readShown(5), 0, "bin outside the selection shows 0");
      let sum = 0;
      for (let b = 8; b <= 12; b++) sum += await readShown(b);
      assert.equal(sum, hourCount, "in-range 'shown' counts sum to the header");

      await clearAll();
      assert.equal(shownOf(hourChart), "200,000", "cleared header returns to the total");
    });

    // The perf toggle is wired (requirement 7): it shows without crashing.
    await t.test("perf toggle shows the recompute HUD", async () => {
      const toggle = app.querySelector(".perf-toggle");
      assert.ok(toggle, "recompute-ms toggle present");
      toggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await settle();
      assert.ok(!app.querySelector(".perf-hud").hasAttribute("hidden"), "perf hud shows");
      assert.match(app.querySelector(".perf-hud").textContent, /filter recompute: .* ms/);
    });
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(saved)) globalThis[key] = value;
    dom.window.close();
  }
});