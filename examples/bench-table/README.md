# ordito bench-table — js-framework-benchmark, faithfully

A **js-framework-benchmark keyed-table implementation for ordito**, plus a
benchmark runner and results page. This is the most legible "ordito is fast"
artifact in the repo: a keyed table at **1,000 / 10,000 / 100,000 rows** where
every operation — create, replace, partial update, select, swap, remove,
append, clear — is done with fine-grained signals and surgical keyed DOM ops.
No vDOM, no per-render diffing, no list re-render.

## What it demonstrates

The app (`src/app.js`, ~150 lines of ordito) implements the official
js-framework-benchmark **keyed** app contract, and every workload lands on
the cheapest reactive path:

| workload | what actually runs |
|---|---|
| **create / replace / append** | `keyed()` reconciliation: new rows are created, evicted rows' templates are disposed, surviving rows' `<tr>` nodes are **moved, never recreated** (the DOM nodes keep identity across every structural change — `test/app.test.mjs` pins this with Node-identity assertions) |
| **partial update** (official: every 10th row gets `" !!!"`) | 100 `label` signal writes → exactly 100 text bindings re-run. No list work at all |
| **update all** (extension) | 1,000 signal writes → 1,000 text bindings |
| **toggle tags / partial tag update** (extensions) | every row's `tag` is its own signal: `toggleTags` flips all 1,000 tag cells, `updateTags(10)` flips only every 10th — labels and structure are never touched |
| **select row** | 1 signal write → exactly 2 effects (old row's `danger` class off, new row's on). The other 99,998 rows are never touched |
| **swap rows** (official: swap indices 1 ↔ 998) | one reconcile pass; 998 rows keep their nodes |
| **remove / removeevery(n) / clear** | evicted rows' templates disposed in one reconcile pass (`removeevery` drops every n-th row) |
| **100,000 rows** | the same code paths, at scale — no virtualization, no tricks |

