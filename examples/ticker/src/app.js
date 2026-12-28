/**
 * ordito ticker — the browser app. The frame-budget story of this demo,
 * end to end:
 *
 *   rAF loop ──── one requestAnimationFrame per frame; inside it, a single
 *   batch()        wraps feed.pump() (up to ~1,000 signal writes) plus the
 *                  frame-version bump, so ordito drains ONCE: the DOM is
 *                  written at most once per animation frame, never per tick.
 *
 *   per symbol ── price/dir/tick are Signals; row text and sparkline effects
 *   bindings       track only their own symbol, so a frame where 17 symbols
 *                  traded repaints exactly those 17 rows' cells.
 *
 *   order computed ─ gated on the `frame` version signal: the 1,000-row sort
 *                  and the leaderboard recompute once per frame, and
 *                  virtualKeyed's reconcile is a no-op whenever the order
 *                  didn't actually change (surviving rows keep their nodes).
 *
 *   HUD ────────── updates/sec, rendered frames/sec, dropped frames and
 *                  per-frame work ms, refreshed 4×/sec through signals.
 */

import {
  signal,
  computed,
  effect,
  effectScope,
  batch,
  html,
  mount,
  virtualKeyed,
  keyed,
} from "@orditojs/core";

import { createMarket, createFeed, changePct, readHistory } from "./market.js";
import { createBoard, createRowSource } from "./board.js";

const ROW_H = 30; // px, matches the CSS row height
const ROW_COUNT = 1000;
// The 60 Hz frame budget. A frame whose work (pump + effect drain + DOM
// writes) exceeds this missed its deadline: that's what the HUD counts as
// a dropped frame — the app's own budget, not the display's schedule.
const FRAME_BUDGET_MS = 16.7;

// ---------------------------------------------------------------------------
// State: market + feed + board (all DOM-free, all testable)
// ---------------------------------------------------------------------------

const market = createMarket({ count: ROW_COUNT, seed: 42 });
const feed = createFeed(market, { rate: 1000, seed: 7 });
const frame = signal(0); // bumped once per animation frame
const board = createBoard(market, frame);
const paused = signal(false);

// ---------------------------------------------------------------------------
// HUD state
// ---------------------------------------------------------------------------

const hudUpd = signal("0");
const hudRen = signal("0");
const hudDrop = signal("0");
const hudMs = signal("0.0");

// ---------------------------------------------------------------------------
// Sparklines: one small canvas per visible row, redrawn only when ITS symbol
// trades (the effect tracks sym.tick, nothing else).
// ---------------------------------------------------------------------------

const UP = "#3fb27f";
const DOWN = "#e05c5c";

