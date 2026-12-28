# ordito — live market ticker & leaderboard

A high-frequency demo of [ordito](../../README.md)'s fine-grained
reactivity under fire: a **simulated local feed** (≈1,000 price ticks per
second, **no network**) streaming into a **virtualized, sortable
1,000-row table** with per-row canvas sparklines, a top-gainers
leaderboard, and an on-page **frame-budget HUD**. Zero third-party
dependencies — just the workspace's `@orditojs/core`, plain ES modules and
an import map.

## What it demonstrates

- **Batched / coalesced flushes — the DOM is written at most once per
  animation frame, never once per tick.** The rAF loop wraps `feed.pump()`
  (up to ~1,000 signal writes per frame) and a once-per-frame version bump
  in a single `batch()`, so ordito drains exactly once per frame. The
  headline test (`test/board.test.mjs`) proves it: 500 ticks inside one
  batch → **one** flush, not 500.
- **Fine-grained, per-symbol wakeups.** Each symbol owns its `price`,
  `dir` and `tick` signals; a row's text and its sparkline effect track
  only their own symbol. A frame where 17 symbols traded repaints exactly
  those rows' cells — the sort order and every other row stay untouched
  (`test/board.test.mjs` asserts both halves of this).
- **A frame-gated reorder.** The 1,000-row sort and the leaderboard are
  computeds keyed on a `frame` version signal: one reorder pass per frame
  no matter how many ticks landed, and `virtualKeyed`'s keyed reconcile is
  a no-op (surviving rows keep their exact DOM nodes) whenever the order
  didn't actually change.
- **Virtualization at scale.** Only the visible window (±overscan) of the
  1,000 rows exists in the DOM at any moment; rows are keyed by symbol, so
  scrolling never recreates what stays on screen.
- **Sortable columns that reorder without losing scroll position.**
  Clicking a header is two signal writes; the table re-windows in place and
  the scroll offset is untouched — sorting never resets where you are.
- **Per-row canvas sparklines.** Each visible row owns a small canvas whose
  redraw effect tracks that symbol's tick version and reads its ring buffer
  of the last 48 prices — a trade wakes one canvas, never the grid.
- **A live frame-budget HUD.** updates/sec, rendered frames/sec, dropped
  frames (animation frames whose work — pump, effect drain and DOM writes —
  blew the 16.7 ms budget at 60 Hz, startup warm-up excluded) and per-frame
  work milliseconds, refreshed 4×/sec through plain signals.
- **Keyed leaderboard.** The top-10 gainers use `keyed()`: leaders that
  stay on the board keep their exact nodes (live bindings and all); ranks
  come from a CSS counter, so a reorder never re-renders a survivor.

## Run it

```sh
pnpm install            # repo root (adds this example's test-only devDeps)
pnpm run build          # builds @orditojs/core — the import map serves its dist/
node examples/ticker/server.mjs   # → http://localhost:4174  (PORT=… to override)
```

No data generation step: the market is simulated in-browser from fixed
seeds. The page runs away with itself by default; use the HUD controls to
change the tick rate (250–10,000/s) or pause the feed.

## Tests

```sh
node --test examples/ticker/test/*.test.mjs   # from the repo root
# or: cd examples/ticker && pnpm test
```

- `test/market.test.mjs` — the simulated exchange: PRNG determinism, rate
  control (credit-based pacing lands on the configured rate; a stalled tab
  catches up bounded, never floods), pause/resume, bounded random walk.
- `test/board.test.mjs` — sorting (per column, both directions, tie-breaks),
  the leaderboard, the lazy row source, and the coalescing guarantees
  (one batch → one flush; a tick wakes only its own symbol's readers).
- `test/app-smoke.test.mjs` — boots the real `src/app.js` in jsdom
  (pretend-to-visual + a recording canvas stub) and asserts the live
  behavior: windowed rows, sparklines drawn, HUD counting, sort reorders
  with scroll preserved, pause freezes the feed.

jsdom is a test-only devDependency; the demo itself ships zero runtime
dependencies (browser code resolves `@orditojs/core` through the import
map, served from `packages/core/dist`).

## Attribution

Everything on screen is generated locally: a mulberry32 PRNG (public-domain
formulation) drives a seeded Box–Muller Gaussian random walk over synthetic
symbols (tickers, names and prices are fiction). No market data, no
third-party assets, no webfonts — system font stacks only. `server.mjs`
follows the same prefix-allowlist pattern as the dashboard demo
(`demo/dashboard` branch), with a traversal guard documented inline.