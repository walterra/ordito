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
 * Interactions (pointer events throughout — touch and pen included):
 * - range histograms: click a bar to filter that bin; press-drag to BRUSH a
 *   bin range, live-updating the filter while the pointer moves (throttled
 *   to one filter write per animation frame). Clicking the active single-bin
 *   selection clears it.
 * - category chart: click bars to toggle borough membership; drag to brush a
 *   contiguous span of categories.
 * - heatmap: click cells to toggle weekday×hour cells; drag to brush the
 *   bounding box of cells.
 * - double-click (or the filter chip's ✕) clears the dimension.
 * - hover: a per-chart readout line shows the hovered bin's counts.
 */

import { effect, effectScope, html, signal } from "@orditojs/core";
import { WEEKDAYS, CELL_COUNT, HOURS, WEEK, describeFilter } from "./filters.js";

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

/** Movement below this (client px) counts as a click, not a drag. */
const DRAG_SLOP_PX = 4;

/** requestAnimationFrame with a setTimeout fallback (jsdom / non-visual envs). */
function scheduleFrame(fn) {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(fn);
    return { cancel: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(fn, 16);
  return { cancel: () => clearTimeout(id) };
}

/**
 * Pointer-brush gesture shared by every chart.
 *
 * pointerdown starts a selection; pointermove extends it and live-commits the
 * dimension's filter through `onBrush`, throttled to at most ONE write per
 * animation frame (the band overlay tracks every raw pointermove via
 * `preview`; only the filter signal write is frame-throttled); pointerup
 * finalizes synchronously. Pointer events + setPointerCapture make touch and
 * pen work and keep the gesture alive when the pointer leaves the chart —
 * positions are clamped by posFromEvent, so out-of-bounds drags pin to the
 * edge, and the pointerup on the captured element finalizes a release that
 * happens outside the chart.
 *
 * opts:
 * - posFromEvent(e) => number | null  clamped position under the pointer
 * - select(start, now) => value       selection value for a (start, now) pair
 * - preview(value) => void            draw the overlay band immediately
 * - onBrush(value)                    live commit of the filter value
 * - onClick(pos)                      pointer gesture without drag movement
 * - onClear()                         double-click clears the dimension
 */
function attachBrush(svg, opts) {
  const { posFromEvent, select, preview, onBrush, onClick, onClear } = opts;
  let gesture = null;
  let frame = null;
  let queued = null;

  const flush = () => {
    frame = null;
    if (queued === null) return;
    const value = queued;
    queued = null;
    onBrush(value);
  };
  const cancelFrame = () => {
    if (frame !== null) frame.cancel();
    frame = null;
    queued = null;
  };

  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const pos = posFromEvent(e);
    if (pos === null) return;
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, start: pos, moved: false };
    e.preventDefault();
    // Capture so moves/releases keep coming to the chart even once the
    // pointer slides off it (or the page). jsdom lacks the API — best effort.
    try { svg.setPointerCapture?.(e.pointerId); } catch { /* unsupported */ }
  });

  svg.addEventListener("pointermove", (e) => {
    if (gesture === null || e.pointerId !== gesture.id) return;
    const dx = e.clientX - gesture.x;
    const dy = e.clientY - gesture.y;
    if (!gesture.moved && dx * dx + dy * dy < DRAG_SLOP_PX * DRAG_SLOP_PX) return;
    gesture.moved = true;
    const pos = posFromEvent(e);
    if (pos === null) return; // outside the chart: keep the last clamped pos
    const value = select(gesture.start, pos);
    preview(value); // the band tracks the pointer on every raw move …
    queued = value; // … the filter signal itself commits at most once per frame
    if (frame === null) frame = scheduleFrame(flush);
  });

  const finish = (e) => {
    if (gesture === null || e.pointerId !== gesture.id) return;
    const { start, moved } = gesture;
    gesture = null;
    cancelFrame(); // never let a queued frame clobber the final value
    try { svg.releasePointerCapture?.(e.pointerId); } catch { /* unsupported */ }
    if (moved) {
      const pos = posFromEvent(e) ?? start;
      const value = select(start, pos);
      preview(value);
      onBrush(value); // synchronous final commit (release outside lands here)
    } else {
      onClick(start); // click without drag: the classic toggle path
    }
  };
  svg.addEventListener("pointerup", finish);
  svg.addEventListener("pointercancel", finish);
  svg.addEventListener("dblclick", () => onClear?.());
}

