/**
 * ordito dashboard — the browser app. This is the framework showcase:
 * every number on screen is a binding, every chart redraw is an effect, and
 * the whole crossfilter is a handful of signals and computeds.
 *
 *   resource()  ── loads + decodes data/trips.bin (ordito IPC, zero-copy)
 *   crossfilter ── @orditojs/charts createCrossfilter: one filter slot per
 *                  chart dimension, written live while drag-brushing a chart
 *                  (≤1 write per frame)
 *   computed    ── filtered row indices (single pass), per-chart counts, stats
 *   effect      ── chart overlays, virtualized table window, filter chips
 *   html/mount  ── the view itself; virtualKeyed renders only visible rows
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
  draggable,
  dropZone,
} from "@orditojs/core";

import {
  BOROUGHS,
  WEEKDAYS,
  DIMENSIONS,
  FARE_BINS,
  DISTANCE_BINS,
  PAX_BINS,
  PAX_RANGE,
  GEO_GRID,
  makeRange,
  createTripCrossfilter,
  binCounts,
  geoBinCounts,
  stats,
  describeFilter,
} from "./filters.js";

import { rangeFilter, boxFilter } from "@orditojs/charts";

import {
  createRangeHistogram,
  createCategoryChart,
  createHeatmap,
} from "./charts.js";

import { createGeoMap } from "./map.js";

const fmt = (n) => Math.round(n).toLocaleString("en-US");
const pad2 = (n) => String(n).padStart(2, "0");
const ROW_H = 28; // px, matches the CSS row height

// ---------------------------------------------------------------------------
// 1. Load: resource() around fetch + decodeTable, with a progress signal.
// ---------------------------------------------------------------------------

const progress = signal(0);

const trips = resource(async (abortSignal) => {
  const res = await fetch("data/trips.bin", { signal: abortSignal });
  if (!res.ok) throw new Error(`data/trips.bin: HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  let buffer;
  if (res.body) {
    // Stream the file so the progress bar means something.
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      progress.set(declared > 0 ? loaded / declared : Math.min(0.99, loaded / 8e6));
    }
    const all = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      all.set(chunk, offset);
      offset += chunk.length;
    }
    buffer = all.buffer;
  } else {
    buffer = await res.arrayBuffer();
  }
  progress.set(1);
  return decodeTable(buffer);
}, { key: "trips" });

// ---------------------------------------------------------------------------
// 2. Shell: loading / error / dashboard states driven by the resource.
// ---------------------------------------------------------------------------

const app = document.getElementById("app");

const Loading = component(() => {
  const percent = computed(() => `${Math.round(progress() * 100)}%`);
  const width = computed(() => `${Math.round(progress() * 100)}%`);
  return html`
    <div class="loading card">
      <p class="eyebrow">ordito · zero-dependency demo</p>
      <h1>Crossfilter dashboard</h1>
      <p class="muted">
        Fetching <code>data/trips.bin</code> — an ordito IPC buffer — and
        decoding it with <code>decodeTable()</code> into zero-copy columns.
      </p>
      <div class="progress"><div class="progress-fill" style=${width}></div></div>
      <p class="progress-label">${percent}</p>
    </div>
  `;
});

const statusDispose = mount(Loading(), app);

let dashboardBuilt = false;

effect(() => {
  const state = trips();
  if (state.status === "errored") {
    app.textContent = "";
    const err = html`
      <div class="loading card">
        <h1>Could not load the dataset</h1>
        <p class="muted">${String(state.error)}</p>
        <p class="muted">Run <code>node scripts/build-real-data.ts</code> first.</p>
      </div>
    `;
    mount(err, app);
    return;
  }
  if (state.data === undefined || dashboardBuilt) return;
  dashboardBuilt = true;
  untrack(() => statusDispose());
  app.textContent = "";
  mount(buildDashboard(state.data), app);
});

// ---------------------------------------------------------------------------
// 3. Dashboard: columns → signals → computeds → effects.
// ---------------------------------------------------------------------------

function buildDashboard(decoded) {
  // Borrowed columns straight out of the decoded table — typed-array views
  // into the single decode buffer, no copies anywhere.
  const col = (name) => decoded.column(name).values;
  const cols = {
    ts: col("ts"),
    day: col("day"),
    hour: col("hour"),
    weekday: col("weekday"),
    borough: col("borough"),
    passengers: col("passengers"),
    payment: col("payment"),
    distance: col("distance"),
    duration: col("duration"),
    fare: col("fare"),
    lat: col("lat"),
    lon: col("lon"),
  };
  const n = decoded.rowCount;

  // Histogram geometry, fixed once from the full dataset.
  const fareRange = makeRange(cols.fare, FARE_BINS);
  const distRange = makeRange(cols.distance, DISTANCE_BINS);
  const fullCounts = {
    fare: binCounts("fare", cols, null, fareRange),
    hour: binCounts("hour", cols, null, null),
    borough: binCounts("borough", cols, null, null),
    cell: binCounts("cell", cols, null, null),
    pax: binCounts("pax", cols, null, null),
    distance: binCounts("distance", cols, null, distRange),
  };
  // Map geometry: 40×40 lon/lat grid density over the fixed GEO_GRID box.
  const fullCells = geoBinCounts(cols, null, GEO_GRID);
  // Map viewbox: the TIGHT data extent — the trips' own lat/lon bbox plus a
  // small margin — not a fixed city frame. One pass over the columns.
  const mapExtent = (() => {
    let lat0 = Infinity, lat1 = -Infinity, lon0 = Infinity, lon1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const la = cols.lat[i];
      const lo = cols.lon[i];
      if (la < lat0) lat0 = la;
      if (la > lat1) lat1 = la;
      if (lo < lon0) lon0 = lo;
      if (lo > lon1) lon1 = lo;
    }
    const padLat = (lat1 - lat0) * 0.04;
    const padLon = (lon1 - lon0) * 0.04;
    return { lon0: lon0 - padLon, lat0: lat0 - padLat, lon1: lon1 + padLon, lat1: lat1 + padLat };
  })();

  // ---- the crossfilter core: @orditojs/charts, wired to the columns --------
  // One crossfilter (its state is an ordito signal of an immutable record),
  // one filter slot per chart dimension; filters combine with AND. Every
  // read `cf.filteredIndices(exclude)` is a single pass over the table —
  // `exclude` skips the chart's OWN dimension, so its bars never filter
  // themselves (classic crossfilter semantics). Each computed below is one
  // O(n) pass, re-run only when a filter actually changed.
  const cf = createTripCrossfilter(cols, { fareRange, distRange });

  const fareSel = computed(() => cf.filters().fare ?? null);
  const hourSel = computed(() => cf.filters().hour ?? null);
  const boroughSel = computed(() => cf.filters().borough ?? null);
  const cellSel = computed(() => cf.filters().cell ?? null);
  const geoSel = computed(() => cf.filters().geo ?? null);
  const paxSel = computed(() => cf.filters().pax ?? null);
  const distanceSel = computed(() => cf.filters().distance ?? null);

  // The fully filtered index set (single pass), and per-dimension sets that
  // exclude their own filter so each chart's BARS never filter themselves.
  const filteredAll = computed(() => cf.filteredIndices());
  // Exclude-self counts: what the bars draw (own dimension unfiltered-by-
  // itself, so the distribution stays extensible).
  const rangeFor = (dim) => (dim === "distance" ? distRange : fareRange);
  const countsFor = (dim) =>
    computed(() =>
      binCounts(
        dim,
        cols,
        cf.filteredIndices(dim),
        rangeFor(dim),
      ),
    );
  const fareCounts = countsFor("fare");
  const hourCounts = countsFor("hour");
  const boroughCounts = countsFor("borough");
  const cellCounts = countsFor("cell");
  const paxCounts = countsFor("pax");
  const distanceCounts = countsFor("distance");
  // The map's density excludes its own geo filter (crossfilter semantics).
  const geoCounts = computed(() =>
    geoBinCounts(cols, cf.filteredIndices("geo"), GEO_GRID),
  );
  // Include-self counts: the FULLY filtered set binned by each dimension.
  // These feed the chart header count and the hover readout, so both report
  // what the selection actually keeps (own dimension's filter included).
  // The sum of any dimension's include-self counts is the fully filtered
  // row count.
  const selfCountsFor = (dim) =>
    computed(() => binCounts(dim, cols, filteredAll(), rangeFor(dim)));
  const fareSelfCounts = selfCountsFor("fare");
  const hourSelfCounts = selfCountsFor("hour");
  const boroughSelfCounts = selfCountsFor("borough");
  const cellSelfCounts = selfCountsFor("cell");
  const paxSelfCounts = selfCountsFor("pax");
  const distanceSelfCounts = selfCountsFor("distance");

  const totals = computed(() => stats(filteredAll(), cols));

  // ---- filter setters (each chart filters on its own dimension) ------------
  // Every mutation is ONE write to the crossfilter's filter signal via
  // timed(). Drag-brushing is already throttled upstream: charts.js writes
  // at most one value per animation frame, and the kernel scheduler batches
  // effect re-runs per microtask — so a frame of dragging causes exactly
  // one recomputation. No batch() is needed here: batch() groups MULTIPLE
  // writes; a brush frame performs a single signal write.
  const recomputeMs = signal(0);
  const perfOn = signal(false);

  function timed(mutate) {
    const t0 = performance.now();
    mutate();
    if (perfOn.peek()) {
      // Measure the write → settle latency: the scheduler's flush is queued
      // as a microtask during the mutation, so this microtask (queued after
      // it) runs once every dependent effect has re-run.
      queueMicrotask(() => recomputeMs.set(performance.now() - t0));
    }
  }

  /** Structural equality over the package's filter values (no-op guard). */
  function sameFilter(a, b) {
    if (a === b) return true;
    if (a == null || b == null) return a == null && b == null;
    if (a.kind !== b.kind) return false;
    if (a.kind === "range") return a.lo === b.lo && a.hi === b.hi;
    if (a.kind === "box") {
      return a.box.length === b.box.length && a.box.every((v, i) => v === b.box[i]);
    }
    return a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
  }

  /** Click semantics: the same single-bin range toggles off, otherwise replace. */
  function setRange(dim, next) {
    timed(() => {
      cf.set(dim, sameFilter(cf.filters()[dim], next) ? null : next);
    });
  }

  /**
   * Drag-brush semantics: the brushed value REPLACES the dimension's filter
   * (no toggle), called live once per animation frame while dragging. An
   * identical value is a no-op: a brush frame that re-selects the same
   * range never re-writes the signal.
   */
  function setBrush(dim, value) {
    timed(() => {
      if (sameFilter(cf.filters()[dim], value)) return;
      cf.set(dim, value);
    });
  }

  function toggleIn(dim, value) {
    timed(() => cf.toggle(dim, value));
  }
  const clearDim = (dim) => timed(() => cf.clear(dim));
  const clearAll = () => timed(() => cf.clear());

  // ---- bin labels -----------------------------------------------------------
  const fareLabel = (b) =>
    `$${(fareRange.lo + b * fareRange.width).toFixed(0)}`;
  const hourLabel = (b) => `${pad2(b)}:00`;
  // Pax bins are whole rider counts (bin b = b riders; bin 0 = passenger_count 0,
  // TLC's "not reported" sentinel); distance uses km.
  const paxLabel = (b) => `${b}`;
  const distLabel = (b) =>
    `${(distRange.lo + b * distRange.width).toFixed(0)} km`;

  // ---- charts ---------------------------------------------------------------
  const charts = html`
    <section class="charts">
      ${createRangeHistogram({
        title: "Fare per trip",
        full: fullCounts.fare,
        filtered: fareCounts,
        selfFiltered: fareSelfCounts,
        selected: fareSel,
        range: fareRange,
        dim: "fare",
        label: fareLabel,
        onPick: (r) => setRange("fare", r),
        onBrush: (r) => setBrush("fare", r),
        onClear: () => clearDim("fare"),
      })}
      ${createRangeHistogram({
        title: "Pickup hour of day",
        full: fullCounts.hour,
        filtered: hourCounts,
        selfFiltered: hourSelfCounts,
        selected: hourSel,
        dim: "hour",
        label: hourLabel,
        onPick: (r) => setRange("hour", r),
        onBrush: (r) => setBrush("hour", r),
        onClear: () => clearDim("hour"),
      })}
      ${createCategoryChart({
        title: "Borough",
        labels: BOROUGHS,
        full: fullCounts.borough,
        filtered: boroughCounts,
        selfFiltered: boroughSelfCounts,
        selected: boroughSel,
        onToggle: (b) => toggleIn("borough", b),
        onBrush: (ids) => setBrush("borough", ids),
        onClear: () => clearDim("borough"),
      })}
      ${createGeoMap({
        title: "Pickup map",
        extent: mapExtent,
        full: fullCells,
        filtered: geoCounts,
        selected: geoSel,
        boroughSelected: boroughSel,
        onBrush: (value) => setBrush("geo", value),
        onToggleBorough: (b) => toggleIn("borough", b),
        onClear: () => clearDim("geo"),
      })}
      ${createHeatmap({
        title: "Weekday × hour",
        full: fullCounts.cell,
        filtered: cellCounts,
        selfFiltered: cellSelfCounts,
        selected: cellSel,
        onToggle: (c) => toggleIn("cell", c),
        onBrush: (cells) => setBrush("cell", cells),
        onClear: () => clearDim("cell"),
      })}
      ${createRangeHistogram({
        title: "Passengers",
        full: fullCounts.pax,
        filtered: paxCounts,
        selfFiltered: paxSelfCounts,
        selected: paxSel,
        range: PAX_RANGE,
        dim: "pax",
        label: paxLabel,
        onPick: (r) => setRange("pax", r),
        onBrush: (r) => setBrush("pax", r),
        onClear: () => clearDim("pax"),
      })}
      ${createRangeHistogram({
        title: "Distance",
        full: fullCounts.distance,
        filtered: distanceCounts,
        selfFiltered: distanceSelfCounts,
        selected: distanceSel,
        range: distRange,
        dim: "distance",
        label: distLabel,
        onPick: (r) => setRange("distance", r),
        onBrush: (r) => setBrush("distance", r),
        onClear: () => clearDim("distance"),
      })}
    </section>
  `;

  // ---- active-filter bar ----------------------------------------------------
  const chips = computed(() =>
    DIMENSIONS.flatMap((dim) => {
      const text = describeFilter(dim, cf.filters()[dim], rangeFor(dim));
      if (text === null) return [];
      return [
        html`
          <button
            class="chip"
            title="Remove this filter"
            onclick=${() => clearDim(dim)}
          >
            <span class="chip-dim">${dim}</span> ${text} <span class="chip-x">✕</span>
          </button>
        `,
      ];
    }),
  );
  const hasFilters = computed(() =>
    DIMENSIONS.some((dim) => cf.filters()[dim] != null),
  );
  // "Clear all" is disabled only when nothing is filtered.
  const nothingToClear = computed(() => !hasFilters());

  // ---- top bar: title + live readouts + filter strip, ONE row --------------
  // Masthead, stats panel and filter bar used to stack as three bands; the
  // consolidated top bar keeps the same pieces (title, four stat readouts,
  // chip strip, clear button) in two rows: readouts inline with the title,
  // filters beneath. Every selector the tests use (.stat, .stat-value,
  // .chip, .clear, h1) is preserved.
  const meanFare = computed(() => `$${totals().meanFare.toFixed(2)}`);
  const meanDuration = computed(() => `${totals().meanDuration.toFixed(1)} min`);
  const shownCount = computed(() => fmt(totals().count));

  const topbar = html`
    <header class="topbar card">
      <div class="topbar-row">
        <h1>NYC taxi crossfilter dashboard</h1>
        <div class="stats">
          <div class="stat">
            <span class="stat-value">${fmt(n)}</span>
            <span class="stat-label">trips</span>
          </div>
          <div class="stat accent">
            <span class="stat-value">${shownCount}</span>
            <span class="stat-label">filtered</span>
          </div>
          <div class="stat">
            <span class="stat-value">${meanFare}</span>
            <span class="stat-label">avg fare</span>
          </div>
          <div class="stat">
            <span class="stat-value">${meanDuration}</span>
            <span class="stat-label">avg duration</span>
          </div>
        </div>
        <div class="filters">
          <span class="filters-label">Filters</span>
          <div class="chips">${chips}</div>
          <button class="clear" disabled=${nothingToClear} onclick=${clearAll}>
            Clear all
          </button>
        </div>
      </div>
    </header>
  `;

  // ---- virtualized trip table -----------------------------------------------
  // Only the visible window of the filtered set is ever materialized into
  // row objects; virtualKeyed keeps DOM identity for rows that stay on screen.
  const scrollTop = signal(0);
  // The scroll container is a flexible grid row (fills the vertical space
  // left after topbar + charts); its clientHeight is read back into
  // `viewportHeight` once mounted, so the virtual window matches the CSS.
  // The fallback only matters in layout-less envs (jsdom: clientHeight 0).
  const viewportHeight = signal(280);
  const source = {
    count: () => filteredAll().length, // tracked: filter changes re-window
    slice(start, end) {
      const idx = filteredAll.peek();
      const rows = [];
      const stop = Math.min(end, idx.length);
      for (let k = start; k < stop; k++) {
        const i = idx[k];
        rows.push({
          index: k, // position within the filtered set (drives absolute top)
          id: i,
          time: formatTime(cols.ts[i]),
          borough: BOROUGHS[cols.borough[i]],
          boroughId: cols.borough[i],
          passengers: cols.passengers[i],
          distance: cols.distance[i],
          fare: cols.fare[i],
          hour: cols.hour[i],
          lat: cols.lat[i],
          lon: cols.lon[i],
        });
      }
      return rows;
    },
  };
  const rows = virtualKeyed(source, {
    key: (r) => r.id,
    viewport: { scrollTop, height: viewportHeight },
    overscan: 6,
  }, (r) => {
    const t = html`
    <div class="row" style=${`top: ${r.index * ROW_H}px`}>
      <span class="mono">#${r.id}</span>
      <span>${r.time}</span>
      <span>${r.borough}</span>
      <span>${r.passengers}</span>
      <span>${r.distance.toFixed(2)} km</span>
      <span class="mono">$${r.fare.toFixed(2)}</span>
    </div>
  `;
    // Every visible row is a drag source: the payload is the row's trip
    // facts (borough id, fare, hour, pickup lat/lon). Drop zones live on
    // the chart cards (see attachDropZones below); each zone's `accept`
    // checks this payload shape. Keyboard fallback is free: focus a row,
    // Space grabs, arrows target a zone, Enter commits, Escape cancels.
    draggable(t.fragment.firstElementChild, {
      payload: () => ({
        kind: "trip",
        id: r.id,
        boroughId: r.boroughId,
        borough: r.borough,
        fare: r.fare,
        hour: r.hour,
        lat: r.lat,
        lon: r.lon,
      }),
    });
    return t;
  });

  // The style attribute binding sets cssText, so the declaration needs its
  // property name — a bare "Npx" is invalid and silently dropped.
  const spacerHeight = computed(
    () => `height: ${filteredAll().length * ROW_H}px`,
  );

  const tableScroll = html`
    <div class="table-wrap card">
      <div class="table-head">
        <span>row</span><span>pickup</span><span>borough</span>
        <span>pax</span><span>distance</span><span>fare</span>
      </div>
      <div class="table-scroll" data-scroll>
        <div class="table-canvas" style=${spacerHeight}>${rows}</div>
      </div>
    </div>
  `;

  // ---- optional perf readout (requirement 7): filter write → settle latency
  const perfText = computed(() => `filter recompute: ${recomputeMs().toFixed(1)} ms`);
  const perfHidden = computed(() => !perfOn());

  // ---- assemble ---------------------------------------------------------------
  const view = html`
    <div class="layout">
      ${topbar}
      ${charts}
      ${tableScroll}
      <footer class="colophon">
        signal → computed filters → effects → SVG · no chart lib, no vDOM,
        no runtime deps ·
        <button class="perf-toggle" onclick=${() => perfOn.update((v) => !v)}>
          recompute ms
        </button>
      </footer>
      <div class="perf-hud" hidden=${perfHidden}>${perfText}</div>
    </div>
  `;

  // Wire the scroll container: scroll + size are ordinary reactive inputs.
  effect(() => {
    const scroller = view.fragment.querySelector("[data-scroll]");
    if (scroller === null) return;
    const onScroll = () => scrollTop.set(scroller.scrollTop);
    scroller.addEventListener("scroll", onScroll);
    viewportHeight.set(scroller.clientHeight || 280);
  });

  // ---- drag a row onto a panel to create that panel's filter ---------------
  // The four statistical cards are drop zones; only trip payloads are
  // accepted (`accept` filters everything else out — inert, no highlight).
  // Semantics per zone:
  //   borough card  → adds the row's borough to the borough filter; a no-op
  //                   when that borough is already in the selection.
  //   fare card     → a fare band of ±1 histogram bin around the row's fare
  //                   (replaces the fare filter, exactly like a brushed band).
  //   hour card     → the row's hour bin exactly ([h, h]).
  //   map card      → a geo box of ±0.005° (≈1 km) around the row's pickup.
  let zonesAttached = false;
  effect(() => {
    if (zonesAttached) return;
    const cardOf = (title) =>
      [...view.fragment.querySelectorAll(".chart")].find(
        (c) => c.querySelector("h3")?.textContent === title,
      );
    const fareCard = cardOf("Fare per trip");
    const hourCard = cardOf("Pickup hour of day");
    const boroughCard = cardOf("Borough");
    const mapCard = cardOf("Pickup map");
    if (!fareCard || !hourCard || !boroughCard || !mapCard) return;
    zonesAttached = true;
    const isTrip = (p) =>
      p !== null && typeof p === "object" && p.kind === "trip";
    const zoneOpts = (onDrop) => ({
      highlightClass: "drop-target", accept: isTrip, onDrop,
    });
    dropZone(boroughCard, zoneOpts((p) => {
      const cur = boroughSel()?.values ?? [];
      if (cur.includes(p.boroughId)) return; // already filtered: no-op
      toggleIn("borough", p.boroughId);
    }));
    dropZone(fareCard, zoneOpts((p) => {
      const bin = Math.round((p.fare - fareRange.lo) / fareRange.width);
      const b = Math.max(0, Math.min(FARE_BINS - 1, bin));
      setBrush("fare", rangeFilter(Math.max(0, b - 1), Math.min(FARE_BINS - 1, b + 1)));
    }));
    dropZone(hourCard, zoneOpts((p) => {
      setBrush("hour", rangeFilter(p.hour, p.hour));
    }));
    dropZone(mapCard, zoneOpts((p) => {
      const S = 0.005; // half-span in degrees (≈1 km)
      const la = Math.max(mapExtent.lat0, Math.min(mapExtent.lat1, p.lat));
      const lo = Math.max(mapExtent.lon0, Math.min(mapExtent.lon1, p.lon));
      setBrush("geo", boxFilter([
        Math.max(mapExtent.lat0, la - S), Math.min(mapExtent.lat1, la + S),
        Math.max(mapExtent.lon0, lo - S), Math.min(mapExtent.lon1, lo + S),
      ]));
    }));
  });

  return view;
}

/** "Sun 08:35" from epoch seconds. The dataset stores each pickup's America/
 *  New_York WALL time encoded as a UTC epoch (see data/README.md), so the
 *  getUTC* reads render the rider's local clock, matching the hour columns. */
function formatTime(ts) {
  const d = new Date(ts * 1000);
  return `${WEEKDAYS[d.getUTCDay()]} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}