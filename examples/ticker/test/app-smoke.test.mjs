/**
 * Smoke test: boot the real browser app (src/app.js) inside jsdom against
 * the real simulated feed, and assert the ticker actually behaves —
 * virtualized rows only, sparklines drawn, the HUD counting, sorting
 * reordering the table without disturbing scroll position, and pause
 * freezing the feed.
 *
 * jsdom is a repo devDependency (test-only; the demo itself stays
 * zero-dependency). Canvas has no 2d implementation in jsdom, so the test
 * swaps in a recording stub before importing the app.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  const dom = new JSDOM(
    `<!doctype html><html><body><div id="app"></div></body></html>`,
    { url: "http://localhost:4174/", pretendToBeVisual: true },
  );

  // --- a browser-shaped global environment ----------------------------------
  const saved = {};
  const keys = [
    "window", "document", "Node", "HTMLElement", "Element", "Event",
    "MouseEvent", "DOMParser", "requestAnimationFrame", "cancelAnimationFrame",
  ];
  for (const key of keys) {
    saved[key] = globalThis[key];
    globalThis[key] = key === "window" ? dom.window : dom.window[key];
  }
  globalThis.window = dom.window;

  // --- canvas stub: jsdom has no 2d context; record the draws ---------------
  const canvasStats = { getContextCalls: 0, strokeCalls: 0, clearCalls: 0 };
  dom.window.HTMLCanvasElement.prototype.getContext = () => ({
    canvas: null,
    strokeCount: 0,
    clearRect() { canvasStats.clearCalls += 1; },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() { canvasStats.strokeCalls += 1; },
  });
  canvasStats.getContext = () => {};

  await import("../src/app.js");
  return { dom, canvasStats, saved, keys };
}

function teardown({ dom, saved, keys }) {
  for (const key of keys) globalThis[key] = saved[key];
  dom.window.close();
}

test("the ticker app boots, streams ticks and reorders under fire", async () => {
  const env = await boot();
  const { dom, canvasStats } = env;
  const doc = dom.window.document;

  try {
    const app = dom.window.__ticker;
    assert.ok(app, "app exposed its test hook");
    assert.equal(app.market.count, 1000, "a 1,000-symbol market");

    // --- structure ------------------------------------------------------------
    assert.ok(doc.querySelector("h1"), "masthead rendered");
    const rows = doc.querySelectorAll(".row");
    assert.ok(rows.length > 10 && rows.length < 100,
      `the table is virtualized — a window of rows, not 1,000 (got ${rows.length})`);
    assert.equal(doc.querySelectorAll(".board li").length, 10,
      "the leaderboard shows 10 gainers");

    // --- sparklines ------------------------------------------------------------
    assert.ok(canvasStats.strokeCalls >= rows.length,
      `every visible sparkline drew at least once (${canvasStats.strokeCalls} strokes)`);
    const strokesAtBoot = canvasStats.strokeCalls;

    // --- the feed is live: ticks flow, the HUD counts --------------------------
    const firstPrices = app.market.symbols.map((s) => s.price.peek());
    await sleep(700);
    const moved = app.market.symbols.filter(
      (s, i) => s.price.peek() !== firstPrices[i],
    ).length;
    assert.ok(moved > 50, `the feed moved many prices in ~0.7s (${moved})`);
    assert.ok(canvasStats.strokeCalls > strokesAtBoot, "sparklines keep redrawing");
    assert.ok(parseInt(doc.querySelector("[data-hud-upd]").textContent, 10) > 100,
      `HUD counts updates/sec (${doc.querySelector("[data-hud-upd]").textContent})`);

    // --- scroll position survives a reorder ------------------------------------
    // Simulate a scrolled viewport (the scroll listener writes this same
    // signal in a real browser), then sort by symbol.
    app.viewport.scrollTop.set(300);
    const orderBefore = app.board.order.peek().slice(0, 5).join(",");
    doc.querySelector(".thead .sortable").dispatchEvent(
      new dom.window.MouseEvent("click", { bubbles: true }),
    );
    await sleep(50);
    assert.notEqual(app.board.order.peek().slice(0, 5).join(","), orderBefore,
      "clicking Symbol reorders the table");
    assert.equal(app.viewport.scrollTop.peek(), 300,
      "…without touching the scroll position");

    // --- pause freezes the feed -------------------------------------------------
    doc.querySelector("[data-pause]").dispatchEvent(
      new dom.window.MouseEvent("click", { bubbles: true }),
    );
    const frameAtPause = app.frame.peek();
    await sleep(300);
    assert.equal(app.frame.peek(), frameAtPause, "paused: the frame version stops");
    assert.equal(app.feed.isPaused(), true);

    app.stop();
  } finally {
    teardown(env);
  }
});