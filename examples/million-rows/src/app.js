/**
 * ordito — million-rows data explorer. The browser app.
 *
 * The whole showcase in one graph:
 *
 *   resource()   ── fetches the ordito IPC dataset and decodes it with
 *                   decodeTable() into zero-copy typed-array columns
 *   signal       ── filter state, sort state, column widths, scroll offset
 *   computed     ── ONE query pass over the typed arrays -> Int32Array
 *                   of matching indices, then an optional index sort
 *   virtualKeyed ── renders only the visible window of the result
 *   effect       ── scroll anchoring by stable row id
 *
 * mountExplorer() is the public entry point for both the standalone page and
 * a host page (including the orditojs.dev static demo). The module also
 * auto-mounts elements marked with data-ordito-explorer.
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
  effectScope,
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
const DEFAULT_VIEW_HEIGHT = 560;
const DEFAULT_DATA_URL = "data/telemetry.bin";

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

// The website already loads /theme.js. The standalone ordito server serves
// the identical file from this directory. Keeping the toggle in the app also
// makes the standalone page useful without the site navigation.
function themeToggle() {
  return html`<button type="button" class="theme-toggle" data-testid="theme-toggle" aria-label="Toggle color theme" title="Toggle color theme">
    <svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.66 6.34l1.41-1.41"/></svg>
    <svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>
  </button>`;
}

const formatBytes = (bytes) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
};

const abortReason = (signal) => signal?.reason ?? new Error("Dataset request aborted");

/**
 * Read a response while reporting byte progress. Streaming responses are
 * assembled into one ArrayBuffer for decodeTable(); a single chunk keeps its
 * original buffer whenever possible, preserving the zero-copy decode path.
 * Responses without a readable body use arrayBuffer() and retain the spinner
 * until the buffer is ready.
 */
async function readResponseBuffer(response, onProgress, abortSignal) {
  const headerLength = Number(response.headers?.get?.("content-length"));
  const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
  if (!response.body || typeof response.body.getReader !== "function") {
    const buffer = await response.arrayBuffer();
    onProgress(buffer.byteLength, Math.max(total, buffer.byteLength));
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  const cancel = () => {
    if (typeof reader.cancel !== "function") return;
    void Promise.resolve(reader.cancel()).catch(() => {});
  };
  if (abortSignal?.aborted) {
    cancel();
    throw abortReason(abortSignal);
  }
  abortSignal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(chunk);
      loaded += chunk.byteLength;
      onProgress(loaded, total);
    }
    if (abortSignal?.aborted) throw abortReason(abortSignal);
    onProgress(loaded, Math.max(total, loaded));
    if (chunks.length === 0) return new ArrayBuffer(0);
    if (chunks.length === 1) {
      const chunk = chunks[0];
      return chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
        ? chunk.buffer
        : chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
    }
    const buffer = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return buffer.buffer;
  } finally {
    abortSignal?.removeEventListener("abort", cancel);
    try {
      reader.releaseLock?.();
    } catch {
      // A cancelled stream can still have a pending read; the reader is
      // discarded either way.
    }
  }
}

const mountedRoots = new WeakMap();
const mountedExplorers = new Set();

/**
 * Mount an explorer into `root` and return an idempotent disposer.
 *
 * Options are intentionally small and host-friendly:
 * - dataUrl: overrides data-telemetry-url on the root element.
 * - resourceKey: overrides the cache key (useful for isolated tests).
 * - fetchImpl: injectable fetch for DOM tests; defaults to global fetch.
 */
