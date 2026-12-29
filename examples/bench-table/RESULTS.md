# Results — measured 2026-12-29 on this repo's own machine

**Read the methodology in [README.md](README.md) first.** These are
self-measured ordito numbers on a shared 2-core box — **not**
js-framework-benchmark submissions, and not comparable to published jfb
numbers (their harness measures click→first-paint via CDP tracing; ours
measures action + scheduler flush + forced layout and excludes paint).

- Machine: AMD Ryzen Embedded V1500B (2 cores), 7.8 GiB, Ubuntu 22.04.5
  (container), Node v26.15.1, HeadlessChrome/159.0.0.0 (Chrome for Testing).
  Other tenants were active on the machine during the run; prefer **min**.
- Protocol: per-iteration unmeasured setup, official per-scenario warmup
  counts, fresh page per batch. Forced GC between samples for scenarios
  01–10, 12, 13 (`--js-flags=--expose-gc`).
- Raw record: [`results/2026-12-29-ryzen-v1500b.json`](results/2026-12-29-ryzen-v1500b.json).

| # | scenario | rows (before → after) | median (ms) | min (ms) |
|---|----------|----------------------|------------:|---------:|
| 01 | create rows (1,000) | 0 → 1,000 | 257.3 | 231.4 |
| 02 | replace all rows (1,000) | 1,000 → 1,000 | 271.6 | 239.8 |
| 03 | partial update, every 10th (1,000) | 1,000 → 1,000 | 18.0 | 16.6 |
| 04 | select row (of 1,000) | 1,000 → 1,000 | 57.7 | 52.0 |
| 05 | swap rows (2 of 1,000) | 1,000 → 1,000 | 176.0 | 168.1 |
| 06 | remove row (1 of 1,000) | 1,000 → 999 | 186.7 | 170.8 |
| 07 | create rows (10,000) | 0 → 10,000 | 2,603.4 | 2,524.7 |
| 08 | append 1,000 to 1,000 | 1,000 → 2,000 | 420.9 | 407.5 |
| 09 | clear rows (1,000) | 1,000 → 0 | 28.0 | 24.8 |
| 10 | update ALL rows (1,000) *(ext.)* | 1,000 → 1,000 | 52.3 | 46.9 |
| 11 | create rows (100,000) *(ext.)* | 0 → 100,000 | 64,782.8 | 64,782.8 † |
| 12 | toggle tags (1,000) *(ext.)* | 1,000 → 1,000 | 57.1 | 53.3 |
| 13 | remove every 2nd row (1,000 → 500) *(ext.)* | 1,000 → 500 | 106.1 | 101.2 |

† Scenario 11 caveat: the CDP driver's renderer died mid-scenario twice on
this box, so it was measured through an agent-browser-driven headless Chrome
tab instead — same page, same binary, but **no forced GC and a single
sample**. Treat 64.8 s as an order-of-magnitude figure, not a min-of-samples.

## What these numbers actually show (and don't)

- **Fine-grained updates are cheap; bulk DOM construction is not.** Partial
  update touches 100 of 1,000 rows for 16–18 ms; creating 1,000 fresh rows
  costs ~230–260 ms because it builds 7,000 cells and 3,000+ live bindings.
  Selecting a row (52–58 ms here) is dominated by the forced layout read in
  the measurement window on a 2-core box, not by ordito's two-binding update
  — the in-page HUD (which uses the same window) shows the same skew; the
  row work itself is two class writes.
- **Keyed identity is preserved, and that is what keeps these numbers low on
  the update paths**: swap moves 2 of 1,000 rows without rebuilding; append
  and remove touch only the delta. `test/app.test.mjs` asserts Node-identity
  for survivors after every structural operation.
- **Honesty over marketing**: the 100k figure is one long synchronous task
  (one long paint-less commit; the page is unresponsive while it runs). The
  demo has no virtualization — `virtualKeyed` exists in core if you need
  windowing, deliberately not used here so the numbers describe the plain
  keyed path.

## Browser smoke evidence (same machine, interactive agent-browser session)

App page (`/`), fresh load, single samples from the in-page HUD:

- create 1,000: `run — 337.8 ms — rows 0 → 1000`
- partial update: `update — 26.4 ms — rows 1000 → 1000`
- swap: `swaprows — 262.5 ms — rows 1000 → 1000`
- toggle tags: `toggleTags — 60.1 ms — rows 1000 → 1000`
- remove every 2nd: `removeevery — 183.2 ms — rows 1000 → 500`
- create 100,000: `createmany — 53,668.5 ms — rows 500 → 100000`

Zero console errors across the session.