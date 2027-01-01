/**
 * Smoke test: boot the real browser app (src/app.js) inside jsdom against a
 * small generated dataset (same pipeline as production: generate → encode →
 * fetch → decodeTable), and assert the explorer actually works — it renders
 * a windowed table, filters by value and status, and re-sorts on header
 * clicks.
 *
 * jsdom is a test-only dependency; the demo itself stays zero-dependency.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
import { waitFor } from "@orditojs/core/testing";
import { generate, encodeTelemetry } from "../scripts/generate-data.mjs";

const ROWS = 20_000;

test("the explorer app boots, filters, and sorts in a DOM", async () => {
  const dom = new JSDOM(`<!doctype html><html><body><div id="app" data-ordito-explorer data-telemetry-url="data/telemetry.bin"></div></body></html>`, {
    url: "http://localhost:4173/",
    pretendToBeVisual: true,
  });
  const saved = {};
  for (const key of [
    "window",
    "document",
    "DOMParser",
    "HTMLElement",
    "Node",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "CustomEvent",
  ]) {
    saved[key] = globalThis[key];
    if (key === "window") {
      globalThis.window = dom.window;
    } else {
      globalThis[key] = dom.window[key];
    }
  }

  // fetch(): serve a small generated dataset from the real encoder.
  const bytes = encodeTelemetry(generate(ROWS));
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, "data/telemetry.bin");
    return new Response(bytes, {
      status: 200,
      headers: { "content-length": String(bytes.byteLength) },
    });
  };

  let disposeAllExplorers = () => {};
  try {
    const appModule = await import("../src/app.js");
    disposeAllExplorers = appModule.disposeAllExplorers;

    const doc = dom.window.document;
    const app = doc.getElementById("app");
    await waitFor(() => app.querySelectorAll('[data-testid="row"]').length > 0, {
      timeout: 4000,
    });

    // Stable hooks are part of the dual-use contract for browser e2e tests.
    assert.equal(app.getAttribute("data-testid"), "million-rows-explorer");
    assert.equal(app.getAttribute("aria-busy"), "false");
    assert.equal(app.querySelector('[data-testid="resource-state"]').textContent, "ready");
    assert.ok(app.querySelector('[data-testid="table-scroll"]'));
    assert.ok(app.querySelector('[data-testid="row"]').hasAttribute("data-row-id"));

    // Structure.
    assert.ok(app.querySelector("h1"), "title rendered");
    assert.equal(app.querySelectorAll(".th").length, 6, "six sortable headers");
    assert.equal(app.querySelectorAll(".resizer").length, 6, "six resize handles");
    assert.equal(app.querySelectorAll(".chip").length, 3, "three status chips");

    // The virtualized table rendered only a window of rows, not 20k.
    const rows = [...app.querySelectorAll('[data-testid="row"]')];
    assert.ok(rows.length > 0, "windowed rows rendered");
    assert.ok(rows.length < 200, `only a window of rows is in the DOM (${rows.length})`);

    // The HUD reports the dataset and the latest resource state.
    const hud = app.querySelector('[data-testid="perf-hud"]').textContent;
    assert.match(hud, /20,000 rows/);
    assert.match(hud, /decode/);
    assert.match(hud, /resource\s+ready/);

    const matchLine = () => app.querySelector('[data-testid="match-line"]').textContent;
    assert.match(matchLine(), /20,000 \/ 20,000 rows/);

    // --- filter by value: every visible row respects the bound ---------------
    const minInput = app.querySelector('[data-testid="filter-min"]');
    minInput.value = "45";
    minInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await waitFor(() => {
      const values = [...app.querySelectorAll('[data-testid="row"] .num')].map((el) =>
        Number(el.textContent),
      );
      return !matchLine().includes("20,000 / 20,000") && values.length > 0 &&
        values.every((value) => value >= 45);
    });

    // --- status chip toggles off a class -------------------------------------
    const faultChip = app.querySelector('[data-testid="status-fault"]');
    assert.match(faultChip.className, /\bon\b/, "fault chip starts on");
    faultChip.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await waitFor(() =>
      faultChip.classList.contains("off") &&
      ![...app.querySelectorAll('[data-testid="row-status"]')].some((el) =>
        el.textContent.includes("fault"),
      ),
    );

    // --- sort: clicking a header flips the mark and re-renders ---------------
    const valueHeader = app.querySelector('[data-testid="sort-value"]');
    valueHeader.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await waitFor(() => {
      const mark = valueHeader.querySelector(".mark");
      return mark.classList.contains("on") && /[↑↓]/.test(mark.textContent);
    });
  } finally {
    disposeAllExplorers();
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
    dom.window.close();
  }
});
