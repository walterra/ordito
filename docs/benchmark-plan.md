# ordito benchmark plan

How we measure ordito's performance: what to benchmark, how, and how to gate
regressions in CI without chasing noise. Everything below is grounded in
sources (see [Citations](#7-citations)); ordito-specific claims reference
files in this repo.

---

## 1. Research: the established benchmark landscape

### 1.1 js-framework-benchmark (Krausest)

The reference suite for UI-framework comparisons: ~186 implementations of the
same app, all rendering the same table of randomized entries
([README](https://github.com/krausest/js-framework-benchmark)).

**Scenario list** (verbatim from the [README](https://github.com/krausest/js-framework-benchmark)):

| Scenario | What it measures | Warmup? |
|---|---|---|
| create rows | Duration to create 1,000 rows after page load | none |
| replace all rows | Duration to replace all 1,000 rows | 5 warmup runs |
| partial update | Update text of every 10th row in a 10,000-row table | 5 warmup runs |
| select row | Highlight a row in response to a click | 5 warmup runs |
| swap rows | Swap 2 rows in a 1,000-row table | 5 warmup runs |
| remove row | Remove a row from a 1,000-row table | 5 warmup runs |
| create many rows | Create 10,000 rows | none |
| append rows to large table | Add 1,000 rows to a 10,000-row table | none |
| clear rows | Clear a 10,000-row table | none |
| memory suite | ready / run / update / replace / repeated-clear heap usage | — |
| Lighthouse metrics | startup time, TTI, script bootup, main-thread work, byte weight | — |

**Measurement methodology.** Duration is *wall clock including rendering*, not
just JS time: from the start of the click event to the browser's `commit`
event that follows the last animation frame / timer / layout
([wiki: How the duration is measured](https://github.com/krausest/js-framework-benchmark/wiki/How-the-duration-is-measured)).
Chrome automation traces (puppeteer/CDP) are parsed to find the end of the
green paint bar. Since Chrome 118 the overall score is a weighted geometric
mean of the per-scenario ratios
([wiki](https://github.com/krausest/js-framework-benchmark/wiki/Computation-of-the-weighted-geometric-mean)).

**How frameworks are kept honest.** Every framework is one implementation of
the *same* app in `frameworks/keyed/*` (and historically `frameworks/standard/*`):
same table, same random data, same CSS, same operations. Keyed mode is
required — non-keyed was "always a strange optimization, but never a correct
way", and only keyed implementations are allowed as of the Chrome 156 run
([README](https://github.com/krausest/js-framework-benchmark)). Official runs
happen on a dedicated machine; the maintainer explicitly reports noise floors
of ±0.1–0.2 on the total score and quits browsers and cloud sync tools before
official runs
([Discussion #1687](https://github.com/krausest/js-framework-benchmark/discussions/1687)).
GC is forced between iterations (`window.gc()`) to reduce noise
([Issue #1050](https://github.com/krausest/js-framework-benchmark/issues/1050)),
and warm-up count itself is treated as a source of bias — one issue documents
select-row swinging from ~6 ms to ~60 ms depending on warmup count
([Issue #1565](https://github.com/krausest/js-framework-benchmark/issues/1565)).
A full run now takes many hours (14 h for keyed Chrome runs), which the
maintainer treats as too slow to fit in a night
([Issue #1930](https://github.com/krausest/js-framework-benchmark/issues/1930)).

**Known criticisms** — mostly from Nolan Lawson's
["The greatness and limitations of the js-framework-benchmark"](https://nolanlawson.com/2024/10/13/the-greatness-and-limitations-of-the-js-framework-benchmark/):

- It is purely client-side rendering; **no SSR or hydration** — so frameworks
  whose value proposition is SSR/hydration (Qwik, Astro) are unrepresented.
- **10k rows is an atypical workload.** Real apps that render 8k–80k DOM
  elements should paginate or virtualize; the scenario exaggerates
  optimizations like event delegation.
- **Only re-renders are measured.** Bootstrap cost of the framework itself is
  excluded; combined with the 5 warmup iterations, the suite measures peak
  (post-JIT) performance and skips pre-JIT and first-render costs — so it
  cannot predict LCP/TBT for a first page load.
- Net: it benchmarks a *spreadsheet / data-dashboard* style app, not a typical
  web app. Lawson still calls it a positive force — it just answers a narrow
  question.

Independent postmortems echo the same themes (benchmarks select for the case
that maximizes the gap, not the case apps actually run:
[PkgPulse](https://www.pkgpulse.com/guides/problem-with-javascript-framework-benchmarks),
[Neo.mjs](https://neomjs.com/news/blog/benchmarking-frontends-2025)).

### 1.2 Other relevant suites and practices

- **vitejs/vite-benchmark** — Vite's dedicated benchmark repo, deliberately
  *separate* from the main repo: PR benchmarks and cross-ref comparisons are
  manual `workflow_dispatch` runs, not required checks
  ([repo](https://github.com/vitejs/vite-benchmark)); a nightly cron over
  main was still a TODO.
- **rolldown/benchmarks** — results auto-updated via GitHub Actions on
  Ubuntu/macOS/Windows runners whenever a tool is updated; slow tools (rollup)
  are skipped in CI and kept runnable locally. The README warns numbers
  published from CI are not authoritative
  ([repo](https://github.com/rolldown/benchmarks)).
- **rstackjs/build-tools-performance** — bundler comparison run on GitHub
  Actions with an explicit disclaimer: "Benchmarks run on GitHub Actions with
  variable hardware, which may cause inconsistent results"
  ([repo](https://github.com/rstackjs/build-tools-performance)).
- **nodejs/node** — Node's own perf suite is the strongest precedent for
  *not* gating on shared CI: `benchmark.yml` is `workflow_dispatch`-only
  (a human triggers it against a PR), runs each benchmark 30 times, posts the
  aggregated result as a PR comment, and prints a banner on every result:
  *"Do not take GHA benchmark results as face value, always confirm them using
  a dedicated machine, e.g. Jenkins CI"*
  ([workflow](https://github.com/nodejs/node/blob/main/.github/workflows/benchmark.yml)).
  Its local `compare.js` gained statistical gating: `--max-regression N` fails
  only when the adjusted one-sided p-value against the N% threshold is below
  0.05 **and** the full 95% confidence interval is worse than −N% — two
  conditions that together suppress false positives
  ([benchmark/README](https://github.com/nodejs/node/blob/main/benchmark/README.md)).
- **OSRM** moved their benchmark job to a self-hosted runner: run-to-run
  variance without code changes dropped from 10–20% jumps to <1% for most
  benchmarks
  ([PR #6975](https://github.com/Project-OSRM/osrm-backend/pull/6975)).

### 1.3 Microbenchmark practice in the JS ecosystem

- **tinybench** (used by vitest) is the current default. Conventions
  ([tinybench FAQ](https://github.com/tinylibs/tinybench/blob/main/FAQ.md),
  [repo](https://github.com/tinylibs/tinybench)):
  - Automatic warmup is on by default in sequential modes: ≥250 ms
    accumulated iteration cost and ≥16 calls, samples excluded from reported
    statistics.
  - It reports percentiles (`p50`–`p999`), `min`/`max`, and dispersion
    (`sd`, `mad`), and separates *describing samples* from *inferring about
    the mean* (`sem`, `moe`, `rme` — 95% CI via Student's t). The FAQ is
    explicit: upper percentiles are unstable on small samples, `moe` assumes
    i.i.d. samples and is optimistic under skew/GC spikes, and the interval
    covers only the sampled process — **run-to-run and process-to-process
    variation is not included**, so compare repeated runs, never trust one
    interval.
- **benchmark.js** (the older jsPerf engine): analysis phase calibrates
  iteration counts, then collects samples for ≥5 s or ≥5 runs until ≤1%
  relative uncertainty; comparisons consider more than raw ops/sec
  ([benchmarkjs.com/docs](https://benchmarkjs.com/docs/),
  [author's answers](https://stackoverflow.com/questions/28524653/what-do-the-results-from-benchmark-js-mean)).
- **vitest bench** — the built-in benchmark provider *is* tinybench; benchmark
  files match `**/*.bench.ts` by default and run in an isolated project;
  assertions support a `delta` option (minimum relative difference) precisely
  "to avoid flaky tests caused by benchmark noise"
  ([vitest benchmarking guide](https://vitest.dev/guide/benchmarking)).
  Vitest docs also warn benchmarks "are slow and noisy and shouldn't run on
  every save" ([same guide](https://vitest.dev/guide/benchmarking)).
- Order effects are real: tinybench's own maintainers note that running
  benchmarks in different orders helps, and that longer-than-default warmups
  are usually what you want
  ([tinybench#65](https://github.com/tinylibs/tinybench/issues/65)).
- The methodology critique is older than JS: Gernot Heiser's
  ["List of Systems Benchmarking Crimes"](https://gernot-heiser.org/benchmarking-crimes.html)
  catalogs things like benchmark-only-tuned code paths, cherry-picked configs,
  and missing variance; Will Crichton's
  ["The Inanity of Programming Language Benchmarks"](https://willcrichton.net/notes/pl-benchmarks-inanity/)
  argues benchmarks are mostly useful along the time axis (did *this* change
  make *our* thing slower today) rather than the ranking axis. Both points
  shape ordito's plan: we benchmark *our own history*, not other frameworks.

---

## 2. Best practice: should benchmarks run in CI to catch regressions?

**Yes for trend detection, no for hard gating on shared runners.**

What CI-hosted microbenchmarks *can* do: catch large regressions (2×+, i.e.
algorithmic mistakes) with reasonable reliability; build a long history of
numbers on a fixed toolchain; surface regressions within 24 h.

What they *cannot* do: resolve small regressions. Measured on GitHub-hosted
runners across turbopack/ruff/uv/reflex suites, the coefficient of variation
is ~2.66%, which yields roughly a **45% false-positive rate for a 2%
performance gate — about 1 in 2 runs**
([CodSpeed: Benchmarks in CI without noise](https://codspeed.io/blog/benchmarks-in-ci-without-noise)).
Node reached the same conclusion and made its CI benchmark advisory-only with
a "confirm on a dedicated machine" warning
([node benchmark.yml](https://github.com/nodejs/node/blob/main/.github/workflows/benchmark.yml)).
Self-hosted or dedicated runners cut run-to-run noise from 10–20% jumps to
<1% ([OSRM #6975](https://github.com/Project-OSRM/osrm-backend/pull/6975));
js-framework-benchmark's official runs happen on a dedicated server precisely
because ±0.1 is its noise floor
([#1687](https://github.com/krausest/js-framework-benchmark/discussions/1687)).

Accepted patterns:

1. **Stored baseline + threshold alert.**
   [`benchmark-action/github-action-benchmark`](https://github.com/benchmark-action/github-action-benchmark)
   is the canonical tool: it stores results in a JSON history (committed to a
   gh-pages branch or an `external-data-json-path` file cached between runs),
   compares against the previous result, and supports three knobs that map
   cleanly onto a gate policy — `alert-threshold` (e.g. `"150%"` = 50% worse
   than before), `fail-threshold` (≥ alert threshold; only *this* fails the
   job), and `comment-on-alert` (PR comment instead of failure), plus
   `auto-push` for the visualized chart
   ([action README](https://github.com/benchmark-action/github-action-benchmark)).
2. **Statistical gating instead of raw %.** Node's `--max-regression`
   requires both a p-value and a confidence-interval condition before failing
   ([benchmark/README](https://github.com/nodejs/node/blob/main/benchmark/README.md));
   rolldown-ci-bench installs an **A/A control** (baseline vs baseline) so a
   "regression" that also appears between two identical builds is discarded
   ([shulaoda/rolldown-ci-bench](https://github.com/shulaoda/rolldown-ci-bench)).
3. **Re-run on fail.** A failed benchmark should re-run once before blocking;
   combined with min-of-N sampling this is how vitest's `delta` assertion and
   Node's 30-run aggregation both dodge flakiness
   ([vitest guide](https://vitest.dev/guide/benchmarking),
   [node workflow](https://github.com/nodejs/node/blob/main/.github/workflows/benchmark.yml)).
4. **Scheduling.** Per-PR jobs run only a fast subset with generous thresholds
   (or just comment); the full suite with history append runs nightly on
   `main`. Vite made PR benchmarks fully manual dispatch
   ([vite-benchmark](https://github.com/vitejs/vite-benchmark)); Node keeps
   everything behind manual dispatch plus a dedicated confirmation machine.

**Recommendation for ordito** (GitHub-hosted `ubuntu-latest`, Node 24):

- **Per-PR: soft check.** Run the fast Tier-1 subset (target <60 s), compare
  p95 against the committed baseline in `benchmarks/baseline.json`, and
  *comment* (don't fail) past a generous 15% p95 regression; fail the job
  only past 50% (an algorithmic regression is unambiguous even on noisy
  hardware). One automatic re-run on failure before failing.
- **Nightly: history append.** Full Tier-1 + Tier-2 suite on `main`, results
  appended to `benchmarks/history.json` (committed via `github-action-benchmark`
  with `external-data-json-path` + `actions/cache`, or a bot commit), chart on
  GitHub Pages. Nightly numbers are trend data, not a gate.
- **Never compare to other machines.** Our numbers mean nothing outside our
  own history (see [§6 Honesty](#6-honesty-what-we-dont-claim)).
- **Later, if variance bites:** a self-hosted or larger runner
  (`ubuntu-4-core`-class, pinned size, `concurrency` disabled so benchmark
  jobs never overlap) buys the precision to tighten thresholds.

---

## 3. What we benchmark: three tiers

### Tier 1 — micro benchmarks (Node, no browser)

Pure kernel/compile/data operations, tinybench-based, run under `node`
directly (no DOM needed except where noted). Uses ordito's existing tracing
counters (`startTracing()` → `effectRuns()`, `domWrites()` in
`packages/core/src/devtools/trace.ts`) and the testing assertions
(`assertSelectiveWake`, `assertDomWriteBudget` in
`packages/core/src/testing/assertions.ts`) as *correctness* guards wrapped
around timing loops, so a fast-but-wrong optimization fails loudly.

| Benchmark | What it measures | Notes |
|---|---|---|
| `signal-read` | Steady-state read cost | warm cache, no dependents |
| `signal-write-fanout` | Write cost vs dependent count (1, 10, 100 computed/effect chains) | fan-out is the kernel's core promise |
| `computed-chain` | Invalidation propagation depth (chain of 10 / 100 computeds) | pull-based: only observed chains re-run |
| `batch-n-writes` | 1 write vs `batch()` of 100 writes, 100 dependents | amortization check |
| `effect-wake-budget` | Cost of an effect wake + the tracing counters assert exactly-once semantics | guard: `assertSelectiveWake` |
| `keyed-diff-10k` | Keyed reconcile of a 10k list: no-op / 10% churn / full reorder | `keyed()` from `packages/core/src/dom/keyed.ts` |
| `template-compile-cold` | `compile()`/`parse()` cost per template, cache disabled | cold path |
| `template-compile-cached` | Same with parse cache warm | report the cache win as a ratio; stats via `parseCacheStats()` (`packages/core/src/devtools/parse-cache.ts`) |
| `table-decode` | `decodeTable()` throughput (MB/s) on the 200k-row dataset | via `rawTable()` seam (`packages/core/src/data/table.ts`) |
| `query-plan` | `query()` filter pass over 200k rows | the crossfilter inner loop |

Deterministic dataset: reuse the demo generator's approach — mulberry32 PRNG,
fixed seed — so every run and every machine-day generates byte-identical
input (the demo's `examples/dashboard/scripts/generate-data.ts` on branch
`demo/dashboard` is the reference implementation: seed 42, ~200k rows,
byte-identical across runs).

### Tier 2 — js-framework-benchmark parity (browser)

A faithful ordito implementation of the Krausest scenarios, built on
`html` / `keyed` / `virtualKeyed`
(`packages/core/src/dom/virtual.ts`): create 1k + create 10k, replace all,
partial update (every 10th row of 10k), swap rows, select row, append to
large table, clear. Same table shape (id + 7 columns), same random data
generator port, same CSS as the keyed framework, driven by a small puppeteer
script that measures click→commit wall clock like the
[wiki spec](https://github.com/krausest/js-framework-benchmark/wiki/How-the-duration-is-measured)
(or, for v1, JS-side `performance.now()` around the operation plus one
`requestAnimationFrame` + commit — simpler, and honest about the difference).

**Honesty about parity** (this shapes what the numbers mean):

- *Meaningful for us:* keyed diff-heavy scenarios (partial update, swap,
  select, clear) — this is exactly the workload fine-grained bindings and
  keyed reconciliation target.
- *Not directly comparable:* "create 10k rows" includes our template
  compilation on first render (no VDOM to amortize against — see §6); the
  suite's non-keyed track is irrelevant to us by design.
- We publish these numbers as **internal trend data**, optionally as a
  *same-machine, same-day* side-by-side against React/Svelte/Solid/Vue
  implementations run locally — never as "ordito vs the official results
  page" (different machine, different Chrome, hours apart).

### Tier 3 — realistic workload (the dashboard demo)

The `demo/dashboard` branch already ships the workload: a zero-dep NYC-taxi
crossfilter over 200k rows (`examples/dashboard/` there), with a deterministic
generator (mulberry32, seed 42) and `virtualKeyed` scrolling of the filtered
window. As a benchmark it measures:

- **filter latency**: signal write → all `computed`s (four charts' counts)
  settled — wall clock, asserted against `startTracing()` counters (exactly
  the effects that read the changed signal wake);
- **first render**: page load → rows visible, *including* `decodeTable()` and
  first template compilation (the honest number);
- **scroll FPS**: frames-per-second while scrolling the 200k-row windowed
  list (puppeteer + `requestAnimationFrame` sampling, or CDP trace).

This tier is a nightly-only report (it's a browser app, slower and
noisier); it exists to answer "is the product still fast", not to gate PRs.

---

## 4. Harness design

`benchmarks/` is a **repo-private workspace** (not published, not part of any
package's `exports`; tinybench is a devDependency of the workspace root).

```
benchmarks/
  package.json              # private: true; devDeps: tinybench, puppeteer (tier 2/3)
  vitest.config.ts          # or plain tinybench runner script (see below)
  data/
    generate.ts             # deterministic dataset (mulberry32, seed 42) — mirrors demo/dashboard generator
    trips.bin               # generated, gitignored; regenerated per CI run
  tier1/
    kernel.bench.ts         # signal/computed/batch/effect micro benches
    keyed.bench.ts          # keyed diff (jsdom-free: headless via lightweight DOM stub or happy-dom)
    compile.bench.ts        # cold vs cached template compilation
    table.bench.ts          # decodeTable / rawTable / query throughput
  tier2/
    driver.mjs              # puppeteer: click→commit timing per js-framework-benchmark scenario
    app/                    # ordito implementation of the table app (html/keyed)
  tier3/
    dashboard.bench.mjs     # drives examples/dashboard workload: filter latency, first render, scroll FPS
  scripts/
    run.mjs                 # runner: runs tier(s), emits results JSON to stdout (tinybench JSON reporter)
    compare.mjs             # current vs baseline.json: per-scenario % delta on p95; exit 1 past --threshold; --rerun-on-fail flag
  baseline.json             # committed baseline (hand-promoted from a good nightly, with date + commit + runner recorded)
  history.json              # appended nightly (or via github-action-benchmark external-data-json-path)
```

Conventions (from the research, §1.3):

- tinybench sequential mode, default warmup (≥250 ms / ≥16 iters),
  `iterations` raised for tail-sensitive benches; report **p95 and min**,
  never mean-only; gate on **p95**.
- Each bench file guards correctness *inside* the timed setup, not the timed
  loop: before the loop, assert `assertSelectiveWake` / exact `effectRuns()`
  so timing loops never measure a broken implementation.
- One process per bench file (process-to-process variation is real and
  tinybench's `moe` does not cover it — [tinybench FAQ](https://github.com/tinylibs/tinybench/blob/main/FAQ.md)).
- `compare.mjs` semantics: for each scenario present in both files,
  `delta = (p95_now − p95_base) / p95_base`; regressions above `--threshold`
  (per-scenario overrides allowed) fail; additions (new scenarios) warn only.
  `baseline.json` entries carry `{ date, commit, runner, node }` so a
  baseline is only comparable on a matching `runner` + `node` major.

---

## 5. CI strategy

### First iteration (one PR)

1. `benchmarks/` as above, Tier 1 only, deterministic generator.
2. `.github/workflows/bench-pr.yml` — per-PR fast subset, comment-only:

```yaml
name: bench (pr)
on: pull_request
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: bench-${{ github.ref }}
  cancel-in-progress: true   # never let two bench jobs overlap on this PR
jobs:
  bench:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - name: Run fast benchmarks
        id: bench
        run: node benchmarks/scripts/run.mjs --tier 1 --subset fast --json out.json
      - name: Compare vs baseline (soft)
        id: cmp
        if: always()
        run: |
          node benchmarks/scripts/compare.mjs --base benchmarks/baseline.json \
            --current out.json --threshold 15 --hard-threshold 50 \
            --reruns 1 --json cmp.json >> "$GITHUB_OUTPUT" || true
      - name: Comment on PR
        if: always()
        uses: marocchino/sticky-pull-request-comment@v2
        with:
          path: cmp.json
```

  Policy encoded above: **soft-warn at 15% p95** (PR comment with per-scenario
  deltas, "confirm locally before acting — shared runners are noisy"),
  **hard-fail only at 50%** (an algorithmic regression, visible even through
  noise), with **one automatic re-run** (`--reruns 1`) before a hard fail
  counts. `concurrency` prevents self-overlap; the job is `continue-on-error`
  at the workflow level until we trust it, so it never blocks a merge in v1.
3. `.github/workflows/bench-nightly.yml` — full suite on `main`, cron
  `30 4 * * *`, appends to `history.json` via
  `benchmark-action/github-action-benchmark` with
  `external-data-json-path` + `actions/cache`, `alert-threshold: '150%'`,
  `comment-on-alert: false`, `auto-push: true` for the chart; a separate
  step posts a nightly summary (tier 3 dashboard numbers included) as a
  GitHub step summary. Nightly failures open an issue rather than blocking
  anyone.
4. Baseline promotion is manual and boring: a good nightly's JSON is copied
  to `baseline.json` with its metadata by a human. This is the
  committed-baseline pattern the ecosystem converged on.

### Evolution path

- **v2 — tighten gates:** once ≥20 nightly points exist and our own CV is
  measured, promote scenarios with CV < 2% to hard per-PR gating at 15%,
  keep the rest soft. Add an A/A control run (baseline vs baseline) like
  [rolldown-ci-bench](https://github.com/shulaoda/rolldown-ci-bench) to
  calibrate false-positive rate before every threshold change.
- **v3 — dedicated runner:** move nightly (and gated per-PR jobs) to a
  pinned self-hosted or fixed-size runner; thresholds can then follow the
  statistical form (p-value + CI condition) à la Node's `--max-regression`.
- **v4 — browser tier in CI:** Tier 2 puppeteer runs nightly with Chrome
  pinned via `@puppeteer/browsers`; official-style local side-by-sides against
  React/Svelte/Solid/Vue stay a documented manual procedure on a dedicated
  machine, never a CI artifact.

---

## 6. Honesty: what we don't claim

1. **No cross-machine comparisons.** Our ms values are meaningless on another
   runner. We compare ordito only against ordito's own committed baseline on
   a matching runner/Node major. Published js-framework-benchmark numbers
   (different machine, different Chrome, different day) are context, not
   competition — the same disclaimer [rstackjs](https://github.com/rstackjs/build-tools-performance)
   and [rolldown/benchmarks](https://github.com/rolldown/benchmarks) carry.
2. **Template-compilation caveat.** Our first render includes runtime
   template compilation; suites like js-framework-benchmark warm up 5× and
   measure post-JIT steady state ([Lawson](https://nolanlawson.com/2024/10/13/the-greatness-and-limitations-of-the-js-framework-benchmark/)).
   We report cold and cached compile separately and never quote warm numbers
   as "first render".
3. **CI numbers are advisory.** Shared GitHub-hosted runners carry ~2.7% CV
   and ~45% false-positive rate at a 2% gate ([CodSpeed](https://codspeed.io/blog/benchmarks-in-ci-without-noise));
   every PR-comment number ships with the same "confirm locally" banner Node
   prints ([node workflow](https://github.com/nodejs/node/blob/main/.github/workflows/benchmark.yml)).
4. **Percentiles ≠ guarantees.** tinybench's FAQ is explicit that moe/rme
   cover only the sampled process ([FAQ](https://github.com/tinylibs/tinybench/blob/main/FAQ.md));
   a passing gate means "no regression detected today", not "no regression".

---

## 7. Citations

- js-framework-benchmark — README (scenario list, keyed policy, Lighthouse
  metrics): https://github.com/krausest/js-framework-benchmark
- js-framework-benchmark wiki — How the duration is measured (click→commit
  wall clock): https://github.com/krausest/js-framework-benchmark/wiki/How-the-duration-is-measured
- js-framework-benchmark wiki — weighted geometric mean (Chrome 118+):
  https://github.com/krausest/js-framework-benchmark/wiki/Computation-of-the-weighted-geometric-mean
- js-framework-benchmark Discussion #1687 — noise floor ±0.1–0.2, dedicated
  machine: https://github.com/krausest/js-framework-benchmark/discussions/1687
- js-framework-benchmark Issue #1565 — warmup-count bias:
  https://github.com/krausest/js-framework-benchmark/issues/1565
- js-framework-benchmark Issue #1050 — GC before measurement:
  https://github.com/krausest/js-framework-benchmark/issues/1050
- js-framework-benchmark Issue #1930 — multi-hour full runs:
  https://github.com/krausest/js-framework-benchmark/issues/1930
- Nolan Lawson — The greatness and limitations of the js-framework-benchmark:
  https://nolanlawson.com/2024/10/13/the-greatness-and-limitations-of-the-js-framework-benchmark/
- PkgPulse — The Problem with JavaScript Framework Benchmarks:
  https://www.pkgpulse.com/guides/problem-with-javascript-framework-benchmarks
- Neo.mjs — Benchmarking Frontends in 2025:
  https://neomjs.com/news/blog/benchmarking-frontends-2025
- vitejs/vite-benchmark — separate benchmark repo, manual dispatch:
  https://github.com/vitejs/vite-benchmark
- rolldown/benchmarks — CI-updated results, CI caveat:
  https://github.com/rolldown/benchmarks
- shulaoda/rolldown-ci-bench — A/A control methodology:
  https://github.com/shulaoda/rolldown-ci-bench
- rstackjs/build-tools-performance — "variable hardware" disclaimer:
  https://github.com/rstackjs/build-tools-performance
- nodejs/node — benchmark.yml (workflow_dispatch, runs=30, "do not take GHA
  results as face value"):
  https://github.com/nodejs/node/blob/main/.github/workflows/benchmark.yml
- nodejs/node — benchmark/README (`--max-regression` statistical gating):
  https://github.com/nodejs/node/blob/main/benchmark/README.md
- Project-OSRM PR #6975 — self-hosted runner variance <1% vs 10–20%:
  https://github.com/Project-OSRM/osrm-backend/pull/6975
- GitHub Docs — self-hosted runners:
  https://docs.github.com/en/actions/concepts/runners/self-hosted-runners
- CodSpeed — Benchmarks in CI: Escaping the Cloud Chaos (2.66% CV, 45%
  false-positive at 2% gate):
  https://codspeed.io/blog/benchmarks-in-ci-without-noise
- benchmark-action/github-action-benchmark — thresholds, comments, history
  file: https://github.com/benchmark-action/github-action-benchmark
- tinybench — repo (warmup defaults) and FAQ (statistics semantics):
  https://github.com/tinylibs/tinybench ·
  https://github.com/tinylibs/tinybench/blob/main/FAQ.md
- tinybench Issue #65 — order effects, warmup length:
  https://github.com/tinylibs/tinybench/issues/65
- Vitest — Benchmarking guide (tinybench provider, `*.bench.ts`, `delta`):
  https://vitest.dev/guide/benchmarking
- Benchmark.js — docs and author's methodology answers:
  https://benchmarkjs.com/docs/ ·
  https://stackoverflow.com/questions/28524653/what-do-the-results-from-benchmark-js-mean
- Gernot Heiser — List of Systems Benchmarking Crimes:
  https://gernot-heiser.org/benchmarking-crimes.html
- Will Crichton — The Inanity of Programming Language Benchmarks:
  https://willcrichton.net/notes/pl-benchmarks-inanity/

*Internal references:* `packages/core/src/devtools/trace.ts` (tracing
counters), `packages/core/src/devtools/parse-cache.ts`,
`packages/core/src/testing/assertions.ts`,
`packages/core/src/dom/keyed.ts`, `packages/core/src/dom/virtual.ts`,
`packages/core/src/data/table.ts`, and branch `demo/dashboard`
(`examples/dashboard/`, generator seed 42).