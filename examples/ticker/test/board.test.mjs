/**
 * Board tests — sorting, the leaderboard, the virtualized row source, and
 * the frame-gated coalescing that is the heart of the demo: N ticks in one
 * batch → one flush, one reorder pass.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { signal, computed, effect, batch } from "@orditojs/core";

import { createMarket, createFeed, applyTick, changePct } from "../src/market.js";
import { createBoard, createRowSource, SORT_KEYS } from "../src/board.js";

function fixture(count = 100, seed = 5) {
  const market = createMarket({ count, seed });
  const frame = signal(0);
  const board = createBoard(market, frame);
  return { market, frame, board };
}

/** Re-sort by reading the order after a frame bump. */
function sortedSyms(market, board) {
  return board.order.peek().map((i) => market.symbols[i]);
}

test("price sort: desc and asc", () => {
  const { market, frame, board } = fixture();
  batch(() => frame.update((v) => v + 1));
  const desc = sortedSyms(market, board);
  for (let i = 1; i < desc.length; i += 1) {
    assert.ok(desc[i - 1].price.peek() >= desc[i].price.peek(), "desc order");
  }
  board.toggleSort("price"); // flips direction
  const asc = sortedSyms(market, board);
  for (let i = 1; i < asc.length; i += 1) {
    assert.ok(asc[i - 1].price.peek() <= asc[i].price.peek(), "asc order");
  }
  assert.deepEqual(
    asc.map((s) => s.id),
    desc.map((s) => s.id).reverse(),
    "asc is the exact mirror of desc (no ties in this fixture)",
  );
});

test("symbol sort is lexicographic and ascending by default", () => {
  const { market, frame, board } = fixture();
  batch(() => frame.update((v) => v + 1));
  board.toggleSort("symbol");
  const syms = sortedSyms(market, board);
  assert.equal(board.sortDir.peek(), 1);
  for (let i = 1; i < syms.length; i += 1) {
    assert.ok(syms[i - 1].ticker < syms[i].ticker, "lexicographic");
  }
});

test("change sort ranks biggest gainers first", () => {
  const { market, frame, board } = fixture();
  batch(() => frame.update((v) => v + 1));
  board.toggleSort("price"); // price → change
  board.toggleSort("change"); // ensure the change column is active
  const syms = sortedSyms(market, board);
  assert.equal(board.sortKey.peek(), "change");
  for (let i = 1; i < syms.length; i += 1) {
    assert.ok(changePct(syms[i - 1]) >= changePct(syms[i]), "gainers first");
  }
});

test("toggleSort only touches known keys", () => {
  const { board } = fixture(10);
  board.toggleSort("nope");
  assert.equal(board.sortKey.peek(), "price");
  assert.ok(SORT_KEYS.includes(board.sortKey.peek()));
});

test("the leaderboard is the 10 global top gainers", () => {
  const { market, frame, board } = fixture(300, 11);
  // Perturb prices so gainers are known and non-trivial.
  batch(() => {
    for (let i = 0; i < market.symbols.length; i += 3) {
      applyTick(market.symbols[i], market.symbols[i].open * (1 + i / 100));
    }
    frame.update((v) => v + 1);
  });
  const top = board.top.peek();
  assert.equal(top.length, 10);
  for (let i = 1; i < top.length; i += 1) {
    assert.ok(changePct(top[i - 1]) >= changePct(top[i]), "best first");
  }
  const best = market.symbols.reduce((a, b) =>
    changePct(a) >= changePct(b) ? a : b,
  );
  assert.equal(top[0].id, best.id, "the global gainer leads the board");
});

test("frame-gated coalescing: 500 ticks in one batch → one order flush", () => {
  const { market, frame, board } = fixture(1000, 3);
  board.order(); // baseline compute

  let orderRuns = 0;
  effect(() => {
    board.order();
    orderRuns += 1;
  });
  assert.equal(orderRuns, 1, "effect ran once at creation");

  // 500 separate trades across 500 distinct symbols, then ONE frame bump —
  // all inside a single batch.
  batch(() => {
    for (let i = 0; i < 500; i += 1) {
      const sym = market.symbols[i];
      applyTick(sym, sym.open * 2);
    }
    frame.update((v) => v + 1);
  });

  assert.equal(orderRuns, 2, "one flush for the whole batch, not 500");
  // Switch to the change column: all 500 ticked symbols share pct = +100%,
  // so the id tie-break decides — id 0 must lead, and the unticked tail
  // (pct 0) must sit at the bottom.
  batch(() => {
    board.toggleSort("change");
    frame.update((v) => v + 1);
  });
  const syms = sortedSyms(market, board);
  assert.equal(syms[0].id, 0, "tie-break on id puts the first gainer first");
  assert.ok(changePct(syms[0]) >= changePct(syms[syms.length - 1]));
});

test("per-symbol bindings stay fine-grained: a tick wakes only its own reader", () => {
  const { market, frame, board } = fixture(200, 4);
  batch(() => {
    frame.update((v) => v + 1);
  });

  const target = market.symbols[77];
  let targetRuns = 0;
  let orderRuns = 0;
  effect(() => {
    target.price(); // stands in for the row's price cell
    targetRuns += 1;
  });
  effect(() => {
    board.order();
    orderRuns += 1;
  });
  const before = { target: targetRuns, order: orderRuns };

  // Ticks to OTHER symbols: nothing may wake, not even via frame — the
  // frame signal is the only thing that invalidates the order.
  batch(() => {
    for (const sym of market.symbols) {
      if (sym !== target) applyTick(sym, sym.price.peek() * 1.001);
    }
  });
  assert.equal(targetRuns, before.target, "other symbols' trades stay off-row");

  // One trade on the target + one frame bump → exactly one wake each.
  batch(() => {
    applyTick(target, target.price.peek() * 1.01);
    frame.update((v) => v + 1);
  });
  assert.equal(targetRuns, before.target + 1);
  assert.equal(orderRuns, before.order + 1);
});

test("the row source windows lazily with absolute indices", () => {
  const { market, frame, board } = fixture(1000, 6);
  const source = createRowSource(market, board);
  assert.equal(source.count(), 1000);

  const win = source.slice(990, 1000);
  assert.equal(win.length, 10);
  for (let k = 0; k < win.length; k += 1) {
    assert.equal(win[k].index, 990 + k, "absolute index drives row top");
    assert.equal(win[k].sym, market.symbols[board.order.peek()[990 + k]]);
  }

  // count() tracks the order: a frame bump re-windows (this is what makes
  // virtualKeyed re-reconcile when the sort order changes).
  let runs = 0;
  effect(() => {
    source.count();
    runs += 1;
  });
  assert.equal(runs, 1);
  batch(() => frame.update((v) => v + 1));
  assert.equal(runs, 2, "tracked count re-runs on a frame bump");
});