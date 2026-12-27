/**
 * ordito dashboard — hand-rolled SVG chart components built on ordito's DOM
 * layer (`html` / `effectScope`). No chart library, no canvas: every bar is
 * a reactive binding.
 *
 * Each chart renders TWO series on a fixed scale derived from the FULL
 * dataset: muted bars for the full counts, accent bars for the current
 * filtered counts (classic crossfilter presentation). Every chart draws its
 * own dimension unfiltered-by-itself (the app feeds it `exclude`-filtered
 * counts), and shows the other charts' filtered state everywhere else.
 *
 * Interactions:
 * - range histograms: click a bar to filter that bin; drag across bars to
 *   filter a bin range. Clicking the active selection clears it.
 * - category chart: click bars to toggle borough membership.
 * - heatmap: click cells to toggle weekday×hour cells.
 * - hover: a per-chart readout line shows the hovered bin's counts.
 */

import { effect, effectScope, html, signal } from "@orditojs/core";
import { WEEKDAYS, CELL_COUNT, HOURS, WEEK } from "./filters.js";

/** SVG coordinate system shared by all charts. */
const VB_W = 340;
const VB_H = 150;
/** Plot area inside the viewBox (room for the x-axis labels below). */
const PLOT_X = 6;
const PLOT_W = VB_W - PLOT_X - 6;
const PLOT_Y = 8;
const PLOT_H = 112;

/** Locale-aware integer format for counts. */
const fmt = (n) => n.toLocaleString("en-US");

/** Create an namespaced SVG element with attributes. */
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Wrap a chart's effects in a TemplateResult the app can mount + dispose. */
function chartResult(bodyTemplate, effects) {
  const scope = effectScope();
  scope.run(() => effects());
  return {
    fragment: bodyTemplate.fragment,
    dispose: () => {
      scope.dispose();
      bodyTemplate.dispose();
    },
  };
}

/**
 * Map a pointer event to a bin index in [0, count) using the svg's current
 * on-screen rect (the viewBox scales with the element). Returns null when
 * the pointer is outside the plot area horizontally.
 */
function binFromPointer(svg, x0, binW, count, clientX) {
  const rect = svg.getBoundingClientRect();
  if (rect.width === 0) return null;
  const x = (clientX - rect.left) * (VB_W / rect.width);
  if (x < x0 - 2 || x > x0 + binW * count + 2) return null;
  const bin = Math.floor((x - x0) / binW);
  return bin < 0 ? 0 : bin >= count ? count - 1 : bin;
}

/**
 * Range histogram (fare, hours, distance).
 *
 * @param opts.title      chart title
 * @param opts.full       Int32Array of full-dataset counts (fixed)
 * @param opts.filtered   Signal<Int32Array> of filtered counts (this chart's
 *                         own dimension, excluded from its own filter)
 * @param opts.selected   Signal<[lo,hi] | null> — the active filter range
 * @param opts.onPick     (range | null) => void — commit a selection
 * @param opts.range      { lo, hi, width, count } bin range (descriptive only)
 * @param opts.label      (binIndex) => string — bin label for the readout
 */