function drawSparkline(canvas, sym) {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return; // layout-less envs (jsdom without canvas)
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const hist = readHistory(sym);
  let min = Infinity;
  let max = -Infinity;
  for (let k = 0; k < hist.length; k += 1) {
    if (hist[k] < min) min = hist[k];
    if (hist[k] > max) max = hist[k];
  }
  if (max - min < 1e-9) {
    min -= 0.5;
    max += 0.5;
  }
  const first = hist[0];
  const last = hist[hist.length - 1];
  ctx.strokeStyle = last >= first ? UP : DOWN;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = 0; k < hist.length; k += 1) {
    const x = (k / (hist.length - 1)) * (w - 1) + 0.5;
    const y = h - 1.5 - ((hist[k] - min) / (max - min)) * (h - 3);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/**
 * A ref callback: when the canvas appears, start an effect that redraws it
 * on every trade of this symbol; the returned cleanup disposes it when the
 * row is evicted (scrolled out / reordered).
 */
function sparkRef(sym) {
  return (el) => {
    if (el === null) return; // disposal cleanup, already handled below
    const scope = effectScope();
    scope.run(() => {
      effect(() => {
        sym.tick(); // this row's version — nothing else wakes it
        drawSparkline(el, sym);
      });
    });
    return () => scope.dispose();
  };
}

// ---------------------------------------------------------------------------
// The virtualized table
// ---------------------------------------------------------------------------

function renderRow(item) {
  const { sym } = item;
  // Per-row derivations. Each computed tracks only THIS symbol's signals.
  const priceText = computed(() => sym.price().toFixed(2));
  const chgText = computed(() => {
    const c = changePct(sym, sym.price()) * 100;
    return `${c >= 0 ? "+" : ""}${c.toFixed(2)}%`;
  });
  const chgClass = computed(() =>
    changePct(sym, sym.price()) >= 0 ? "cell chg up" : "cell chg down",
  );

  return html`
    <div class="row" style=${`top: ${item.index * ROW_H}px`}>
      <span class="cell rank mono">${item.index + 1}</span>
      <span class="cell ticker">${sym.ticker}</span>
      <span class="cell name">${sym.name}</span>
      <span class="cell mono price">${priceText}</span>
      <span class=${chgClass}>${chgText}</span>
      <span class="cell spark">
        <canvas ref=${sparkRef(sym)} width="88" height="18"></canvas>
      </span>
    </div>
  `;
}

const scrollTop = signal(0);
const viewportHeight = signal(280); // corrected from clientHeight once mounted
const source = createRowSource(market, board);

const rows = virtualKeyed(
  source,
  {
    key: (r) => r.sym.id,
    viewport: { scrollTop, height: viewportHeight },
    overscan: 8,
  },
  renderRow,
);

const spacerHeight = computed(
  () => `height: ${market.count * ROW_H}px; position: relative`,
);

// Sortable header cells. The class + arrow are computeds on sortKey/sortDir:
// clicking a column is two signal writes and one flush — the whole header
// and the table re-window from it.
function headCell(key, label) {
  const cls = computed(() =>
    board.sortKey() === key
      ? `th sortable sorted${board.sortDir() === -1 ? " desc" : " asc"}`
      : "th sortable",
  );
  const arrow = computed(() =>
    board.sortKey() === key ? (board.sortDir() === -1 ? " ▾" : " ▴") : "",
  );
  return html`
    <button class=${cls} onclick=${() => board.toggleSort(key)}>
      ${label}<span class="arrow">${arrow}</span>
    </button>
  `;
}

const table = html`
  <section class="card table-wrap">
    <div class="thead">
      <span class="th">#</span>
      ${headCell("symbol", "Symbol")}
      <span class="th">Name</span>
      ${headCell("price", "Last")}
      ${headCell("change", "Chg %")}
      <span class="th">Trend</span>
    </div>
    <div class="table-scroll" data-scroll>
      <div class="rows" style=${spacerHeight}>${rows}</div>
    </div>
  </section>
`;

// ---------------------------------------------------------------------------
// Leaderboard: the 10 biggest gainers. keyed() diffs by symbol identity —
// leaders that stay on the board keep their exact nodes (live bindings and
// all); only entries/newcomers are rendered. Ranks come from a CSS counter,
// so reordering never re-renders a survivor's rank text.
// ---------------------------------------------------------------------------

function renderLeader(sym) {
  const priceText = computed(() => sym.price().toFixed(2));
  const chgText = computed(() => {
    const c = changePct(sym, sym.price()) * 100;
    return `+${c.toFixed(2)}%`;
  });
  return html`
    <li>
      <span class="lb-ticker">${sym.ticker}</span>
      <span class="lb-name">${sym.name}</span>
      <span class="mono lb-price">${priceText}</span>
      <span class="mono lb-chg">${chgText}</span>
    </li>
  `;
}

const leaderboard = html`
  <section class="card board-wrap">
    <h2>Top gainers</h2>
    <ol class="board">${keyed(board.top, { key: (sym) => sym.id }, renderLeader)}</ol>
  </section>
`;

// ---------------------------------------------------------------------------
// Controls + HUD + assembly
// ---------------------------------------------------------------------------

const runningLabel = computed(() => (paused() ? "Resume" : "Pause"));

const hud = html`
  <div class="hud" data-hud>
    <span>upd/s <b data-hud-upd>${hudUpd}</b></span>
    <span>ren/s <b data-hud-ren>${hudRen}</b></span>
    <span>dropped <b data-hud-drop>${hudDrop}</b></span>
    <span>frame <b data-hud-ms>${hudMs}</b> ms</span>
    <span class="hud-rate">
      <select data-rate onchange=${(ev) => feed.setRate(Number(ev.target.value))}>
        <option value="250">250/s</option>
        <option value="1000" selected>1,000/s</option>
        <option value="4000">4,000/s</option>
        <option value="10000">10,000/s</option>
      </select>
      <button data-pause onclick=${() => {
        const next = !paused();
        paused.set(next);
        feed.setPaused(next);
      }}>${runningLabel}</button>
    </span>
  </div>
`;

const view = html`
  <div class="layout">
    <header>
      <h1>ordito <span>ticker</span></h1>
      <p class="tagline">
        simulated feed · ~1,000 ticks/sec · one DOM flush per animation frame
      </p>
    </header>
    ${hud}
    <div class="cols">
      ${table}
      ${leaderboard}
    </div>
    <footer>
      synthetic market — mulberry32 PRNG, no network · ordito batch() +
      virtualKeyed · zero runtime dependencies
    </footer>
  </div>
`;

// ---------------------------------------------------------------------------
// Mount + wiring
// ---------------------------------------------------------------------------

const rootEl =
  (typeof document !== "undefined" && document.getElementById("app")) ||
  document.body;
mount(view, rootEl);

// Scroll + size are ordinary reactive inputs: the virtual window follows
// them. (Query the ROOT, not the fragment — mount() moved the nodes out of
// it into the live tree.)
effect(() => {
  const scroller = rootEl.querySelector("[data-scroll]");
  if (scroller === null) return;
  scroller.addEventListener("scroll", () => scrollTop.set(scroller.scrollTop));
  viewportHeight.set(scroller.clientHeight || 280);
});

// ---------------------------------------------------------------------------
// The frame loop: pump ticks and bump the version inside ONE batch.
// ---------------------------------------------------------------------------

let rafId = 0;
let startedAt = 0;
let accUpd = 0;
let accRen = 0;
let accDrop = 0;
let accWork = 0;
let accFrames = 0;
let droppedTotal = 0;
let lastHud = 0;

function loop(now) {
  rafId = requestAnimationFrame(loop);
  const t0 = performance.now();

  let updates = 0;
  batch(() => {
    updates = feed.pump(now);
    if (!feed.isPaused()) {
      frame.update((v) => v + 1); // the once-per-frame version bump
      accRen += 1;
    }
    accUpd += updates;
  });

  // Includes the synchronous effect drain: everything the frame did.
  // Startup warm-up excluded: the first second can include JIT/parse
  // hitches that are not the frame budget's fault.
  const work = performance.now() - t0;
  accWork += work;
  accFrames += 1;
  if (work > FRAME_BUDGET_MS && now - startedAt > 1000) {
    accDrop += 1;
    droppedTotal += 1;
  }

  if (now - lastHud >= 250) {
    const secs = Math.max((now - lastHud) / 1000, 1e-6);
    lastHud = now;
    batch(() => {
      hudUpd.set(String(Math.round(accUpd / secs)));
      hudRen.set(String(Math.round(accRen / secs)));
      hudDrop.set(`${accDrop} (${droppedTotal} total)`);
      hudMs.set((accWork / accFrames).toFixed(1));
    });
    accUpd = 0;
    accRen = 0;
    accDrop = 0;
    accWork = 0;
    accFrames = 0;
  }
}

rafId = requestAnimationFrame((t) => {
  lastHud = t;
  startedAt = t;
  loop(t);
});

/** Test/inspection hook (tests drive the demo through this). */
const app = {
  market,
  feed,
  board,
  frame,
  viewport: { scrollTop, height: viewportHeight },
  hud: { upd: hudUpd, ren: hudRen, drop: hudDrop, ms: hudMs },
  stop() {
    cancelAnimationFrame(rafId);
  },
};

if (typeof window !== "undefined") window.__ticker = app;

export { app };