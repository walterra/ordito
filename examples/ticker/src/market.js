/**
 * The simulated market — pure logic, no DOM. This module is what the tests
 * hammer; the browser app only wires it to requestAnimationFrame.
 *
 * A market is ~1,000 synthetic symbols. Each symbol carries:
 *   price  — a Signal<number> (the fine-grained unit: a tick wakes exactly
 *            the bindings/effects that read THIS symbol, never the table)
 *   dir    — a Signal<1|-1|0>, the direction of the last tick
 *   tick   — a Signal<number>, a version bumped on every trade (drives the
 *            per-row sparkline redraw)
 *   history— a Float32Array ring of the last HISTORY_LEN prices
 *
 * The feed is a paced random walk: `pump(now)` turns elapsed time into a
 * whole number of ticks at the configured rate (default 1,000 updates/sec),
 * picks a symbol per tick with a seeded PRNG, and applies it. Deterministic
 * for a given (market seed, feed seed, frame timeline) — and completely
 * offline.
 */

import { signal } from "@orditojs/core";
import { mulberry32, gaussian } from "./rng.js";

/** Sparkline history depth (prices kept per symbol). */
export const HISTORY_LEN = 48;

const ADJ = [
  "Quantum", "Vector", "Solar", "Iron", "Nova", "Cobalt", "Aurora", "Zenith",
  "Cinder", "Halcyon", "Vortex", "Ember", "Delta", "Orbit", "Lumen", "Tidal",
  "Crimson", "Arbor", "Nitro", "Echo",
];
const NOUN = [
  "Systems", "Dynamics", "Labs", "Holdings", "Industries", "Energy",
  "Robotics", "Materials", "Logistics", "Networks", "Bio", "Financial",
  "Metals", "Aerospace", "Grid", "Marine", "Textiles", "Chem", "Mining",
  "Compute",
];

/** Percent change vs. the session open. `price` overrides (for reactive reads). */
export function changePct(sym, price) {
  const p = price ?? sym.price.peek();
  return (p - sym.open) / sym.open;
}

/** Sparkline samples oldest → newest (a fresh array; the ring is mutated in place). */
export function readHistory(sym) {
  const out = new Array(HISTORY_LEN);
  for (let k = 0; k < HISTORY_LEN; k += 1) {
    out[k] = sym.history[(sym.head + k) % HISTORY_LEN];
  }
  return out;
}

/** Apply one trade to a symbol: direction, ring buffer, price, tick version. */
export function applyTick(sym, price) {
  const prev = sym.price.peek();
  sym.dir.set(price >= prev ? 1 : -1);
  sym.history[sym.head] = price;
  sym.head = (sym.head + 1) % HISTORY_LEN;
  sym.price.set(price);
  sym.tick.set(sym.tick.peek() + 1);
}

/**
 * Build a deterministic market of `count` symbols.
 * `seed` fixes prices, volatilities, names and tickers alike.
 */
export function createMarket({
  count = 1000,
  seed = 42,
  priceRange = [4, 480],
} = {}) {
  const rng = mulberry32(seed);
  const symbols = [];
  const usedTickers = new Set();

  for (let i = 0; i < count; i += 1) {
    // Unique 3-letter tickers: re-roll collisions.
    let ticker;
    do {
      ticker = String.fromCharCode(
        65 + ((rng() * 26) | 0),
        65 + ((rng() * 26) | 0),
        65 + ((rng() * 26) | 0),
      );
    } while (usedTickers.has(ticker));
    usedTickers.add(ticker);

    const open =
      priceRange[0] + rng() * (priceRange[1] - priceRange[0]);
    const history = new Float32Array(HISTORY_LEN).fill(open);
    symbols.push({
      id: i,
      ticker,
      name: `${ADJ[(rng() * ADJ.length) | 0]} ${NOUN[(rng() * NOUN.length) | 0]}`,
      open,
      price: signal(open),
      dir: signal(0),
      tick: signal(0),
      vol: 0.0003 + rng() * 0.0022, // per-tick volatility
      history,
      head: 0,
    });
  }

  return { symbols, count: symbols.length };
}

/**
 * The paced feed. `pump(nowMs)` applies `rate * elapsed` ticks (credit-based,
 * so the average lands on the configured rate) and returns how many it
 * applied. Time gaps are capped at CATCHUP_MS: a stalled tab wakes up and
 * catches up a bounded amount, never a flood.
 */
export function createFeed(market, { rate = 1000, seed = 7 } = {}) {
  const rng = mulberry32(seed);
  const CATCHUP_MS = 100;

  let currentRate = rate;
  let paused = false;
  let credit = 0;
  let last = null;

  return {
    get rate() {
      return currentRate;
    },
    setRate(r) {
      currentRate = Math.max(0, r);
    },
    setPaused(p) {
      paused = Boolean(p);
    },
    isPaused: () => paused,

    /** Apply the ticks earned since the previous pump. Returns the count. */
    pump(nowMs) {
      if (last === null) {
        last = nowMs;
        return 0;
      }
      if (paused) {
        last = nowMs; // freeze the timeline; resume without a burst
        return 0;
      }
      const dt = Math.min(Math.max(nowMs - last, 0), CATCHUP_MS);
      last = nowMs;
      credit += (currentRate * dt) / 1000;
      let n = Math.floor(credit);
      credit -= n;

      const { symbols } = market;
      const len = symbols.length;
      for (let k = 0; k < n; k += 1) {
        const sym = symbols[(rng() * len) | 0];
        const next = sym.price.peek() * (1 + gaussian(rng) * sym.vol);
        applyTick(sym, next > 0 ? next : 0.01);
      }
      return n;
    },
  };
}