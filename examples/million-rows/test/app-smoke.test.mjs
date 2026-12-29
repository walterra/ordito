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
import { generate, encodeTelemetry } from "../scripts/generate-data.mjs";

const ROWS = 20_000;

test("the explorer app boots, filters, and sorts in a DOM", async () => {
  // --- a browser-shaped global environment ---------------------------------
  const dom = new JSDOM(`<!doctype html><html><body><div id="app"></div></body></html>`, {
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
  globalThis.fetch = async () =>
    new Response(bytes, {
      status: 200,
      headers: { "content-length": String(bytes.byteLength) },
    });

  try {
    // --- boot the app -------------------------------------------------------
    await import("../src/app.js");

    const doc = dom.window.document;
    const app = doc.getElementById("app");
    // Wait for the resource to settle and effects to flush.
    let rows = [];
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 10));
      rows = [...app.querySelectorAll(".row")];
      if (rows.length > 0) break;
    }

    // Structure.
    assert.ok(app.querySelector("h1"), "title rendered");
    assert.equal(app.querySelectorAll(".th").length, 6, "six sortable headers");
    assert.equal(app.querySelectorAll(".resizer").length, 6, "six resize handles");
    assert.equal(app.querySelectorAll(".chip").length, 3, "three status chips");

    // The virtualized table rendered only a window of rows, not 20k.
    assert.ok(rows.length > 0, "windowed rows rendered");
    assert.ok(rows.length < 200, `only a window of rows is in the DOM (${rows.length})`);

    // The HUD reports the dataset.
    const hud = app.querySelector(".hud").textContent;
    assert.match(hud, /20,000 rows/);
    assert.match(hud, /decode/);

    const matchLine = () => app.querySelector(".match-line").textContent;
    assert.match(matchLine(), /20,000 \/ 20,000 rows/);

    // --- filter by value: every visible row respects the bound ---------------
    const minInput = app.querySelector('input[aria-label="min value"]');
    minInput.value = "45";
    minInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 10));
      if (!matchLine().includes("20,000 / 20,000")) break;
    }
    assert.doesNotMatch(matchLine(), /20,000 \/ 20,000/, "match count shrank");
    const values = [...app.querySelectorAll(".row .num")].map((el) =>
      Number(el.textContent),
    );
    assert.ok(values.length > 0, "rows still rendered after filtering");
    assert.ok(values.every((v) => v >= 45), `all visible values >= 45 (${values.join(",")})`);

    // --- status chip toggles off a class -------------------------------------
    const faultChip = [...app.querySelectorAll(".chip")].find((c) =>
      c.textContent.includes("fault"),
    );
    assert.match(faultChip.className, /\bon\b/, "fault chip starts on");
    faultChip.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.match(faultChip.className, /\boff\b/, "fault chip toggled off");
    const statuses = [...app.querySelectorAll(".row > span:last-child")].map((el) =>
      el.textContent.trim(),
    );
    assert.ok(!statuses.includes("fault"), "no fault rows visible");

    // --- sort: clicking a header flips the mark and re-renders ---------------
    const valueHeader = [...app.querySelectorAll(".th")].find((h) =>
      h.textContent.includes("value"),
    );
    valueHeader.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    const mark = valueHeader.querySelector(".mark");
    assert.match(mark.className, /\bon\b/, "value header shows the active sort");
    assert.match(mark.textContent, /[↑↓]/);
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
  }
});