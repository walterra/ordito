// In-page benchmark runner for the ordito bench-table example.
//
// Protocol (documented on the results page and in README.md — read it before
// quoting numbers; these are NOT official js-framework-benchmark numbers):
//
//   - Scenarios follow the official js-framework-benchmark CPU benchmarks
//     01–09 (plus two clearly-marked extensions: update-all, create-100k),
//     driving the same app contract (buttons, ids, semantics) as the official
//     keyed apps.
//   - Each iteration runs the scenario's UNMEASURED setup first, then the
//     measured action. (The official harness re-inits per scenario, not per
//     iteration; per-iteration setup is our stricter, deterministic variant.)
//   - Measurement window: performance.now() around the action, extended
//     across ordito's microtask scheduler flush and a forced layout read
//     (document.body.offsetHeight) so DOM mutations + style recalc + layout
//     are inside the window. Paint is NOT included — the official harness
//     measures click→first-commit via CDP tracing; ours is a same-page
//     approximation and the difference is disclosed, not hidden.
//   - Warmup iterations use the official per-scenario counts (5, or 3 for
//     partial update); measured samples report median and min.
//   - Forced GC happens only if the page was launched with
//     --js-flags=--expose-gc (the runner detects it and says so on the page).

import { createTableApp } from "../src/app.js";
import { html, mount } from "@orditojs/core";

// --- scenario definitions ---------------------------------------------------

/** Ensure the table holds exactly `n` fresh rows (unmeasured setup helper). */
const freshRows = (n) => (api) => api.app.run(n);
const emptyTable = () => (api) => api.app.clear();

export const SCENARIOS = [
  {
    id: "01_run1k",
    label: "01 · create rows (1,000)",
    official: "01_run1k",
    warmup: 5,
    runs: 5,
    setup: emptyTable(),
    action: (api) => api.app.run(1000),
  },
  {
    id: "02_replace1k",
    label: "02 · replace all rows (1,000)",
    official: "02_replace1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.run(1000),
  },
  {
    id: "03_update10th1k",
    label: "03 · partial update (every 10th of 1,000)",
    official: "03_update10th1k",
    warmup: 3,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.update(10),
  },
  {
    id: "04_select1k",
    label: "04 · select row (of 1,000)",
    official: "04_select1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => {
      const link = api.root.querySelector("tbody tr td a");
      if (link) link.click();
    },
  },
  {
    id: "05_swap1k",
    label: "05 · swap rows (2 of 1,000)",
    official: "05_swap1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.swaprows(),
  },
  {
    id: "06_remove-one-1k",
    label: "06 · remove row (1 of 1,000)",
    official: "06_remove-one-1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.remove(api.rows.peek()[0]),
  },
  {
    id: "07_create10k",
    label: "07 · create rows (10,000)",
    official: "07_create10k",
    warmup: 5,
    runs: 5,
    setup: emptyTable(),
    action: (api) => api.app.run(10000),
  },
  {
    id: "08_append1k",
    label: "08 · append 1,000 to 1,000",
    official: "08_append1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.add(1000),
  },
  {
    id: "09_clear1k",
    label: "09 · clear rows (1,000)",
    official: "09_clear1k",
    warmup: 5,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.clear(),
  },
  {
    id: "10_update-all-1k",
    label: "10 · update ALL rows (1,000)",
    official: null, // extension: the official suite also has an update-every-row mode
    warmup: 3,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.update(1),
  },
  {
    id: "11_create100k",
    label: "11 · create rows (100,000)",
    official: null, // extension beyond the official CPU benchmarks
    warmup: 1,
    runs: 3,
    setup: emptyTable(),
    action: (api) => api.app.run(100000),
  },
  {
    id: "12_toggletags1k",
    label: "12 · toggle tags (1,000 rows)",
    official: null, // extension: old-jfb-style tag flip, all rows
    warmup: 3,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.toggleTags(),
  },
  {
    id: "13_removeevery2_1k",
    label: "13 · remove every 2nd row (1,000 → 500)",
    official: null, // extension: half the rows evicted in one pass
    warmup: 3,
    runs: 5,
    setup: freshRows(1000),
    action: (api) => api.app.removeevery(2),
  },
];

