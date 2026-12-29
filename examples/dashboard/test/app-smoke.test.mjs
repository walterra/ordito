/**
 * Smoke test: boot the real browser app (src/app.js) inside jsdom against
 * the real generated dataset, and assert the dashboard actually renders —
 * charts, filter bar, stats and the virtualized table — and that a simulated
 * click on a borough bar cross-filters the whole page.
 *
 * jsdom is a repo devDependency (test-only; the demo itself stays
 * zero-dependency). Skipped gracefully if the dataset has not been generated.
 *
 * Interactions are dispatched as pointer events (the charts use pointer
 * events + capture for the drag-brush gesture), not mouse events.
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

test("the dashboard app boots and cross-filters in a DOM", async (t) => {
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
  // fetch(): serve the real dataset from disk, with a content-length.
  const bin = readFileSync(binPath);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    new Response(bin, {
      status: 200,
      headers: { "content-length": String(bin.byteLength) },
    });

  try {
    // --- boot the app --------------------------------------------------------
    await import(join(root, "src", "app.js"));

    // Wait for the resource to settle and effects to flush.
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 10));
      if (dom.window.document.querySelectorAll(".chart-svg").length >= 7) break;
    }

    const doc = dom.window.document;
    const app = doc.getElementById("app");

    // Structure: header, 4 stat cards, filter bar, 4 charts + map, table.
    assert.ok(app.querySelector("h1"), "masthead rendered");
    assert.equal(app.querySelectorAll(".stat").length, 4, "four stat cards");
    assert.equal(app.querySelectorAll(".chart-svg").length, 7, "six charts + the map");
    assert.equal(app.querySelectorAll(".map-borough").length, 5, "borough polygons (4 boroughs + Rockaways sliver)");
    assert.ok(app.querySelectorAll(".map-cell").length > 200,
      `density grid rendered (${app.querySelectorAll(".map-cell").length} non-empty cells)`);
    assert.equal(app.querySelectorAll(".chip").length, 0, "no filters initially");
    assert.ok(app.querySelector(".chart-total").textContent.includes("200,000"),
      "chart totals show the full dataset");

    // The virtualized table rendered only a window of rows, not 200k.
    const rows = app.querySelectorAll(".row");
    assert.ok(rows.length > 0 && rows.length < 100, `windowed rows: ${rows.length}`);

    // --- cross-filter: click the JFK bar in the borough chart ----------------
    // (a click = pointerdown + pointerup below the drag slop, no movement)
    const boroughChart = [...app.querySelectorAll(".chart")].find((c) =>
      c.querySelector("h3")?.textContent === "Borough",
    );
    assert.ok(boroughChart, "borough chart found");
    const boroughSvg = boroughChart.querySelector("svg");
    // jsdom has no layout: give the svg the real viewBox geometry so pointer
    // coordinates map to bars.
    boroughSvg.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 340, height: 104, right: 340, bottom: 104,
      x: 0, y: 0, toJSON() {},
    });
    // JFK is row index 4: y = PLOT_Y + 4 * rowH + rowH / 2 ≈ 67.5 (the bars
    // are horizontal — the row axis is vertical).
    boroughSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerdown", { bubbles: true, clientX: 120, clientY: 67.5 }),
    );
    boroughSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerup", { bubbles: true, clientX: 120, clientY: 67.5 }),
    );
    await new Promise((r) => setTimeout(r, 50));

    // A filter chip appeared; the stats panel changed; rows re-windowed.
    assert.equal(app.querySelectorAll(".chip").length, 1, "one filter chip");
    assert.match(app.querySelector(".chip").textContent, /JFK/);
    const shown = app.querySelectorAll(".stat")[1].querySelector(".stat-value").textContent;
    assert.notEqual(shown, "200,000", "filtered trips stat updated");
    assert.ok(!app.querySelector(".clear").hasAttribute("disabled"),
      "clear-all is enabled while a filter is active");

    // Clearing restores the full set.
    app.querySelector(".clear").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(app.querySelectorAll(".chip").length, 0, "filters cleared");
    assert.equal(
      app.querySelectorAll(".stat")[1].querySelector(".stat-value").textContent,
      "200,000",
      "filtered stat back to total",
    );

    // --- drag a bin range on the fare histogram ------------------------------
    // (pointer events, captured on the svg: both down and up target the chart)
    const fareChart = [...app.querySelectorAll(".chart")].find((c) =>
      c.querySelector("h3")?.textContent === "Fare per trip",
    );
    assert.ok(fareChart, "fare chart found");
    const fareSvg = fareChart.querySelector("svg");
    fareSvg.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 340, height: 150, right: 340, bottom: 150,
      x: 0, y: 0, toJSON() {},
    });
    // 36 bins across a 328px plot → binW ≈ 9.1px; drag from bin 8 to bin 12.
    const binX = (b) => 6 + b * (328 / 36) + 328 / 72;
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerdown", { bubbles: true, clientX: binX(8), clientY: 60 }),
    );
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointermove", { bubbles: true, clientX: binX(12), clientY: 60 }),
    );
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerup", { bubbles: true, clientX: binX(12), clientY: 60 }),
    );
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(app.querySelectorAll(".chip").length, 1, "drag produced a fare chip");
    assert.match(app.querySelector(".chip").textContent, /fare/);
    assert.notEqual(
      app.querySelectorAll(".stat")[1].querySelector(".stat-value").textContent,
      "200,000",
      "fare range filtered the set",
    );
    // Dragging the same range again REPLACES it with an identical value
    // (brush semantics: no toggle-off on drags).
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerdown", { bubbles: true, clientX: binX(8), clientY: 60 }),
    );
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointermove", { bubbles: true, clientX: binX(12), clientY: 60 }),
    );
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("pointerup", { bubbles: true, clientX: binX(12), clientY: 60 }),
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(app.querySelectorAll(".chip").length, 1, "re-drag of the same range keeps the filter");
    // Double-click clears the dimension.
    fareSvg.dispatchEvent(
      new dom.window.MouseEvent("dblclick", { bubbles: true, clientX: binX(8), clientY: 60 }),
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(app.querySelectorAll(".chip").length, 0, "double-click clears the dimension");
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(saved)) globalThis[key] = value;
    dom.window.close();
  }
});