export function mountExplorer(root, options = {}) {
  if (!root || typeof root.replaceChildren !== "function") {
    throw new TypeError("mountExplorer() needs a DOM element");
  }
  const existing = mountedRoots.get(root);
  if (existing !== undefined) return existing;

  const scope = effectScope();
  const dataUrl = options.dataUrl ?? root.dataset.telemetryUrl ?? DEFAULT_DATA_URL;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (typeof fetchImpl !== "function") {
    throw new Error("mountExplorer() needs a fetch implementation");
  }

  const downloadLoaded = signal(0);
  const downloadTotal = signal(0);
  const downloadFraction = computed(() => {
    const total = downloadTotal();
    return total > 0 ? Math.min(downloadLoaded() / total, 1) : 0;
  });
  const downloadLabel = computed(() => {
    const loaded = downloadLoaded();
    const total = downloadTotal();
    if (total === 0) {
      return loaded === 0 ? "waiting for download…" : `${formatBytes(loaded)} received`;
    }
    return `${formatBytes(loaded)} / ${formatBytes(total)}`;
  });
  const downloadIndeterminate = computed(() => downloadTotal() === 0 || downloadLoaded() === 0);
  let fetchGeneration = 0;

  const decodeMs = signal(0);
  const datasetBytes = signal(0);
  const telemetry = resource(async (abortSignal) => {
    const generation = ++fetchGeneration;
    downloadLoaded.set(0);
    downloadTotal.set(0);
    const res = await fetchImpl(dataUrl, { signal: abortSignal });
    if (!res.ok) throw new Error(`data/telemetry.bin: HTTP ${res.status}`);
    const buffer = await readResponseBuffer(res, (loaded, total) => {
      // A refresh or disposal invalidates callbacks from the old request.
      if (generation !== fetchGeneration || abortSignal.aborted) return;
      downloadLoaded.set(loaded);
      downloadTotal.set(total);
    }, abortSignal);
    if (generation !== fetchGeneration || abortSignal.aborted) {
      throw abortReason(abortSignal);
    }
    datasetBytes.set(buffer.byteLength);
    const t0 = performance.now();
    const decoded = decodeTable(buffer); // zero-copy typed-array views
    decodeMs.set(performance.now() - t0);
    return decoded;
  }, {
    // This dataset is immutable for the life of the page. In particular, do
    // not let the default zero-length SWR window refetch a 26.7 MiB buffer.
    // Resource.fetching still exposes manual refresh/revalidation state.
    key: options.resourceKey ?? `million-rows:${dataUrl}`,
    swr: Infinity,
  });

  let statusDispose = () => {};
  let explorerDispose = () => {};
  let shell = null;
  let explorerData;
  let currentError;
  const hadThemeClass = root.classList.contains("million-rows");
  root.classList.add("million-rows");
  if (!root.hasAttribute("data-testid")) {
    root.setAttribute("data-testid", "million-rows-explorer");
  }

  const clearRoot = () => root.replaceChildren();
  const disposeStatus = () => {
    const dispose = statusDispose;
    statusDispose = () => {};
    dispose();
  };
  const disposeExplorer = () => {
    const dispose = explorerDispose;
    explorerDispose = () => {};
    explorerData = undefined;
    dispose();
  };

  const renderLoading = () => {
    if (shell === "loading") return;
    disposeExplorer();
    disposeStatus();
    clearRoot();
    shell = "loading";
    statusDispose = mount(html`
      <div class="loading card" data-testid="loading">
        <p class="kicker">ordito / data explorer</p>
        <h1>1,000,000-row <em>typed-array explorer</em></h1>
        <p class="muted">
          Fetching <code>data/telemetry.bin</code> — an ordito IPC buffer — and
          decoding it with <code>decodeTable()</code> into zero-copy
          typed-array columns.
        </p>
        <div class="loading-progress" data-testid="loading-progress-container" data-indeterminate=${downloadIndeterminate}>
          <div class="loading-progress-meta">
            <span class="loading-spinner" data-testid="loading-spinner" aria-hidden="true"></span>
            <span data-testid="loading-progress-label">${downloadLabel}</span>
          </div>
          <progress
            class="loading-progress-bar"
            data-testid="loading-progress"
            max="1"
            value=${downloadFraction}
            aria-label="Dataset download progress"
            aria-valuetext=${downloadLabel}
          ></progress>
        </div>
      </div>
    `, root);
  };

  const renderError = (error) => {
    if (shell === "error" && currentError === error) return;
    disposeExplorer();
    disposeStatus();
    clearRoot();
    shell = "error";
    currentError = error;
    statusDispose = mount(html`
      <div class="loading card" data-testid="error">
        <p class="kicker">ordito / data explorer</p>
        <h1>Could not load the dataset</h1>
        <p class="muted">${String(error)}</p>
        <p class="muted">Run <code>node scripts/generate-data.mjs</code> first, or retry the request.</p>
        <button type="button" class="btn btn-ghost" data-testid="retry" onclick=${() => {
          void telemetry.refresh();
        }}>retry</button>
      </div>
    `, root);
  };

  const renderExplorer = (decoded) => {
    if (shell === "explorer" && explorerData === decoded) return;
    disposeStatus();
    disposeExplorer();
    clearRoot();

    // Each explorer gets its own scope so a host can dispose it without
    // stopping other demos or leaking effects into the next e2e test.
    const explorerScope = effectScope();
    let view;
    explorerScope.run(() => {
      view = buildExplorer(decoded, root, { telemetry, decodeMs, datasetBytes });
    });
    const disposeView = mount(view, root);
    explorerDispose = () => {
      disposeView();
      explorerScope.dispose();
    };
    explorerData = decoded;
    shell = "explorer";
  };

  renderLoading();
  scope.run(() => {
    effect(() => {
      const state = telemetry();
      // Resource.fetching is a separate reactive read: it remains useful
      // during a manual refresh even when the previous data is still shown.
      const fetching = telemetry.fetching();
      root.setAttribute("aria-busy", String(fetching));
      root.dataset.fetching = String(fetching);
      if (state.status === "errored") {
        renderError(state.error);
        return;
      }
      if (state.data === undefined) {
        renderLoading();
        return;
      }
      renderExplorer(state.data);
    });
  });

  let disposed = false;
  const onPageHide = (event) => {
    if (!event.persisted) dispose();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    fetchGeneration += 1;
    disposeStatus();
    disposeExplorer();
    scope.dispose();
    clearRoot();
    root.removeAttribute("aria-busy");
    delete root.dataset.fetching;
    if (!hadThemeClass) root.classList.remove("million-rows");
    mountedRoots.delete(root);
    mountedExplorers.delete(dispose);
    if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
  };
  scope.onDispose(() => mountedExplorers.delete(dispose));
  if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
  mountedRoots.set(root, dispose);
  mountedExplorers.add(dispose);
  return dispose;
}