// --- measurement --------------------------------------------------------------

/** Let ordito's microtask-scheduled effects flush (scheduler.ts: queueMicrotask). */
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * One measured iteration: optional forced GC, settle, then time
 * action + scheduler flush + forced layout. Also records the tbody row
 * count before → after the action (the node-count half of the HUD story:
 * "what did this operation do to the DOM" alongside "how long did it take").
 */
async function measureOnce(gcAvailable, action, countRows) {
  if (gcAvailable) globalThis.gc();
  await settle();
  // Pre-flush layout: the setup ran just before this, leaving style/layout
  // debt in the document. Draining it HERE keeps that debt out of the
  // measured window — the window then contains only what the action itself
  // dirtied (mutation + its style/layout delta), matching the official
  // click→commit semantics where init's cost is not charged to the click.
  void document.body.offsetHeight;
  const rowsBefore = countRows();
  const t0 = performance.now();
  action();
  await settle(); // ordito applies DOM updates in a microtask flush
  void document.body.offsetHeight; // force style recalc + layout inside the window
  const rowsAfter = countRows();
  return { ms: performance.now() - t0, rowsBefore, rowsAfter };
}

/**
 * Run scenarios sequentially. options: { warmupOverride, runsOverride,
 * only: string[] of scenario ids, onProgress(doneScenario, info) }.
 * Resolves to { results, meta }.
 */
export async function runBenchmarks(api, options = {}) {
  const gcAvailable = typeof globalThis.gc === "function";
  const tbody = api.root?.querySelector("[data-tbody]");
  const countRows = () => (tbody ? tbody.childElementCount : -1);
  const selected = SCENARIOS.filter(
    (s) => !options.only || options.only.includes(s.id),
  );
  const results = [];
  for (const scenario of selected) {
    const warmup = options.warmupOverride ?? scenario.warmup;
    const runs = options.runsOverride ?? scenario.runs;
    const samples = [];
    let lastCounts = null;
    for (let w = 0; w < warmup; w++) {
      scenario.setup(api);
      await measureOnce(gcAvailable, () => scenario.action(api), countRows);
    }
    for (let r = 0; r < runs; r++) {
      scenario.setup(api);
      const sample = await measureOnce(gcAvailable, () => scenario.action(api), countRows);
      samples.push(sample.ms);
      lastCounts = { before: sample.rowsBefore, after: sample.rowsAfter };
      options.onProgress?.(scenario, { warmup, runs, done: r + 1, samples });
    }
    const result = {
      id: scenario.id,
      label: scenario.label,
      official: scenario.official,
      warmup,
      runs,
      samples: samples.map((ms) => Number(ms.toFixed(3))),
      medianMs: Number(median(samples).toFixed(3)),
      minMs: Number(Math.min(...samples).toFixed(3)),
      // tbody row count before → after, from the last measured iteration.
      rows: lastCounts,
    };
    results.push(result);
    // Hand each finished scenario to the caller immediately: the page
    // persists partial runs to localStorage, so a wedged/killed tab (100k
    // scenarios can lock the renderer for a while) never loses completed
    // results.
    options.onScenario?.(result);
    // Leave a clean slate between scenarios (also disposes 100k-row tables
    // before the next scenario's setup allocates).
    api.app.clear();
    await settle();
  }
  const meta = {
    framework: "ordito @orditojs/core (workspace build)",
    coreVersion: null, // filled by the page from an import if desired
    date: new Date().toISOString(),
    userAgent: navigator.userAgent,
    forcedGcAvailable: gcAvailable,
    measurementWindow:
      "performance.now() around action + scheduler microtask flush + forced " +
      "layout (document.body.offsetHeight); excludes paint",
    protocol:
      "per-iteration unmeasured setup; official warmup counts; median + min of samples; tbody row count before→after recorded per scenario",
  };
  return { results, meta };
}

