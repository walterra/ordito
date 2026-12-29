/**
 * ordito — million-rows data explorer. The browser app.
 *
 * The whole showcase in one graph:
 *
 *   resource()   ── fetches data/telemetry.bin (ordito IPC) and decodes it
 *                   with decodeTable() into zero-copy typed-array columns
 *   signal       ── filter state, sort state, column widths, scroll offset
 *   computed     ── the query result: ONE pass over 1M rows -> Int32Array
 *                   of matching indices, then an optional index sort
 *   virtualKeyed ── renders only the visible window of the (up to 1M) result
 *   effect       ── scroll anchoring: the top row keeps its identity across
 *                   filter and sort changes
 *
 * No bundler, no chart lib, no vDOM: the import map in index.html points
 * straight at the workspace build of @orditojs/core.
 */

import {
  signal,
  computed,
  effect,
  untrack,
  resource,
  html,
  component,
  mount,
  decodeTable,
  virtualKeyed,
} from "@orditojs/core";

import {
  COLUMNS,
  STATUS_LABELS,
  STATUS_COLORS,
  defaultFilter,
  defaultSort,
  filterIsEmpty,
  runQuery,
  findIndexById,
  describeFilter,
} from "./engine.js";

const ROW_H = 28; // px, matches the CSS row height
const OVERSCAN = 6; // rows rendered beyond the viewport on each side

const fmt = (n) => Math.round(n).toLocaleString("en-US");
const pad2 = (n) => String(n).padStart(2, "0");
const sensorLabel = (s) => `S-${pad2(s + 1)}`;
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

// ---------------------------------------------------------------------------
// 1. Load: resource() around fetch + decodeTable, with a decode-time readout.
// ---------------------------------------------------------------------------

const decodeMs = signal(0);
let datasetBytes = 0;

const telemetry = resource(async (abortSignal) => {
  const res = await fetch("data/telemetry.bin", { signal: abortSignal });
  if (!res.ok) throw new Error(`data/telemetry.bin: HTTP ${res.status}`);
  const buffer = await res.arrayBuffer();
  datasetBytes = buffer.byteLength;
  const t0 = performance.now();
  const decoded = decodeTable(buffer); // zero-copy typed-array views
  decodeMs.set(performance.now() - t0);
  return decoded;
}, { key: "telemetry" });

// ---------------------------------------------------------------------------
// 2. Shell: loading / error / explorer states driven by the resource.
// ---------------------------------------------------------------------------

const app = document.getElementById("app");

const Loading = component(() => {
  return html`
    <div class="loading card">
      <p class="eyebrow">ordito · zero-dependency demo</p>
      <h1>1,000,000-row data explorer</h1>
      <p class="muted">
        Fetching <code>data/telemetry.bin</code> — an ordito IPC buffer — and
        decoding it with <code>decodeTable()</code> into zero-copy
        typed-array columns.
      </p>
    </div>
  `;
});

const statusDispose = mount(Loading(), app);

let explorerBuilt = false;

effect(() => {
  const state = telemetry();
  if (state.status === "errored") {
    app.textContent = "";
    const err = html`
      <div class="loading card">
        <h1>Could not load the dataset</h1>
        <p class="muted">${String(state.error)}</p>
        <p class="muted">Run <code>node scripts/generate-data.mjs</code> first.</p>
      </div>
    `;
    mount(err, app);
    return;
  }
  if (state.data === undefined || explorerBuilt) return;
  explorerBuilt = true;
  untrack(() => statusDispose());
  app.textContent = "";
  mount(buildExplorer(state.data), app);
});

// ---------------------------------------------------------------------------
// 3. Explorer: signals → one query computed → virtualized window + HUD.
// ---------------------------------------------------------------------------

