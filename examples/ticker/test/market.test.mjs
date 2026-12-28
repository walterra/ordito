/**
 * Feed & market tests — the simulated exchange, headless. Determinism and
 * rate control are the contract the browser app's frame loop relies on.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { mulberry32, gaussian } from "../src/rng.js";
import {
  createMarket,
  createFeed,
  applyTick,
  readHistory,
  changePct,
  HISTORY_LEN,
} from "../src/market.js";

test("mulberry32 is deterministic per seed", () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const c = mulberry32(43);
  for (let i = 0; i < 100; i += 1) {
    const x = a();
    assert.equal(x, b(), "same seed → same stream");
    assert.ok(x >= 0 && x < 1);
    assert.notEqual(x, c(), "different seed → different stream");
  }
});

test("gaussian produces finite, centered samples", () => {
  const rng = mulberry32(7);
  let sum = 0;
  let maxAbs = 0;
  const n = 5000;
  for (let i = 0; i < n; i += 1) {
    const g = gaussian(rng);
    assert.ok(Number.isFinite(g));
    sum += g;
    maxAbs = Math.max(maxAbs, Math.abs(g));
  }
  assert.ok(Math.abs(sum / n) < 0.1, `mean ≈ 0 (got ${sum / n})`);
  assert.ok(maxAbs < 6, `no wild tails (max |g| = ${maxAbs})`);
});

test("the market builds 1,000 unique symbols", () => {
  const market = createMarket({ count: 1000, seed: 42 });
  assert.equal(market.count, 1000);
  const tickers = new Set();
  for (const sym of market.symbols) {
    assert.match(sym.ticker, /^[A-Z]{3}$/, `ticker ${sym.ticker}`);
    assert.ok(!tickers.has(sym.ticker), `unique ticker ${sym.ticker}`);
    tickers.add(sym.ticker);
    assert.ok(sym.open > 0 && Number.isFinite(sym.open));
    assert.equal(sym.price.peek(), sym.open, "opens at its price");
    assert.equal(sym.tick.peek(), 0);
    assert.equal(sym.dir.peek(), 0);
    assert.ok(sym.vol > 0 && sym.vol < 0.01);
    assert.ok(typeof sym.name === "string" && sym.name.length > 3);
  }
  assert.equal(tickers.size, 1000);
});

test("the market is deterministic: same seed → same books", () => {
  const a = createMarket({ count: 200, seed: 9 });
  const b = createMarket({ count: 200, seed: 9 });
  const c = createMarket({ count: 200, seed: 10 });
  for (let i = 0; i < 200; i += 1) {
    assert.equal(a.symbols[i].ticker, b.symbols[i].ticker);
    assert.equal(a.symbols[i].open, b.symbols[i].open);
    assert.equal(a.symbols[i].vol, b.symbols[i].vol);
    assert.notEqual(a.symbols[i].open, c.symbols[i].open);
  }
});

test("applyTick updates direction, ring and version", () => {
  const market = createMarket({ count: 4, seed: 1 });
  const sym = market.symbols[0];
  const open = sym.open;
  const up = open * 1.1;
  applyTick(sym, up);
  assert.equal(sym.dir.peek(), 1);
  assert.equal(sym.price.peek(), up);
  assert.equal(sym.tick.peek(), 1);
  assert.ok(changePct(sym) > 0.09);

  applyTick(sym, up * 0.9);
  assert.equal(sym.dir.peek(), -1);
  assert.equal(sym.tick.peek(), 2);

  // The ring holds the last HISTORY_LEN prices, oldest → newest. Slots are
  // float32, so compare with a tight tolerance, not exact identity.
  const hist = readHistory(sym);
  assert.equal(hist.length, HISTORY_LEN);
  assert.ok(Math.abs(hist[HISTORY_LEN - 1] - up * 0.9) < 1e-3);
  assert.ok(Math.abs(hist[HISTORY_LEN - 2] - up) < 1e-3);
  assert.ok(Math.abs(hist[0] - open) < 1e-3, "untouched slots still hold the open");
});

test("the feed lands on the configured rate over a second of 60fps frames", () => {
  const market = createMarket({ count: 1000, seed: 42 });
  const feed = createFeed(market, { rate: 1000, seed: 7 });

  let t = 0;
  let total = 0;
  for (let frame = 0; frame < 60; frame += 1) {
    t += 1000 / 60;
    total += feed.pump(t);
  }
  // Credit-based pacing: floor per frame loses < 1 tick/frame, never gains.
  assert.ok(total >= 940 && total <= 1000, `~1,000 updates in 1s (got ${total})`);
});

test("a stalled tab catches up bounded, never floods", () => {
  const market = createMarket({ count: 100, seed: 2 });
  const feed = createFeed(market, { rate: 1000, seed: 3 });
  feed.pump(0);
  // 5 seconds of wall time → at most the 100ms catch-up cap at 1000/s.
  const n = feed.pump(5000);
  assert.ok(n >= 99 && n <= 101, `bounded catch-up (got ${n})`);
});

test("paused feed generates nothing and resumes without a burst", () => {
  const market = createMarket({ count: 100, seed: 2 });
  const feed = createFeed(market, { rate: 1000, seed: 3 });
  feed.pump(0);
  feed.setPaused(true);
  feed.pump(500);
  feed.pump(1000);
  feed.setPaused(false);
  const n = feed.pump(1016); // one frame after resume
  assert.ok(n <= 30, `no catch-up burst after pause (got ${n})`);
});

test("two feeds with the same seed produce identical prices", () => {
  const run = () => {
    const market = createMarket({ count: 500, seed: 42 });
    const feed = createFeed(market, { rate: 1000, seed: 7 });
    let t = 0;
    for (let f = 0; f < 120; f += 1) {
      t += 1000 / 60;
      feed.pump(t);
    }
    return market.symbols.map((s) => s.price.peek());
  };
  const a = run();
  const b = run();
  assert.deepEqual(a, b, "byte-identical price books");
});

test("prices stay positive and sane under a heavy feed", () => {
  const market = createMarket({ count: 1000, seed: 42 });
  const feed = createFeed(market, { rate: 10000, seed: 7 });
  let t = 0;
  for (let f = 0; f < 1200; f += 1) {
    t += 1000 / 60;
    feed.pump(t); // 20 seconds at 10k/s = 200k ticks
  }
  for (const sym of market.symbols) {
    const p = sym.price.peek();
    assert.ok(Number.isFinite(p) && p >= 0.01, `finite price for ${sym.ticker}`);
    assert.ok(p > sym.open * 0.05 && p < sym.open * 20, "bounded random walk");
    const hist = readHistory(sym);
    for (const v of hist) assert.ok(Number.isFinite(v));
  }
});