// --- page wiring ----------------------------------------------------------------

function methodologyHtml(gcAvailable) {
  return html`<ul
    ><li
      >Scenarios follow the official js-framework-benchmark (MIT, © Stefan
      Krause and contributors) CPU benchmarks 01–09, with clearly-marked
      extensions (10: update-all; 11: create 100k; 12: toggle tags; 13: remove
      every 2nd row). The app under test
      implements the official keyed-app contract: same button ids, table
      shape, random-data generator and row semantics.</li
    ><li
      >Timing is same-page: ${"`performance.now()`"} around the action, extended
      across ordito's scheduler flush and a forced layout read so DOM mutation +
      style recalc + layout are included. <strong>Paint is not measured</strong> —
      the official harness measures click→first-paint-commit via CDP tracing, so
      these numbers are <em>not</em> comparable to published js-framework-benchmark
      results.</li
    ><li
      >Each iteration runs an unmeasured setup (fresh 1k-row table, etc.) before
      the measured action — deterministic state per iteration, stricter than the
      official per-scenario init. A pre-flush layout read after the setup keeps
      the setup's layout debt out of the measured window. Each scenario also
      records the tbody row count before → after the action, so every timing
      comes with the DOM delta it produced.</li
    ><li
      >Forced GC between iterations: ${gcAvailable
        ? "available (page launched with --js-flags=--expose-gc) and used."
        : "NOT available on this page load. Garbage from warmup/setup accumulates; prefer min() over median() when comparing."}
    </li
    ><li>Numbers describe THIS machine, THIS browser, THIS page load. No
      cross-machine or cross-framework claims are made from this page alone.</li
    ></ul
  >`;
}