function buildExplorer(decoded) {
  // Borrowed columns straight out of the decoded table — typed-array views
  // into the single decode buffer, no copies anywhere.
  const col = (name) => decoded.column(name).values;
  const cols = {
    id: col("id"),
    ts: col("ts"),
    sensor: col("sensor"),
    site: col("site"),
    value: col("value"),
    status: col("status"),
  };
  const totalRows = decoded.rowCount;

  // ---- reactive query inputs ----------------------------------------------
  const filterSig = signal(defaultFilter());
  const sortSig = signal(defaultSort());
  const widthSig = signal(COLUMNS.map((c) => c.width));

  // The query: ONE computed. The pull-based kernel means it runs exactly
  // once per change no matter how many dependents read it (window, HUD,
  // counts all share one recomputation).
  const result = computed(() => runQuery(cols, filterSig(), sortSig()));

  // ---- scroll + viewport as reactive inputs --------------------------------
  const scrollTop = signal(0);
  const viewHeight = signal(560); // corrected to the real clientHeight below

  // Virtualized window over the result: only the visible slice is ever
  // materialized into row objects; rows outside it are disposed.
  const source = {
    count: () => result().matchCount, // tracked: query changes re-window
    slice(start, end) {
      const ids = result.peek().ids; // untracked: positions come from the window call
      const rows = [];
      const stop = Math.min(end, ids.length);
      for (let k = start; k < stop; k++) {
        const i = ids[k];
        rows.push({
          pos: k, // position within the result (drives absolute top)
          id: i, // stable identity across filter/sort changes
          time: timeFmt.format(new Date(cols.ts[i])),
          sensor: sensorLabel(cols.sensor[i]),
          site: cols.site[i] + 1,
          value: cols.value[i],
          status: cols.status[i],
        });
      }
      return rows;
    },
  };

  const rowsTemplate = virtualKeyed(
    source,
    {
      key: (r) => r.id,
      // measured() reports the uniform row height: windowed sources cannot
      // use estimateSize, and the fallback (32px) would desync the window
      // math from the 28px rows.
      viewport: { scrollTop, height: viewHeight, measured: () => ROW_H },
      overscan: OVERSCAN,
    },
    (r) =>
      html`
        <div class="row" style=${`top: ${r.pos * ROW_H}px`}>
          <span class="mono dim">#${fmt(r.id)}</span>
          <span class="mono">${r.time}</span>
          <span>${r.sensor}</span>
          <span>site ${r.site}</span>
          <span class="mono num">${r.value.toFixed(2)}</span>
          <span>
            <i class="dot" style=${`background: ${STATUS_COLORS[r.status]}`}></i
            >${STATUS_LABELS[r.status]}
          </span>
        </div>
      `,
  );

  // ---- toolbar pieces -------------------------------------------------------

  const setFilter = (patch) => filterSig.update((f) => ({ ...f, ...patch }));
  const resetAll = () => {
    filterSig.set(defaultFilter());
    sortSig.set(defaultSort());
  };
  const setSort = (key) =>
    sortSig.update((s) =>
      s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    );

  // Sort indicator: a tiny component so the arrow is a live binding, not a
  // one-time read at build time.
  const SortMark = (key) =>
    component(() => {
      const mark = computed(() => {
        const s = sortSig();
        if (s.key !== key) return "↕";
        return s.dir === "asc" ? "↑" : "↓";
      });
      const cls = computed(() =>
        sortSig().key === key ? "mark on" : "mark dim",
      );
      return html`<span class=${cls}>${mark}</span>`;
    });

  const chipClass = (bit) =>
    computed(() => `chip ${((filterSig().statusMask >> bit) & 1) === 1 ? "on" : "off"}`);

  // Inputs captured by ref (templates expose no element handles).
  let minEl = null;
  let maxEl = null;
  let sensorEl = null;
  let siteEl = null;

  const minInput = html`<input
    class="num-input"
    type="number"
    step="0.5"
    placeholder="min"
    aria-label="min value"
    ref=${(el) => {
      minEl = el;
    }}
  />`;
  const maxInput = html`<input
    class="num-input"
    type="number"
    step="0.5"
    placeholder="max"
    aria-label="max value"
    ref=${(el) => {
      maxEl = el;
    }}
  />`;

  const sensorOptions = [html`<option value="">all sensors</option>`];
  for (let s = 0; s < 16; s++) {
    sensorOptions.push(html`<option value=${String(s)}>${sensorLabel(s)}</option>`);
  }
  const siteOptions = [html`<option value="">all sites</option>`];
  for (let s = 0; s < 4; s++) {
    siteOptions.push(html`<option value=${String(s)}>${`site ${s + 1}`}</option>`);
  }

  const sensorSelect = html`
    <select aria-label="sensor filter" ref=${(el) => {
      sensorEl = el;
    }}>
      ${sensorOptions}
    </select>
  `;
  const siteSelect = html`
    <select aria-label="site filter" ref=${(el) => {
      siteEl = el;
    }}>
      ${siteOptions}
    </select>
  `;

  const chips = STATUS_LABELS.map((label, bit) =>
    html`<button
      class=${chipClass(bit)}
      onclick=${() => setFilter({ statusMask: filterSig().statusMask ^ (1 << bit) })}
    >
      <i class="dot" style=${`background: ${STATUS_COLORS[bit]}`}></i
      >${label}
    </button>`,
  );

  const filterText = computed(() => describeFilter(filterSig()));
  const matchesText = computed(() => `${fmt(result().matchCount)} / ${fmt(totalRows)} rows`);
  const matchLineClass = computed(() =>
    filterIsEmpty(filterSig()) ? "match-line dim" : "match-line",
  );

  // ---- column widths: one CSS custom property feeds header + rows ----------
  const colsStyle = computed(() => {
    const parts = widthSig().map((w) => `${w}px`);
    return `--cols: ${parts.join(" ")}`;
  });

  // Full-height scroll canvas sized by the match count.
  const spacerStyle = computed(() => `height: ${result().matchCount * ROW_H}px`);

  // ---- perf HUD -------------------------------------------------------------
  const hudText = computed(() => {
    const r = result();
    return [
      `dataset   ${fmt(totalRows)} rows · ${(datasetBytes / 1048576).toFixed(1)} MiB IPC`,
      `decode    ${decodeMs().toFixed(1)} ms → zero-copy typed-array views`,
      `query     filter ${r.filterMs.toFixed(1)} ms · sort ${r.sortMs.toFixed(1)} ms · total ${r.totalMs.toFixed(1)} ms`,
      `matches   ${fmt(r.matchCount)} of ${fmt(totalRows)}`,
      `window    ~${Math.ceil(viewHeight() / ROW_H) + 2 * OVERSCAN} rows rendered (virtualized)`,
    ].join("\n");
  });

  // ---- assemble -------------------------------------------------------------
  const headerCells = COLUMNS.map(
    (c, i) => html`
      <div class="th" onclick=${() => setSort(c.key)}>
        <span>${c.label}</span> ${SortMark(c.key)()}
        <span class="resizer" data-col=${String(i)} aria-label="resize column"></span>
      </div>
    `,
  );

  const view = html`
    <div class="layout" style=${colsStyle}>
      <header class="topbar">
        <div class="titles">
          <p class="eyebrow">ordito · zero-dependency demo</p>
          <h1>1,000,000-row data explorer</h1>
        </div>
        <div class="controls">
          <label class="ctl"
            >value
            <span class="range"> ${minInput} <span class="dim">–</span> ${maxInput} </span></label
          >
          ${sensorSelect} ${siteSelect}
          <div class="chips">${chips}</div>
          <button class="reset" onclick=${() => resetAll()}>reset</button>
        </div>
        <p class=${matchLineClass}>${filterText} · <strong>${matchesText}</strong></p>
      </header>

      <div class="table-wrap card">
        <div class="thead">${headerCells}</div>
        <div class="table-scroll" data-scroll>
          <div class="table-canvas" style=${spacerStyle}>${rowsTemplate}</div>
        </div>
      </div>

      <pre class="hud">${hudText}</pre>

      <footer class="colophon">
        signal → computed query (one pass, Int32Array indices) → virtualKeyed
        window → surgical DOM · no bundler, no vDOM, no runtime deps
      </footer>
    </div>
  `;

  // ---- anchoring: the viewport top keeps its row identity -------------------
  // Filter and sort changes renumber the result. Remember which ROW the
  // viewport top was showing (by stable row id) and restore the scroll so
  // that row is on top again. A linear scan over the typed-array index set
  // (~1–2 ms for 1M rows) is the whole mechanism.
  //
  // NOTE: lookups go through `app` (the mount parent), never `view.fragment`:
  // mount() ADOPTS the nodes, leaving the template fragment empty, so any
  // effect that runs after mounting must query the live tree.
  let anchorIds = null;
  let anchorTop = 0;

  effect(() => {
    const r = result(); // tracked: re-runs on every filter/sort change
    const el = app.querySelector("[data-scroll]");
    if (anchorIds !== null) {
      const top = Math.min(anchorTop, Math.max(0, anchorIds.length - 1));
      const anchorId = anchorIds.length > 0 ? anchorIds[top] : -1;
      let target = 0;
      if (anchorId >= 0) {
        const pos = findIndexById(r.ids, anchorId);
        target = pos === -1 ? 0 : pos * ROW_H; // filtered away: back to top
      }
      scrollTop.set(target);
      if (el !== null) el.scrollTop = target;
    }
    anchorIds = r.ids;
    anchorTop = Math.floor(untrack(() => scrollTop.peek()) / ROW_H);
  });

  // ---- wiring: scroll, viewport height, column resize, filter inputs --------
  // These listeners attach in a microtask: effects run synchronously at
  // creation, but the nodes are only in the live tree once mount() adopts
  // them (immediately after buildExplorer returns — before any microtask).
  queueMicrotask(() => {
    const scroller = app.querySelector("[data-scroll]");
    if (scroller === null) return;
    const onScroll = () => {
      // Capture the identity at the viewport top for anchoring BEFORE the
      // scroll offset itself updates.
      untrack(() => {
        anchorTop = Math.floor(scroller.scrollTop / ROW_H);
      });
      scrollTop.set(scroller.scrollTop);
    };
    scroller.addEventListener("scroll", onScroll);
    viewHeight.set(scroller.clientHeight || 560);

    for (const handle of app.querySelectorAll(".resizer")) {
      const index = Number(handle.getAttribute("data-col"));
      handle.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        const startX = ev.clientX;
        const startWidth = untrack(() => widthSig()[index]);
        const onMove = (move) => {
          const w = Math.max(48, startWidth + (move.clientX - startX));
          widthSig.update((ws) => ws.map((v, i) => (i === index ? w : v)));
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }
  });

  // Keep the inputs in sync with the filter record (writing .value does not
  // fire input events, so this never loops). The effect runs at creation
  // too — the ref'd inputs already exist (they were built above).
  effect(() => {
    const f = filterSig();
    if (minEl !== null) minEl.value = f.valueMin === null ? "" : String(f.valueMin);
    if (maxEl !== null) maxEl.value = f.valueMax === null ? "" : String(f.valueMax);
    if (sensorEl !== null) sensorEl.value = f.sensor === null ? "" : String(f.sensor);
    if (siteEl !== null) siteEl.value = f.site === null ? "" : String(f.site);
  });

  const readNum = (el) => (el.value === "" ? null : Number(el.value));
  minEl.addEventListener("input", () => setFilter({ valueMin: readNum(minEl) }));
  maxEl.addEventListener("input", () => setFilter({ valueMax: readNum(maxEl) }));
  sensorEl.addEventListener("change", () =>
    setFilter({ sensor: sensorEl.value === "" ? null : Number(sensorEl.value) }),
  );
  siteEl.addEventListener("change", () =>
    setFilter({ site: siteEl.value === "" ? null : Number(siteEl.value) }),
  );

  return view;
}