export function createRangeHistogram(opts) {
  const { title, full, filtered, selected, onPick, label } = opts;
  const count = full.length;
  const binW = PLOT_W / count;
  const max = Math.max(1, ...full);

  // ----- build the static svg skeleton --------------------------------------
  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    class: "chart-svg",
    role: "img",
    "aria-label": title,
    preserveAspectRatio: "none",
  });
  const fullBars = [];
  const filterBars = [];
  const gFull = svgEl("g");
  const gFilter = svgEl("g");
  svg.appendChild(gFull);
  svg.appendChild(gFilter);
  for (let b = 0; b < count; b++) {
    const x = PLOT_X + b * binW;
    const w = Math.max(1, binW - (binW > 4 ? 1.5 : 0.5));
    const fh = (full[b] / max) * PLOT_H;
    const fullBar = svgEl("rect", {
      x: x + 0.25, y: PLOT_Y + PLOT_H - fh, width: w, height: fh, rx: 1,
      class: "bar-full",
    });
    const filterBar = svgEl("rect", {
      x: x + 0.25, y: PLOT_Y + PLOT_H, width: w, height: 0, rx: 1,
      class: "bar-filter",
    });
    gFull.appendChild(fullBar);
    gFilter.appendChild(filterBar);
    fullBars.push(fullBar);
    filterBars.push(filterBar);
  }
  // Axis labels: value at the range edges.
  const axis = svgEl("text", { x: PLOT_X, y: VB_H - 6, class: "axis" });
  axis.textContent = label(0).split("–")[0] ?? "";
  const axisEnd = svgEl("text", {
    x: PLOT_X + PLOT_W, y: VB_H - 6, class: "axis", "text-anchor": "end",
  });
  axisEnd.textContent = label(count - 1);
  svg.appendChild(axis);
  svg.appendChild(axisEnd);

  // ----- reactive state ------------------------------------------------------
  const hoverSig = signal(-1);
  const totalFull = totalOf(full);

  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-total" data-total></span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click a bar to filter · drag to select a range</p>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);

  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");

  const effects = () => {
    // Filtered overlay + running total.
    effect(() => {
      const fc = filtered();
      let shown = 0;
      for (let b = 0; b < count; b++) {
        const h = (fc[b] / max) * PLOT_H;
        filterBars[b].setAttribute("y", String(PLOT_Y + PLOT_H - h));
        filterBars[b].setAttribute("height", String(h));
        shown += fc[b];
      }
      totalEl.textContent = `${fmt(shown)} / ${fmt(totalFull)}`;
    });
    // Active selection highlight.
    effect(() => {
      const sel = selected();
      for (let b = 0; b < count; b++) {
        const on = sel !== null && b >= sel[0] && b <= sel[1];
        filterBars[b].classList.toggle("bar-selected", on);
      }
    });
    // Hover readout.
    effect(() => {
      const fc = filtered();
      const b = hoverSig();
      readoutEl.textContent =
        b < 0
          ? `${fmt(totalFull)} trips total`
          : `${label(b)} — ${fmt(fc[b])} shown · ${fmt(full[b])} total`;
    });
  };

  // ----- pointer interaction: click bin, or drag a range ---------------------
  let dragStart = -1;
  const onDown = (e) => {
    const b = binFromPointer(svg, PLOT_X, binW, count, e.clientX);
    if (b === null) return;
    dragStart = b;
    e.preventDefault();
    const move = (ev) => {
      const b2 = binFromPointer(svg, PLOT_X, binW, count, ev.clientX);
      if (b2 === null) return;
      hoverSig.set(b2);
      // Live preview while dragging.
      const lo = Math.min(dragStart, b2);
      const hi = Math.max(dragStart, b2);
      for (let i = lo; i <= hi; i++) filterBars[i].classList.add("bar-preview");
    };
    const up = (ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      for (const r of filterBars) r.classList.remove("bar-preview");
      const b2 = binFromPointer(svg, PLOT_X, binW, count, ev.clientX);
      const end = b2 === null ? dragStart : b2;
      if (dragStart === end) {
        onPick([dragStart, dragStart]); // single-bin click (toggle in app)
      } else {
        onPick([Math.min(dragStart, end), Math.max(dragStart, end)]);
      }
      dragStart = -1;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const onMove = (e) => {
    const b = binFromPointer(svg, PLOT_X, binW, count, e.clientX);
    hoverSig.set(b === null ? -1 : b);
  };
  const onLeave = () => hoverSig.set(-1);
  svg.addEventListener("pointerdown", onDown);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerleave", onLeave);

  return chartResult(body, effects);
}

/** Total of a numeric array. */
function totalOf(xs) {
  let t = 0;
  for (const x of xs) t += x;
  return t;
}

/**
 * Category bar chart (boroughs). Click toggles membership in the selection.
 *
 * @param opts.labels    string[] category labels
 * @param opts.full      Int32Array full counts (fixed)
 * @param opts.filtered  Signal<Int32Array> filtered counts
 * @param opts.selected  Signal<readonly number[] | null>
 * @param opts.onToggle  (id) => void
 */
export function createCategoryChart(opts) {
  const { title, labels, full, filtered, selected, onToggle } = opts;
  const count = labels.length;
  const gap = 10;
  const barW = (PLOT_W - gap * (count - 1)) / count;
  const max = Math.max(1, ...full);

  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    class: "chart-svg",
    role: "img",
    "aria-label": title,
    preserveAspectRatio: "none",
  });
  const fullBars = [];
  const filterBars = [];
  for (let b = 0; b < count; b++) {
    const x = PLOT_X + b * (barW + gap);
    const fh = (full[b] / max) * PLOT_H;
    const fb = svgEl("rect", {
      x, y: PLOT_Y + PLOT_H - fh, width: barW, height: fh, rx: 3, class: "bar-full",
    });
    const rb = svgEl("rect", {
      x, y: PLOT_Y + PLOT_H, width: barW, height: 0, rx: 3, class: "bar-filter",
    });
    svg.appendChild(fb);
    svg.appendChild(rb);
    fullBars.push(fb);
    filterBars.push(rb);
    const t = svgEl("text", {
      x: x + barW / 2, y: VB_H - 6, class: "axis", "text-anchor": "middle",
    });
    t.textContent = labels[b];
    svg.appendChild(t);
  }

  const hoverSig = signal(-1);
  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-total" data-total></span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click bars to toggle boroughs</p>
    </figure>
  `;
  const slot = body.fragment.querySelector(".chart-svg-slot");
  slot.appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");

  const catFromPointer = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return -1;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const b = Math.floor((x - PLOT_X) / (barW + gap));
    return b < 0 || b >= count ? -1 : b;
  };
  const onClick = (e) => {
    const b = catFromPointer(e);
    if (b >= 0) onToggle(b);
  };
  const onMove = (e) => hoverSig.set(catFromPointer(e));
  const onLeave = () => hoverSig.set(-1);
  svg.addEventListener("click", onClick);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerleave", onLeave);

  const effects = () => {
    effect(() => {
      const fc = filtered();
      let shown = 0;
      for (let b = 0; b < count; b++) {
        const h = (fc[b] / max) * PLOT_H;
        filterBars[b].setAttribute("y", String(PLOT_Y + PLOT_H - h));
        filterBars[b].setAttribute("height", String(h));
        shown += fc[b];
      }
      totalEl.textContent = `${fmt(shown)} / ${fmt(totalOf(full))}`;
    });    effect(() => {
      const sel = selected();
      for (let b = 0; b < count; b++) {
        const on = sel !== null && sel.includes(b);
        filterBars[b].classList.toggle("bar-selected", on);
      }
    });
    effect(() => {
      const fc = filtered();
      const b = hoverSig();
      readoutEl.textContent =
        b < 0
          ? "click to filter"
          : `${labels[b]} — ${fmt(fc[b])} shown · ${fmt(full[b])} total`;
    });
  };

  return chartResult(body, effects);
}

/**
 * Weekday × hour heatmap. Cell fill opacity encodes the filtered count
 * (sqrt scale so low counts stay visible); selected cells get an outline.
 *
 * @param opts.full      Int32Array[168] full counts
 * @param opts.filtered  Signal<Int32Array> filtered counts
 * @param opts.selected  Signal<readonly number[] | null> selected cells
 * @param opts.onToggle  (cellIndex) => void
 */
export function createHeatmap(opts) {
  const { title, full, filtered, selected, onToggle } = opts;
  const CELL_W = (PLOT_W - 26) / HOURS;
  const CELL_H = 12.5;
  const X0 = 26; // room for weekday labels
  const Y0 = 8;
  const max = Math.max(1, ...full);

  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${Y0 + WEEK * CELL_H + 22}`,
    class: "chart-svg heatmap",
    role: "img",
    "aria-label": title,
    preserveAspectRatio: "none",
  });
  const cells = [];
  for (let wd = 0; wd < 7; wd++) {
    const label = svgEl("text", {
      x: X0 - 4, y: Y0 + wd * CELL_H + CELL_H - 2.5, class: "axis",
      "text-anchor": "end",
    });
    label.textContent = WEEKDAYS[wd];
    svg.appendChild(label);
    for (let h = 0; h < HOURS; h++) {
      const cell = svgEl("rect", {
        x: X0 + h * CELL_W + 0.5, y: Y0 + wd * CELL_H + 0.5,
        width: CELL_W - 1, height: CELL_H - 1, rx: 1.5, class: "heat-cell",
      });
      const v = full[wd * HOURS + h] / max;
      cell.setAttribute("fill-opacity", String(0.05 + 0.95 * Math.sqrt(v)));
      svg.appendChild(cell);
      cells.push(cell);
    }
  }
  for (let h = 0; h < HOURS; h += 3) {
    const label = svgEl("text", {
      x: X0 + h * CELL_W + CELL_W / 2, y: Y0 + WEEK * CELL_H + 14,
      class: "axis", "text-anchor": "middle",
    });
    label.textContent = `${String(h).padStart(2, "0")}`;
    svg.appendChild(label);
  }

  const hoverSig = signal(-1);
  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-total" data-total></span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click cells to toggle weekday × hour slots</p>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");

  const cellFromPointer = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return -1;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const y = (e.clientY - rect.top) * ((Y0 + WEEK * CELL_H + 22) / rect.height);
    const h = Math.floor((x - X0) / CELL_W);
    const wd = Math.floor((y - Y0) / CELL_H);
    if (h < 0 || h >= HOURS || wd < 0 || wd >= WEEK) return -1;
    return wd * HOURS + h;
  };
  const onClick = (e) => {
    const c = cellFromPointer(e);
    if (c >= 0) onToggle(c);
  };
  const onMove = (e) => hoverSig.set(cellFromPointer(e));
  const onLeave = () => hoverSig.set(-1);
  svg.addEventListener("click", onClick);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerleave", onLeave);

  const effects = () => {
    effect(() => {
      const fc = filtered();
      let shown = 0;
      for (let c = 0; c < CELL_COUNT; c++) {
        const v = fc[c] / max;
        cells[c].setAttribute("fill-opacity", String(0.05 + 0.95 * Math.sqrt(Math.max(0, v))));
        shown += fc[c];
      }
      totalEl.textContent = `${fmt(shown)} / ${fmt(totalOf(full))}`;
    });
    effect(() => {
      const sel = selected();
      for (let c = 0; c < CELL_COUNT; c++) {
        cells[c].classList.toggle("bar-selected", sel !== null && sel.includes(c));
      }
    });
    effect(() => {
      const fc = filtered();
      const c = hoverSig();
      if (c < 0) {
        readoutEl.textContent = "hover the grid";
      } else {
        const wd = Math.floor(c / HOURS);
        const h = c % HOURS;
        readoutEl.textContent = `${WEEKDAYS[wd]} ${String(h).padStart(2, "0")}:00 — ${fmt(fc[c])} shown · ${fmt(full[c])} total`;
      }
    });
  };

  return chartResult(body, effects);
}