function boot() {
  const gcAvailable = typeof globalThis.gc === "function";

  // The app under test lives below the controls so the DOM work is visible.
  const appHost = document.getElementById("app-host");
  const api = createTableApp(appHost);
  api.root = appHost;

  const controls = document.getElementById("controls");
  const resultsSection = document.getElementById("results");
  const methodology = document.getElementById("methodology-body");
  mount(methodologyHtml(gcAvailable), methodology);

  const status = html`<span id="bench-status">idle</span>`;
  const runBtn = html`<button type="button" class="btn btn-primary" id="bench-run">Run all</button>`;
  const exportBtn = html`<button type="button" class="btn" id="bench-export" disabled="">Download JSON</button>`;
  mount(
    html`<label>Warmups <input type="number" id="bench-warmups" min="0" value="5" /></label>
      <label>Runs <input type="number" id="bench-runs" min="1" value="5" /></label>`,
    controls,
  );
  mount(runBtn, controls);
  mount(exportBtn, controls);
  mount(status, controls);

  // mount() ADOPTS nodes out of the fragment — keep element refs by id.
  const runButton = controls.querySelector("#bench-run");
  const exportButton = controls.querySelector("#bench-export");
  const statusEl = controls.querySelector("#bench-status");

  // URL-param overrides for quick/automated runs: ?warmups=&runs=&only=a,b
  const params = new URLSearchParams(location.search);
  if (params.has("warmups")) document.getElementById("bench-warmups").value = params.get("warmups");
  if (params.has("runs")) document.getElementById("bench-runs").value = params.get("runs");
  const only = params.has("only") ? params.get("only").split(",") : null;

  // Persisted runs: results survive reloads (and wedged-tab replacement),
  // which the 100k-row scenario makes a real concern.
  const STORAGE_KEY = "bench-table:lastRun";
  const loadSaved = () => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    } catch {
      return null;
    }
  };
  const saveRun = (run) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(run));
    } catch {
      /* storage full/blocked: partial persistence is best-effort */
    }
  };

  let lastExport = null;
  let running = false;
  const renderResults = (results) => {
    resultsSection.replaceChildren();
    const table = html`<table class="table bench-results">
      <thead>
        <tr>
          <th>scenario</th><th class="num">warmups</th><th class="num">runs</th>
          <th class="num">rows (before → after)</th>
          <th class="num">samples (ms)</th><th class="num">median (ms)</th><th class="num">min (ms)</th>
        </tr>
      </thead>
      <tbody></tbody>
    </table>`;
    mount(table, resultsSection);
    const tbody = resultsSection.querySelector("tbody");
    for (const r of results) {
      const row = html`<tr
        ><td class=${r.official ? "official" : "extension"}>${r.label}${r.official ? "" : " (extension)"}</td
        ><td class="num">${r.warmup}</td
        ><td class="num">${r.runs}</td
        ><td class="num">${r.rows ? `${r.rows.before} → ${r.rows.after}` : "?"}</td
        ><td class="num">${r.samples.join(" · ")}</td
        ><td class="num">${r.medianMs}</td
        ><td class="num best">${r.minMs}</td
      ></tr>`;
      mount(row, tbody);
    }
    exportButton.disabled = false;
  };

  const saved = loadSaved();
  if (saved) {
    lastExport = saved;
    renderResults(saved.results);
    statusEl.textContent = `showing saved run from ${saved.date ?? "?"} — run again to replace`;
  }

  // options: { warmupOverride, runsOverride, only } — all fall back to the
  // input fields / URL params.
  const runAll = async (options = {}) => {
    if (running) return;
    running = true;
    const btn = runButton;
    btn.disabled = true;
    const num = (v) => (Number(v) > 0 ? Number(v) : undefined);
    const warmupOverride = options.warmupOverride ?? num(document.getElementById("bench-warmups").value);
    const runsOverride = options.runsOverride ?? num(document.getElementById("bench-runs").value);
    const onlyIds = options.only ?? only;
    const started = performance.now();
    // Incremental run record: persisted to localStorage after every finished
    // scenario so a wedged tab (100k rows) can't lose completed results.
    const currentRun = {
      framework: "ordito @orditojs/core (workspace build)",
      date: new Date().toISOString(),
      userAgent: navigator.userAgent,
      forcedGcAvailable: typeof globalThis.gc === "function",
      measurementWindow:
        "performance.now() around action + scheduler microtask flush + forced " +
        "layout (document.body.offsetHeight); excludes paint",
      protocol:
        "per-iteration unmeasured setup; official warmup counts; median + min of samples; tbody row count before→after recorded per scenario",
      results: [],
    };
    try {
      const { results, meta } = await runBenchmarks(api, {
        warmupOverride,
        runsOverride,
        only: onlyIds,
        onProgress: (scenario, info) => {
          statusEl.textContent =
            `running ${scenario.id} — iteration ${info.done}/${info.runs + info.warmup}…`;
        },
        onScenario: (result) => {
          currentRun.results.push(result);
          saveRun(currentRun);
        },
      });
      const wallMs = Math.round(performance.now() - started);
      lastExport = { ...currentRun, ...meta, wallMs, results };
      saveRun(lastExport);
      renderResults(results);
      statusEl.textContent = `done in ${wallMs} ms`;
      window.__benchResults = lastExport;
      return lastExport;
    } finally {
      running = false;
      btn.disabled = false;
    }
  };

  runButton.addEventListener("click", runAll);

  exportButton.addEventListener("click", () => {
    if (!lastExport) return;
    const blob = new Blob([JSON.stringify(lastExport, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ordito-bench-table-${lastExport.date.replace(/[:.]/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Programmatic entry point for headless runs (also used by CI-ish scripts):
  //   await benchRunner.runAll({ only: ["05_swap1k"], warmupOverride: 2 })
  window.benchRunner = { runAll, scenarios: SCENARIOS, api };

  // Deferred so the load event fires first (autorun otherwise blocks the
  // initial render behind the whole benchmark).
  if (only || params.has("autorun")) setTimeout(runAll, 250);
}

boot();