/** Dispose every explorer mounted by this module (useful between e2e tests). */
export function disposeAllExplorers() {
  for (const dispose of [...mountedExplorers]) dispose();
}

function autoMount() {
  if (typeof document === "undefined") return;
  for (const root of document.querySelectorAll("[data-ordito-explorer]")) {
    mountExplorer(root);
  }
}

if (typeof document !== "undefined") {
  // Module scripts normally run after the body exists. The fallback also
  // makes importing this module from a head/host page safe.
  if (document.querySelector("[data-ordito-explorer]") !== null || document.readyState !== "loading") {
    autoMount();
  } else {
    document.addEventListener("DOMContentLoaded", autoMount, { once: true });
  }
}

// ---------------------------------------------------------------------------
// Explorer: signals → one query computed → virtualized window + HUD.
// ---------------------------------------------------------------------------

function buildExplorer(decoded, root, { telemetry, decodeMs, datasetBytes }) {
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

  // The query: ONE computed. The pull-based kernel runs it once per change
  // no matter how many dependents read it (window, HUD, counts share it).
  const result = computed(() => runQuery(cols, filterSig(), sortSig()));

  // ---- scroll + viewport as reactive inputs --------------------------------
  const scrollTop = signal(0);
  const viewHeight = signal(DEFAULT_VIEW_HEIGHT);
  let scrollerEl = null;
  let anchorIds = null;
  let anchorTop = 0;

  // Virtualized window over the result: only the visible slice is ever
  // materialized into row objects; rows outside it are disposed.
  const source = {
    count: () => result().matchCount,
    slice(start, end) {
      const ids = result.peek().ids;
      const rows = [];
      const stop = Math.min(end, ids.length);
      for (let k = start; k < stop; k++) {
        const i = ids[k];
        rows.push({
          pos: k,
          id: i,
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
      viewport: { scrollTop, height: viewHeight, measured: () => ROW_H },
      overscan: OVERSCAN,
    },
    (r) =>
      html`
        <div class="row" data-testid="row" data-row-id=${r.id} data-status=${r.status} style=${`top: ${r.pos * ROW_H}px`}>
          <span class="mono dim">#${fmt(r.id)}</span>
          <span class="mono">${r.time}</span>
          <span>${r.sensor}</span>
          <span>site ${r.site}</span>
          <span class="mono num">${r.value.toFixed(2)}</span>
          <span class="status" data-testid="row-status">
            <i class="dot" style=${`background: ${STATUS_COLORS[r.status]}`}></i
            >${STATUS_LABELS[r.status]}
          </span>
        </div>
      `,
  );

  // ---- toolbar actions -----------------------------------------------------
  const setFilter = (patch) => filterSig.update((f) => ({ ...f, ...patch }));
  const resetAll = () => {
    filterSig.set(defaultFilter());
    sortSig.set(defaultSort());
    anchorIds = null;
    anchorTop = 0;
    scrollTop.set(0);
    if (scrollerEl !== null) scrollerEl.scrollTop = 0;
  };
  const setSort = (key) =>
    sortSig.update((s) =>
      s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    );
  const readNum = (el) => (el.value === "" ? null : Number(el.value));

  // Sort indicator: a tiny component so the arrow is a live binding.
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
  const sortAria = (key) =>
    computed(() => {
      const s = sortSig();
      if (s.key !== key) return "none";
      return s.dir === "asc" ? "ascending" : "descending";
    });

  const chipClass = (bit) =>
    computed(() => `chip ${((filterSig().statusMask >> bit) & 1) === 1 ? "on" : "off"}`);
  const chipPressed = (bit) =>
    computed(() => String(((filterSig().statusMask >> bit) & 1) === 1));

  // Inputs use ref cleanup so mounting and disposing the explorer is safe in
  // both the standalone page and repeated e2e mounts.
  let minEl = null;
  let maxEl = null;
  let sensorEl = null;
  let siteEl = null;

  const minInput = html`<input
    class="num-input"
    data-testid="filter-min"
    type="number"
    step="0.5"
    placeholder="min"
    aria-label="min value"
    ref=${(el) => {
      if (el === null) { minEl = null; return; }
      minEl = el;
      const onInput = () => setFilter({ valueMin: readNum(el) });
      el.addEventListener("input", onInput);
      return () => {
        el.removeEventListener("input", onInput);
        if (minEl === el) minEl = null;
      };
    }}
  />`;
  const maxInput = html`<input
    class="num-input"
    data-testid="filter-max"
    type="number"
    step="0.5"
    placeholder="max"
    aria-label="max value"
    ref=${(el) => {
      if (el === null) { maxEl = null; return; }
      maxEl = el;
      const onInput = () => setFilter({ valueMax: readNum(el) });
      el.addEventListener("input", onInput);
      return () => {
        el.removeEventListener("input", onInput);
        if (maxEl === el) maxEl = null;
      };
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
    <select data-testid="filter-sensor" aria-label="sensor filter" ref=${(el) => {
      if (el === null) { sensorEl = null; return; }
      sensorEl = el;
      const onChange = () => setFilter({ sensor: el.value === "" ? null : Number(el.value) });
      el.addEventListener("change", onChange);
      return () => {
        el.removeEventListener("change", onChange);
        if (sensorEl === el) sensorEl = null;
      };
    }}>
      ${sensorOptions}
    </select>
  `;
  const siteSelect = html`
    <select data-testid="filter-site" aria-label="site filter" ref=${(el) => {
      if (el === null) { siteEl = null; return; }
      siteEl = el;
      const onChange = () => setFilter({ site: el.value === "" ? null : Number(el.value) });
      el.addEventListener("change", onChange);
      return () => {
        el.removeEventListener("change", onChange);
        if (siteEl === el) siteEl = null;
      };
    }}>
      ${siteOptions}
    </select>
  `;

  const chips = STATUS_LABELS.map((label, bit) =>
    html`<button
      type="button"
      class=${chipClass(bit)}
      data-testid=${`status-${label}`}
      aria-pressed=${chipPressed(bit)}
      onclick=${() => setFilter({ statusMask: filterSig().statusMask ^ (1 << bit) })}
    >
      <i class="dot" style=${`background: ${STATUS_COLORS[bit]}`}></i
      >${label}
    </button>`,
  );

  const filterText = computed(() => describeFilter(filterSig()));
  const matchCount = computed(() => result().matchCount);
  const matchesText = computed(() => `${fmt(matchCount())} / ${fmt(totalRows)} rows`);
  const matchLineClass = computed(() =>
    filterIsEmpty(filterSig()) ? "match-line dim" : "match-line",
  );
  const resourceState = computed(() => telemetry.fetching() ? "refreshing" : "ready");
  const resourceStateAttr = computed(() => telemetry.fetching() ? "refreshing" : "ready");

  // ---- column widths: one CSS custom property feeds header + rows ----------
  const colsStyle = computed(() => {
    const parts = widthSig().map((w) => `${w}px`);
    return `--cols: ${parts.join(" ")}`;
  });

  // Full-height scroll canvas sized by the match count.
  const spacerStyle = computed(() => `height: ${matchCount() * ROW_H}px`);

  // ---- perf HUD -------------------------------------------------------------
  const hudText = computed(() => {
    const r = result();
    return [
      `dataset   ${fmt(totalRows)} rows · ${(datasetBytes() / 1048576).toFixed(1)} MiB IPC`,
      `decode    ${decodeMs().toFixed(1)} ms → zero-copy typed-array views`,
      `query     filter ${r.filterMs.toFixed(1)} ms · sort ${r.sortMs.toFixed(1)} ms · total ${r.totalMs.toFixed(1)} ms`,
      `matches   ${fmt(r.matchCount)} of ${fmt(totalRows)}`,
      `window    ~${Math.ceil(viewHeight() / ROW_H) + 2 * OVERSCAN} rows rendered (virtualized)`,
      `resource  ${telemetry.fetching() ? "refreshing" : "ready"} · swr disabled for immutable data`,
    ].join("\n");
  });

  // ---- header and table ----------------------------------------------------
  const headerCells = COLUMNS.map(
    (c, i) => html`
      <div class="th-wrap" role="columnheader" aria-sort=${sortAria(c.key)}>
        <button
          type="button"
          class="th"
          data-testid=${`sort-${c.key}`}
          data-sort-key=${c.key}
          aria-label=${`Sort by ${c.label}`}
          onclick=${() => setSort(c.key)}
        >
          <span>${c.label}</span> ${SortMark(c.key)()}
        </button>
        <span
          class="resizer"
          data-testid="column-resizer"
          data-col=${String(i)}
          role="separator"
          aria-orientation="vertical"
          aria-label=${`Resize ${c.label} column`}
          aria-valuemin="48"
          aria-valuemax="320"
          aria-valuenow=${computed(() => widthSig()[i])}
          tabindex="0"
          ref=${(el) => {
            if (el === null) return;
            let activeCleanup = null;
            const stopResize = () => {
              if (activeCleanup !== null) activeCleanup();
              activeCleanup = null;
            };
            const onKeyDown = (event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const delta = event.key === "ArrowRight" ? 16 : -16;
              widthSig.update((widths) => widths.map((width, index) =>
                index === i ? Math.max(48, Math.min(320, width + delta)) : width,
              ));
            };
            const onPointerDown = (event) => {
              event.preventDefault();
              event.stopPropagation();
              stopResize();
              const startX = event.clientX;
              const startWidth = untrack(() => widthSig()[i]);
              const onMove = (move) => {
                const width = Math.max(48, Math.min(320, startWidth + move.clientX - startX));
                widthSig.update((widths) => widths.map((value, index) =>
                  index === i ? width : value,
                ));
              };
              const onUp = () => stopResize();
              window.addEventListener("pointermove", onMove);
              window.addEventListener("pointerup", onUp);
              activeCleanup = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
              };
            };
            el.addEventListener("keydown", onKeyDown);
            el.addEventListener("pointerdown", onPointerDown);
            return () => {
              stopResize();
              el.removeEventListener("keydown", onKeyDown);
              el.removeEventListener("pointerdown", onPointerDown);
            };
          }}
        ></span>
      </div>
    `,
  );

  const tableScroll = html`<div
    class="table-scroll"
    data-scroll
    data-testid="table-scroll"
    ref=${(el) => {
      if (el === null) { scrollerEl = null; return; }
      scrollerEl = el;
      const onScroll = () => {
        // Capture the identity at the viewport top before the offset updates.
        untrack(() => {
          anchorTop = Math.floor(el.scrollTop / ROW_H);
        });
        scrollTop.set(el.scrollTop);
      };
      el.addEventListener("scroll", onScroll);
      viewHeight.set(el.clientHeight || DEFAULT_VIEW_HEIGHT);
      let observer = null;
      if (typeof globalThis.ResizeObserver === "function") {
        observer = new globalThis.ResizeObserver(() => {
          viewHeight.set(el.clientHeight || DEFAULT_VIEW_HEIGHT);
        });
        observer.observe(el);
      }
      return () => {
        el.removeEventListener("scroll", onScroll);
        observer?.disconnect();
        if (scrollerEl === el) scrollerEl = null;
      };
    }}
  >
    <div class="table-canvas" style=${spacerStyle}>${rowsTemplate}</div>
  </div>`;

  const view = html`
    <div class="million-rows layout" style=${colsStyle}>
      <header class="topbar">
        <div class="titles">
          <p class="kicker">ordito / data explorer</p>
          <h1>1,000,000-row <em>typed-array explorer</em></h1>
          <p class="lede">One IPC buffer. One computed query. Only the visible rows in the DOM.</p>
        </div>
        <div class="header-actions">
          <span class="resource-state" data-testid="resource-state" data-state=${resourceStateAttr} aria-live="polite">${resourceState}</span>
          <button type="button" class="btn btn-ghost" data-testid="refresh" onclick=${() => {
            void telemetry.refresh();
          }}>refresh</button>
          <button type="button" class="btn btn-ghost" data-testid="reset" onclick=${() => resetAll()}>reset</button>
          ${themeToggle()}
        </div>
      </header>

      <section class="controls-panel" aria-label="Explorer filters">
        <div class="controls">
          <label class="ctl value-control">value
            <span class="range">${minInput}<span class="dim">–</span>${maxInput}</span>
          </label>
          ${sensorSelect} ${siteSelect}
          <div class="chips">${chips}</div>
        </div>
        <p class=${matchLineClass} data-testid="match-line">${filterText} · <strong data-testid="match-count">${matchesText}</strong></p>
      </section>

      <div class="table-wrap card">
        <div class="thead" role="row">${headerCells}</div>
        ${tableScroll}
      </div>

      <pre class="hud card" data-testid="perf-hud">${hudText}</pre>

      <footer class="colophon">
        signal → computed query (one pass, Int32Array indices) → virtualKeyed window → surgical DOM
        · synthetic data: mulberry32 (Bryc; independent transcription) · ordito IPC / Arrow-shaped layout
      </footer>
    </div>
  `;

  // ---- anchoring: the viewport top keeps its row identity -------------------
  // Filter and sort changes renumber the result. Remember which ROW the
  // viewport top was showing (by stable row id) and restore the scroll so
  // that row is on top again. A linear scan over the typed-array index set
  // (~1–2 ms for 1M rows) is the whole mechanism.
  effect(() => {
    const r = result();
    if (anchorIds !== null && scrollerEl !== null) {
      const top = Math.min(anchorTop, Math.max(0, anchorIds.length - 1));
      const anchorId = anchorIds.length > 0 ? anchorIds[top] : -1;
      let target = 0;
      if (anchorId >= 0) {
        const pos = findIndexById(r.ids, anchorId);
        target = pos === -1 ? 0 : pos * ROW_H; // filtered away: back to top
      }
      scrollTop.set(target);
      scrollerEl.scrollTop = target;
    }
    anchorIds = r.ids;
    anchorTop = Math.floor(untrack(() => scrollTop.peek()) / ROW_H);
  });

  // Keep the inputs in sync with the filter record (writing .value does not
  // fire input events, so this never loops).
  effect(() => {
    const f = filterSig();
    if (minEl !== null) minEl.value = f.valueMin === null ? "" : String(f.valueMin);
    if (maxEl !== null) maxEl.value = f.valueMax === null ? "" : String(f.valueMax);
    if (sensorEl !== null) sensorEl.value = f.sensor === null ? "" : String(f.sensor);
    if (siteEl !== null) siteEl.value = f.site === null ? "" : String(f.site);
  });

  return view;
}
