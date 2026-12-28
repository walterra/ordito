/**
 * Sorting, leaderboard and the virtualized row source — pure reactive logic,
 * no DOM, so the reactivity under fire is testable headlessly.
 *
 * The `frame` signal is the version gate: the app bumps it exactly once per
 * animation frame (inside the same batch() as the feed's ticks), and every
 * order-sensitive computed here reads it. That collapses "1,000 ticks/sec"
 * into "≤ 1 reorder pass per frame": the sort runs once per frame no matter
 * how many ticks landed, and row text/sparkline bindings still update
 * surgically per symbol because they track the symbol's own signals, not
 * `frame`.
 */

import { signal, computed } from "@orditojs/core";
import { changePct } from "./market.js";

/** Sortable column keys. */
export const SORT_KEYS = ["symbol", "price", "change"];

/** Sort value of a symbol under `key` (peek-based: frame-gated reads). */
function sortValue(sym, key) {
  if (key === "symbol") return sym.ticker;
  if (key === "change") return changePct(sym);
  return sym.price.peek();
}

/**
 * @param market   the market from createMarket()
 * @param frame    Signal<number>, bumped once per animation frame by the app
 */
export function createBoard(market, frame) {
  const sortKey = signal("price");
  const sortDir = signal(-1); // -1 desc, 1 asc

  /**
   * The full row order (symbol indices), recomputed at most once per frame
   * bump. Tie-break on id keeps the sort deterministic when values are equal.
   */
  const order = computed(() => {
    frame(); // version gate: invalidate once per frame, not once per tick
    const key = sortKey();
    const dir = sortDir();
    const symbols = market.symbols;
    const idx = new Array(symbols.length);
    const keys = new Array(symbols.length);
    for (let i = 0; i < symbols.length; i += 1) {
      idx[i] = i;
      keys[i] = sortValue(symbols[i], key);
    }
    idx.sort((a, b) => {
      const ka = keys[a];
      const kb = keys[b];
      if (ka < kb) return -dir;
      if (ka > kb) return dir;
      return a - b;
    });
    return idx;
  });

  /** The leaderboard: the 10 biggest gainers, best first. */
  const top = computed(() => {
    frame();
    const symbols = market.symbols;
    const ranked = order.peek().slice().sort(
      (a, b) => changePct(symbols[b]) - changePct(symbols[a]),
    );
    return ranked.slice(0, 10).map((i) => symbols[i]);
  });

  /** Click-to-sort: same column flips direction, new column takes its default. */
  function toggleSort(key) {
    if (!SORT_KEYS.includes(key)) return;
    if (sortKey() === key) {
      sortDir.update((d) => -d);
    } else {
      sortKey.set(key);
      sortDir.set(key === "symbol" ? 1 : -1);
    }
  }

  return { sortKey, sortDir, order, top, toggleSort };
}

/**
 * The lazy row source for virtualKeyed: `count()` tracks the order (so a
 * sort or a frame bump re-windows the table), `slice()` materializes only
 * the visible window of row objects. Rows carry their absolute source index
 * so each row can position itself (`top: index * ROW_H`).
 */
export function createRowSource(market, board) {
  return {
    count() {
      return board.order().length; // tracked: frame bump / sort change re-windows
    },
    slice(start, end) {
      const ord = board.order.peek();
      const rows = [];
      const stop = Math.min(end, ord.length);
      for (let k = start; k < stop; k += 1) {
        rows.push({ index: k, sym: market.symbols[ord[k]] });
      }
      return rows;
    },
  };
}