The app also carries an opt-in **timing HUD** (bottom-right corner of the demo
page): every operation it runs reports its own wall time and the tbody row
count **before → after** — e.g. `update — 26.4 ms — rows 1000 → 1000`,
`removeevery — 183 ms — rows 1000 → 500`. It is a measurement aid, not a
gauge of absolute speed: see [Timing HUD](#timing-hud-and-methodology).

The per-row reactivity model: each row is
`{ id, label: signal(string), tag: signal("bold"|"italic") }`;
the list itself is one `rows` signal; `keyed(rows, { key: id })` reconciles
by key. Selection is one global signal read by a per-row `computed`; tags
and labels are per-row signals read only by their own cells.

## Run it

```sh
# from the repo root
pnpm install
pnpm run build          # the browser resolves @orditojs/core to packages/core/dist
cd examples/bench-table
node server.mjs         # → http://localhost:4173  (PORT=… to override)
```

- `http://localhost:4173/` — the app: the official buttons (`run`, `update`,
  `clear`, `runlots`, `add`, `swaprows`) plus extensions: `createmany`
  (100k), `toggletags`, `removeevery` (remove every 2nd) — and the timing
  HUD in the bottom-right corner. The 100k-row build is one long
  synchronous task: on a small machine the tab can look wedged for tens of
  seconds while it runs (it isn't).
- `http://localhost:4173/bench/` — the **benchmark runner & results page**:
  drives the same app through the official scenarios, shows median/min per
  scenario, persists the last run to `localStorage`, and exports JSON.

No bundler, no npm dependencies for the demo itself — the page resolves
`@orditojs/core` through an import map to the workspace build (`server.mjs`
allowlists `/_core/` onto `packages/core/dist/`, nothing else is served).

```
# quick headless run (any Chrome; --js-flags=--expose-gc enables forced GC between samples)
chrome --headless=new "http://localhost:4173/bench/?autorun"
```

URL params: `?autorun` (start on load), `?warmups=N&runs=N` (override counts),
`?only=01_run1k,05_swap1k` (subset). `window.benchRunner.runAll({ only,
warmupOverride, runsOverride })` is the programmatic entry point (it resolves
to the full run record); `window.__benchResults` /
`localStorage["bench-table:lastRun"]` hold the last run (persisted per
scenario, so even a wedged 100k tab keeps completed rows).

### Reproducible headless runs (`bench/cdp-bench.mjs`)

The 100k-row scenario is one long synchronous task — tens of seconds even on
a quiet machine, minutes on a loaded one — and generic automation harnesses
tend to kill "unresponsive" tabs mid-task. `bench/cdp-bench.mjs` is a small
zero-dependency CDP driver for exactly that case: it launches headless Chrome
itself (Chrome for Testing, `--js-flags=--expose-gc` so forced GC between
samples is active), opens `/bench/` in a fresh tab, and awaits the run over
`Runtime.evaluate(awaitPromise)` with a 30-minute budget:

```sh
# one scenario, a fresh page (strictest protocol: no cross-scenario
# heap/JIT contamination), official per-scenario warmup counts:
node bench/cdp-bench.mjs http://localhost:4173 05_swap1k

# a subset with explicit counts:
node bench/cdp-bench.mjs http://localhost:4173 01_run1k,04_select1k 3 7

# or any expression against the live page:
BENCH_EXPR='(async () => JSON.stringify(await benchRunner.runAll({ only: ["03_update10th1k"] })))()' \
  node bench/cdp-bench.mjs http://localhost:4173
```

It prints the runner's JSON record (meta + per-scenario samples/median/min)
to stdout — the format committed under [`results/`](./results/). The driver
probes the page, then kicks the run off without awaiting and polls
`window.__benchResult`, so long synchronous scenarios (and polls issued
while the renderer is blocked) don't wedge the harness — though a low-memory
box can still lose the renderer mid-100k; see the provenance notes in
[`RESULTS.md`](./RESULTS.md) for the fallback used for the recorded run.

## Tests

```sh
pnpm --filter bench-table-example test
```

jsdom correctness tests pin the *contract*, not timings: unique stable keys,
DOM-node identity preservation across append/swap/remove (surgical moves,
not recreation), every-10th update touching only those rows, single-row
selection, full clear, and the swap no-op guard.

## Benchmark runner — methodology (read before quoting numbers)

The runner (`bench/runner.js`) is honest about being an approximation:

- **Scenarios** follow the official js-framework-benchmark CPU benchmarks
  `01`–`09` (create 1k, replace 1k, partial update every-10th of 1k, select,
  swap 1↔998, remove one, create 10k, append 1k to 1k, clear 1k), plus
  clearly-marked extensions: `10` update-**all** rows (the official suite also
  has an update-every-row mode), `11` create **100,000** rows, `12` toggle
  all tags, `13` remove every 2nd row.
- **Measurement window**: `performance.now()` around the action, extended
  across ordito's scheduler flush (ordito applies DOM updates in a microtask
  flush) and a forced layout read (`document.body.offsetHeight`) so DOM
  mutation + style recalc + layout are inside the window. A pre-flush layout
  read before the window keeps the unmeasured setup's layout debt out of it.
- **Paint is NOT measured.** The official harness measures
  click→first-paint-commit via CDP tracing; ours is a same-page approximation.
  **These numbers are not comparable to published js-framework-benchmark
  results** and no cross-framework claims are made from this page.
- **Protocol**: each iteration runs an unmeasured setup (fresh 1k-row table
  etc.) before the measured action — deterministic state per iteration,
  stricter than the official per-scenario init. Official per-scenario warmup
  counts (5; 3 for partial update). Median and min of samples are reported;
  prefer **min** on loaded machines. Each scenario result also records the
  tbody row count **before → after** the action, so every timing comes with
  the DOM delta that produced it.

## Timing HUD and methodology

The demo page's HUD (opt-in via `createTableApp(root, { hud: true })`)
wraps every operation and reports `op — ms — rows before → after`. The ms
window is the same as the runner's: `performance.now()` around the action,
extended across ordito's scheduler flush and one forced layout read
(`document.body.offsetHeight`), so DOM mutation + style recalc + layout are
inside the window. **Paint is not in the window**, and the HUD's own record
lands in a later microtask so it can't be charged to the operation. The
HUD exists so you can watch the cost/benefit of each operation yourself —
not to produce headline numbers; for those, use the runner (and read the
comparability caveat above and below).
- **Forced GC** between samples happens only if the page was launched with
  `--js-flags=--expose-gc`; the page states whether GC was available for the
  recorded run. Without it, warm garbage inflates samples (use min).
- **Select semantics**: the official vanilla app toggles selection on
  re-click; here selecting is idempotent (always selects row 1), so every
  measured click does the same two-effect job.
- Numbers describe **this machine, this browser, this page load**.

## Results

See [`results/`](./results/) for the recorded runs (JSON + machine context)
and [`RESULTS.md`](./RESULTS.md) for the rendered tables. Every number there
was measured by the runner in this repo on the machine described alongside
it, with the caveats above in force — they are self-measured ordito numbers,
**not** js-framework-benchmark submissions. Recorded run of 2026-12-29 on a
shared 2-core AMD Ryzen Embedded V1500B box: partial update of 1,000 rows
(every 10th) **~17 ms min**, toggle-tags **~53 ms**, remove-every-2nd
**~101 ms**, create 1,000 rows **~231 ms**, create 10,000 **~2.5 s**, and a
100,000-row table in **~65 s** as one long synchronous task (single sample,
no forced GC — treated as order-of-magnitude only). The point of the numbers
is the shape, not the rank: fine-grained updates are cheap, bulk DOM
construction is not, and keyed identity keeps survivors' nodes alive
through every structural change.

## Attribution

- **js-framework-benchmark** — [krausest/js-framework-benchmark](https://github.com/krausest/js-framework-benchmark),
  MIT License, Copyright (c) 2017-2026 Stefan Krause and contributors. This
  example implements its keyed-app *contract* (button ids, table shape,
  random-data word lists and generator, `" !!!"` update suffix, swap 1↔998,
  danger highlight). No code is copied from the project. Scenario ids and
  semantics referenced from `webdriver-ts/src/benchmarksCommon.ts`.
- The stylesheet (`src/style.css`) is written for this example (a small
  bootstrap-flavored approximation of the official look) — no Bootstrap, no
  glyph fonts.