/**
 * Range histogram (fare, hours, distance).
 *
 * @param opts.title      chart title
 * @param opts.full       Int32Array of full-dataset counts (fixed)
 * @param opts.filtered   Signal<Int32Array> of filtered counts (this chart's
 *                         own dimension, excluded from its own filter)
 * @param opts.dim        dimension name (for the active-range label)
 * @param opts.selected   Signal<[lo,hi] | null> — the active filter range
 * @param opts.onPick     (range) => void — commit a single-bin click selection
 * @param opts.onBrush    (range) => void — live drag-brush commit
 * @param opts.onClear    () => void — double-click clears the dimension
 * @param opts.range      { lo, hi, width, count } bin range (labels)
 * @param opts.label      (binIndex) => string — bin label for the readout
 */
export function createRangeHistogram(opts) {
  const { title, full, filtered, selected, dim, onPick, onBrush, onClear, label } = opts;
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
  // Translucent brush overlay band over the active range.
  const band = svgEl("rect", {
    class: "brush-band", x: 0, y: PLOT_Y, width: 0, height: PLOT_H,
    visibility: "hidden",
  });
  svg.appendChild(band);
  const renderBand = (sel) => {
    if (sel === null) {
      band.setAttribute("visibility", "hidden");
    } else {
      band.setAttribute("x", String(PLOT_X + sel[0] * binW));
      band.setAttribute("width", String((sel[1] - sel[0] + 1) * binW));
      band.setAttribute("visibility", "visible");
    }
  };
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
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click a bar to filter · drag to brush a range · double-click clears</p>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);

  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");
  const rangeEl = body.fragment.querySelector("[data-range]");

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
    // Active selection highlight + brush band + range label. Reads live
    // during a drag: the brush writes the filter signal per animation frame,
    // so this effect re-runs (and the band follows) while the pointer moves.
    effect(() => {
      const sel = selected();
      for (let b = 0; b < count; b++) {
        const on = sel !== null && b >= sel[0] && b <= sel[1];
        filterBars[b].classList.toggle("bar-selected", on);
      }
      renderBand(sel);
      rangeEl.textContent = sel === null ? "" : describeFilter(dim, sel, opts.range);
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

  // ----- pointer interaction: brush a range, or click a single bin ----------
  // Positions clamp to the plot, so a drag that starts or ends outside the
  // bars just pins to the nearest bin (and the captured pointerup finalizes).
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return null;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const bin = Math.floor((x - PLOT_X) / binW);
    return bin < 0 ? 0 : bin >= count ? count - 1 : bin;
  };
  attachBrush(svg, {
    posFromEvent,
    // Normalizing min/max here handles drags in either direction.
    select: (a, b) => [Math.min(a, b), Math.max(a, b)],
    preview: renderBand,
    onBrush,
    onClick: (b) => onPick([b, b]), // single-bin click (the app toggles it off)
    onClear,
  });
  const onMove = (e) => {
    const b = posFromEvent(e);
    hoverSig.set(b === null ? -1 : b);
  };
  const onLeave = () => hoverSig.set(-1);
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
 * @param opts.onToggle  (id) => void — click toggles membership
 * @param opts.onBrush   (ids) => void — live drag-brush commit (contiguous span)
 * @param opts.onClear   () => void — double-click clears the dimension
 */
export function createCategoryChart(opts) {
  const { title, labels, full, filtered, selected, onToggle, onBrush, onClear } = opts;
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
  // Translucent brush overlay band over the brushed span.
  const band = svgEl("rect", {
    class: "brush-band", x: 0, y: PLOT_Y, width: 0, height: PLOT_H,
    visibility: "hidden",
  });
  svg.appendChild(band);
  const renderBand = (sel) => {
    if (sel === null || sel.length === 0) {
      band.setAttribute("visibility", "hidden");
      return;
    }
    const lo = Math.min(...sel);
    const hi = Math.max(...sel);
    band.setAttribute("x", String(PLOT_X + lo * (barW + gap)));
    band.setAttribute("width", String((hi - lo) * (barW + gap) + barW));
    band.setAttribute("visibility", "visible");
  };

  const hoverSig = signal(-1);
  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click bars to toggle · drag to brush a span · double-click clears</p>
    </figure>
  `;
  const slot = body.fragment.querySelector(".chart-svg-slot");
  slot.appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  // ----- pointer interaction: click toggles, drag brushes a span -----------
  // Clamped to the bar grid: a drag starting in a gap or outside the chart
  // pins to the nearest category.
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return null;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const b = Math.floor((x - PLOT_X) / (barW + gap));
    return b < 0 ? 0 : b >= count ? count - 1 : b;
  };
  attachBrush(svg, {
    posFromEvent,
    // Brushed span = the contiguous ids from the start to the current bar,
    // normalized for either drag direction. It REPLACES the dimension.
    select: (a, b) => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const out = [];
      for (let i = lo; i <= hi; i++) out.push(i);
      return out;
    },
    preview: renderBand,
    onBrush,
    onClick: (b) => onToggle(b),
    onClear,
  });
  const onMove = (e) => hoverSig.set(posFromEvent(e) ?? -1);
  const onLeave = () => hoverSig.set(-1);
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
      renderBand(sel);
      rangeEl.textContent = sel === null || sel.length === 0
        ? ""
        : describeFilter("borough", sel, null);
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
 * @param opts.onToggle  (cellIndex) => void — click toggles membership
 * @param opts.onBrush   (cells) => void — live drag-brush commit (bounding box)
 * @param opts.onClear   () => void — double-click clears the dimension
 */
export function createHeatmap(opts) {
  const { title, full, filtered, selected, onToggle, onBrush, onClear } = opts;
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
  // Translucent brush overlay band over the brushed bounding box.
  const band = svgEl("rect", {
    class: "brush-band", x: X0, y: Y0, width: 0, height: 0,
    visibility: "hidden",
  });
  svg.appendChild(band);
  // The brushed cells = the bounding box (in weekday×hour grid coords) from
  // the start cell to the current cell, in either drag direction.
  const spanBox = (a, b) => ({
    wd0: Math.floor(Math.min(a, b) / HOURS),
    wd1: Math.floor(Math.max(a, b) / HOURS),
    h0: Math.min(a % HOURS, b % HOURS),
    h1: Math.max(a % HOURS, b % HOURS),
  });
  const renderBand = (sel) => {
    if (sel === null || sel.length === 0) {
      band.setAttribute("visibility", "hidden");
      return;
    }
    const { wd0, wd1, h0, h1 } = spanBox(sel[0], sel[sel.length - 1]);
    band.setAttribute("x", String(X0 + h0 * CELL_W));
    band.setAttribute("y", String(Y0 + wd0 * CELL_H));
    band.setAttribute("width", String((h1 - h0 + 1) * CELL_W));
    band.setAttribute("height", String((wd1 - wd0 + 1) * CELL_H));
    band.setAttribute("visibility", "visible");
  };

  const hoverSig = signal(-1);
  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
      <p class="chart-readout" data-readout></p>
      <p class="chart-hint">click cells to toggle · drag to brush the grid · double-click clears</p>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  // ----- pointer interaction: click toggles, drag brushes the grid --------
  // Clamped to the grid in both axes: drags that leave the chart pin to the
  // edge cells; the captured pointerup finalizes a release outside.
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return null;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const y = (e.clientY - rect.top) * ((Y0 + WEEK * CELL_H + 22) / rect.height);
    const h = Math.floor((x - X0) / CELL_W);
    const wd = Math.floor((y - Y0) / CELL_H);
    const hc = h < 0 ? 0 : h >= HOURS ? HOURS - 1 : h;
    const wdc = wd < 0 ? 0 : wd >= WEEK ? WEEK - 1 : wd;
    return wdc * HOURS + hc;
  };
  const selectBox = (a, b) => {
    const { wd0, wd1, h0, h1 } = spanBox(a, b);
    const out = [];
    for (let wd = wd0; wd <= wd1; wd++) {
      for (let h = h0; h <= h1; h++) out.push(wd * HOURS + h);
    }
    return out;
  };
  attachBrush(svg, {
    posFromEvent,
    select: selectBox,
    preview: renderBand,
    onBrush,
    onClick: (c) => onToggle(c),
    onClear,
  });
  const onMove = (e) => hoverSig.set(posFromEvent(e) ?? -1);
  const onLeave = () => hoverSig.set(-1);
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
      renderBand(sel);
      rangeEl.textContent = sel === null || sel.length === 0
        ? ""
        : describeFilter("cell", sel, null);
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