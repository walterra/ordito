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
 * BARS vs NUMBERS: only the bars exclude the chart's own filter. The header
 * count ("N / total", top-right) and the hover readout's "N shown" use the
 * INCLUDE-self counts (`opts.selfFiltered`) — the rows the selection
 * actually keeps — so brushing a range changes that chart's header too.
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
 * - EXISTING selections are manipulable: press-drag INSIDE the current brush
 *   band MOVES the selection (translated by the drag delta, live); press-
 *   drag within ~6px of either EDGE RESIZES that edge (clamped so the
 *   selection never inverts or leaves the chart). Drags outside the band
 *   keep the create-new behavior above.
 * - double-click (or the filter chip's ✕) clears the dimension.
 * - hover: a per-chart readout line shows the hovered bin's counts.
 */

import { effect, effectScope, html, signal } from "@orditojs/core";
import { WEEKDAYS, CELL_COUNT, HOURS, WEEK, describeFilter } from "./filters.js";

/** SVG coordinate system shared by all charts: every chart is VB_W wide and
 *  lays out its geometry in real viewBox units; VB_H is the DEFAULT height
 *  (the authored design). At render time each chart's viewBox height adapts
 *  to its slot's pixel aspect via adaptiveViewBox — the panel floor is a
 *  fixed min-height in CSS, so panel heights never depend on the svg. */
const VB_W = 340;
const VB_H = 104;
/** Plot area inside the DEFAULT viewBox (room for the x-axis labels below).
 *  At adaptive heights the plot band is plotHeight(vbH); these constants
 *  anchor the authored defaults (and every jsdom test). */
const PLOT_X = 4;
const PLOT_W = VB_W - PLOT_X - 4;
const PLOT_Y = 3;
const PLOT_H = 86;

/** Locale-aware integer format for counts. */
const fmt = (n) => n.toLocaleString("en-US");

/**
 * Deliberate axis-label sizing, in viewBox units. The label size is pinned
 * HERE (a presentation attribute on every axis <text>), not via a CSS
 * font-size that compensates for the viewBox scale: chart code owns the
 * instrument's typography, and the sizing no longer drifts if the CSS
 * `.axis` rule or the panel width changes. A 3-column grid renders VB_W
 * across ~400–460 client px (~1.2–1.35×), so 8 viewBox units land at a
 * readable ~10px.
 */
const AXIS_FONT = 8;

/** Compact count for in-chart value labels: 200000 → "200k", 950 → "950". */
function fmtCompact(n) {
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/**
 * Split the header count readout into two spans — "shown / total" — so the
 * "total" side can render dimmed while "shown" keeps the accent read.
 * textContent stays exactly "shown / total", so anything reading the plain
 * text (tests included) sees the same string as before.
 */
function splitTotal(totalEl) {
  const shown = document.createElement("span");
  const dim = document.createElement("span");
  dim.className = "chart-total-dim";
  totalEl.replaceChildren(shown, " / ", dim);
  return { shown, dim };
}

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

/** Distance from a band edge (client px) that grabs it for resizing. */
const EDGE_GRAB_PX = 6;

/**
 * Pointer position in viewBox units, plus the viewBox-units-per-client-px
 * scale on both axes (hit tests work in viewBox coords but the edge-grab
 * tolerance is a client-px distance). Null when the chart has no layout.
 */
function pointerInVB(svg, e, vbH) {
  const rect = svg.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const kx = VB_W / rect.width;
  const ky = vbH / rect.height;
  return {
    x: (e.clientX - rect.left) * kx,
    y: (e.clientY - rect.top) * ky,
    kx,
    ky,
  };
}

/** Translate `lo + d` clamped so a [lo, hi] window stays in [0, max] and
 *  never inverts (lo <= hi). Used by the move/resize transforms below. */
function shiftClamp(lo, hi, d, max) {
  return Math.max(0, Math.min(max - (hi - lo), lo + d));
}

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
 * A pointerdown that lands ON the existing brush band (if any) is a
 * manipulation, not a new selection: `hitTest(e, pos)` inspects the current
 * selection at press time and returns a hit descriptor (move, or resize of
 * one edge) or null for create-new; `dragHit(hit, start, now)` then maps the
 * drag onto the base selection it captured. Everything else runs the
 * create-new path through `select`.
 *
 * opts:
 * - posFromEvent(e) => number | null  clamped position under the pointer
 * - select(start, now) => value       selection value for a (start, now) pair
 * - preview(value) => void            draw the overlay band immediately
 * - onBrush(value)                    live commit of the filter value
 * - onClick(pos)                      pointer gesture without drag movement
 * - onClear()                         double-click clears the dimension
 * - hitTest(e, pos) => hit | null     grab an existing selection (optional)
 * - dragHit(hit, start, now) => value transform a grab-drag (optional)
 */
function attachBrush(svg, opts) {
  const { posFromEvent, select, preview, onBrush, onClick, onClear, hitTest, dragHit } = opts;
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
    // A press on the existing band grabs it (move / resize that edge);
    // anywhere else starts a fresh create-new selection.
    const hit = hitTest === undefined ? null : hitTest(e, pos);
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, start: pos, moved: false, hit };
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
    const value = gesture.hit !== null
      ? dragHit(gesture.hit, gesture.start, pos)
      : select(gesture.start, pos);
    preview(value); // the band tracks the pointer on every raw move …
    queued = value; // … the filter signal itself commits at most once per frame
    if (frame === null) frame = scheduleFrame(flush);
  });

  const finish = (e) => {
    if (gesture === null || e.pointerId !== gesture.id) return;
    const { start, moved, hit } = gesture;
    gesture = null;
    cancelFrame(); // never let a queued frame clobber the final value
    try { svg.releasePointerCapture?.(e.pointerId); } catch { /* unsupported */ }
    if (moved) {
      const pos = posFromEvent(e) ?? start;
      const value = hit !== null ? dragHit(hit, start, pos) : select(start, pos);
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
 *                         own dimension, excluded from its own filter) —
 *                         drives the accent bars only
 * @param opts.selfFiltered Signal<Int32Array> of counts over the FULLY
 *                         filtered set (own dimension INCLUDED) — drives the
 *                         header count and the hover readout
 * @param opts.dim        dimension name (for the active-range label)
 * @param opts.selected   Signal<[lo,hi] | null> — the active filter range
 * @param opts.onPick     (range) => void — commit a single-bin click selection
 * @param opts.onBrush    (range) => void — live drag-brush commit
 * @param opts.onClear    () => void — double-click clears the dimension
 * @param opts.range      { lo, hi, width, count } bin range (labels)
 * @param opts.label      (binIndex) => string — bin label for the readout
 */
export function createRangeHistogram(opts) {
  const { title, full, filtered, selfFiltered, selected, dim, onPick, onBrush, onClear, label } = opts;
  const count = full.length;
  const binW = PLOT_W / count;
  const max = Math.max(1, ...full);

  // ----- build the static svg skeleton --------------------------------------
  // The svg fills its panel: the viewBox HEIGHT adapts to the slot's real
  // pixel aspect (adaptiveViewBox) and every y-coordinate below is derived
  // from the current vbH — bars are laid out in real units, never stretched.
  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    class: "chart-svg",
    role: "img",
    "aria-label": title,
  });
  const fullBars = [];
  const filterBars = [];
  const gFull = svgEl("g");
  const gFilter = svgEl("g");
  svg.appendChild(gFull);
  svg.appendChild(gFilter);
  const fullFrac = [];
  let filterCounts = null; // last exclude-self counts (effects write; relayout redraws)
  let curVbH = VB_H;       // current viewBox height (adaptive; defaults in jsdom)
  for (let b = 0; b < count; b++) {
    const x = PLOT_X + b * binW;
    const w = Math.max(1, binW - (binW > 4 ? 1.5 : 0.5));
    fullFrac.push(full[b] / max);
    const fh = fullFrac[b] * PLOT_H;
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
  let selNow = null;
  const renderBand = (sel) => {
    selNow = sel;
    if (sel === null) {
      band.setAttribute("visibility", "hidden");
    } else {
      band.setAttribute("x", String(PLOT_X + sel[0] * binW));
      band.setAttribute("width", String((sel[1] - sel[0] + 1) * binW));
      band.setAttribute("y", String(PLOT_Y));
      band.setAttribute("height", String(plotHeight(curVbH)));
      band.setAttribute("visibility", "visible");
    }
  };
  // Axis labels: value at the range edges.
  const axis = svgEl("text", {
    x: PLOT_X, y: VB_H - 3, class: "axis", "font-size": AXIS_FONT,
  });
  axis.textContent = label(0).split("–")[0] ?? "";
  const axisEnd = svgEl("text", {
    x: PLOT_X + PLOT_W, y: VB_H - 3, class: "axis", "text-anchor": "end",
    "font-size": AXIS_FONT,
  });
  axisEnd.textContent = label(count - 1);
  svg.appendChild(axis);
  svg.appendChild(axisEnd);

  // ----- adaptive height: relayout everything y-dependent -------------------
  const renderFilterBars = () => {
    const ph = plotHeight(curVbH);
    for (let b = 0; b < count; b++) {
      const v = filterCounts === null ? 0 : filterCounts[b];
      const h = (v / max) * ph;
      filterBars[b].setAttribute("y", String(PLOT_Y + ph - h));
      filterBars[b].setAttribute("height", String(h));
    }
  };
  const relayout = (vbH) => {
    curVbH = vbH;
    const ph = plotHeight(vbH);
    for (let b = 0; b < count; b++) {
      const fh = fullFrac[b] * ph;
      fullBars[b].setAttribute("y", String(PLOT_Y + ph - fh));
      fullBars[b].setAttribute("height", String(fh));
    }
    axis.setAttribute("y", String(vbH - 3));
    axisEnd.setAttribute("y", String(vbH - 3));
    renderFilterBars();
    renderBand(selNow);
  };
  const vbNow = adaptiveViewBox(svg, relayout);
  curVbH = vbNow();

  // ----- reactive state ------------------------------------------------------
  const hoverSig = signal(-1);
  const totalFull = totalOf(full);

  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-hover" data-hover></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);

  const totalEl = body.fragment.querySelector("[data-total]");
  const totalParts = splitTotal(totalEl);
  const hoverEl = body.fragment.querySelector("[data-hover]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  const effects = () => {
    // Accent bars: exclude-self counts (own dimension unfiltered-by-itself).
    effect(() => {
      filterCounts = filtered();
      renderFilterBars();
    });
    // Header count: include-self — the rows the selection actually keeps,
    // this chart's own filter included.
    effect(() => {
      totalParts.shown.textContent = fmt(totalOf(selfFiltered()));
      totalParts.dim.textContent = fmt(totalFull);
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
    // Hover readout. "shown" = rows in this bin VISIBLE IN THE SELECTION
    // (include-self, matching the header); bins outside the brushed range
    // read 0. "total" stays the bin's full-dataset count.
    effect(() => {
      const sc = selfFiltered();
      const b = hoverSig();
      hoverEl.textContent =
        b < 0
          ? ""
          : `${label(b)} — ${fmt(sc[b])} shown · ${fmt(full[b])} total`;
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
  // ----- manipulating an existing selection: move / resize ------------------
  // The grab test runs in viewBox units at pointerdown: within EDGE_GRAB_PX
  // (client px) of a band edge grabs that edge for resizing, otherwise a
  // press inside the band grabs the whole selection for moving; anything
  // else is a create-new drag. The transforms translate the captured base
  // selection by the drag delta (in bins), clamped to the chart.
  const hitTest = (e) => {
    const sel = selected();
    if (sel === null) return null;
    const p = pointerInVB(svg, e, vbNow());
    if (p === null) return null;
    const tol = EDGE_GRAB_PX * p.kx;
    const left = PLOT_X + sel[0] * binW;
    const right = PLOT_X + (sel[1] + 1) * binW;
    if (Math.abs(p.x - left) <= tol) return { mode: "resize-lo", base: sel };
    if (Math.abs(p.x - right) <= tol) return { mode: "resize-hi", base: sel };
    if (p.x >= left && p.x <= right) return { mode: "move", base: sel };
    return null;
  };
  const dragHit = (hit, startPos, pos) => {
    const d = pos - startPos;
    const [lo, hi] = hit.base;
    switch (hit.mode) {
      case "move": {
        const nlo = shiftClamp(lo, hi, d, count - 1);
        return [nlo, nlo + hi - lo];
      }
      case "resize-lo":
        return [Math.max(0, Math.min(hi, lo + d)), hi];
      default:
        return [lo, Math.max(lo, Math.min(count - 1, hi + d))];
    }
  };
  attachBrush(svg, {
    posFromEvent,
    // Normalizing min/max here handles drags in either direction.
    select: (a, b) => [Math.min(a, b), Math.max(a, b)],
    preview: renderBand,
    onBrush,
    // Click conventions: a click INSIDE the active selection clears it in
    // one click; a click outside selects that single bin (and a click on
    // the resulting single bin clears it via the app's same-range toggle);
    // drags above the slop threshold still brush. Double-click clears too.
    onClick: (b) => {
      const sel = selected();
      if (sel !== null && b >= sel[0] && b <= sel[1]) onClear();
      else onPick([b, b]);
    },
    onClear,
    hitTest,
    dragHit,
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
 * Adaptive viewBox height — the map's fitViewBox pattern applied to the
 * chart family. The chart lays out in a VB_W-wide coordinate system whose
 * HEIGHT follows the slot's real pixel aspect: viewBox becomes
 * `0 0 VB_W vbH` with vbH = VB_W * slotH / slotW, so the render scale is
 * uniform on both axes and the chart fills the panel exactly at ANY panel
 * aspect — no letterbox bands, and NO anisotropic stretching (the geometry
 * is relaid out in real units through `relayout`, not scaled). The svg
 * carries the default preserveAspectRatio, so any accidental mismatch
 * letterboxes visibly instead of silently distorting bars.
 *
 * jsdom / unmeasured slots keep the default viewBox height (geometry as
 * authored) and have no ResizeObserver — the factory's hit tests, effects
 * and pointer mapping all read the CURRENT vbH through the getter.
 *
 * @param svg      the chart <svg>
 * @param relayout (vbH) => void — redraw the geometry for the new height
 * @returns () => number  the current viewBox height
 */
function adaptiveViewBox(svg, relayout) {
  let vbH = Number(svg.getAttribute("viewBox").split(/\s+/)[3]);
  const fit = () => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return; // unmeasured: keep defaults
    const next = Math.max(48, Math.round((VB_W * rect.height) / rect.width));
    if (next === vbH) return;
    vbH = next;
    svg.setAttribute("viewBox", `0 0 ${VB_W} ${vbH}`);
    relayout(vbH);
  };
  fit();
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fit).observe(svg);
  }
  return () => vbH;
}

/** Plot height for a given viewBox height: the plot fills everything
 *  between the top margin and the axis-label band (defaults: 104 - 3 - 15
 *  = 86, the authored PLOT_H). */
const plotHeight = (vbH) => vbH - PLOT_Y - 15;


/**
 * Category bar chart (boroughs), horizontal: category names right-aligned
 * in a label column, bars growing from a vertical baseline axis to the
 * right, and the full-dataset count labelled at each bar end. Click toggles
 * membership in the selection; drag brushes a contiguous row span.
 *
 * @param opts.labels    string[] category labels
 * @param opts.full      Int32Array full counts (fixed)
 * @param opts.filtered  Signal<Int32Array> filtered counts (own dimension
 *                       excluded) — drives the accent bars only
 * @param opts.selfFiltered Signal<Int32Array> counts over the fully filtered
 *                       set (own dimension included) — header + readout
 * @param opts.selected  Signal<readonly number[] | null>
 * @param opts.onToggle  (id) => void — click toggles membership
 * @param opts.onBrush   (ids) => void — live drag-brush commit (contiguous span)
 * @param opts.onClear   () => void — double-click clears the dimension
 */
export function createCategoryChart(opts) {
  const { title, labels, full, filtered, selfFiltered, selected, onToggle, onBrush, onClear } = opts;
  const count = labels.length;
  // Horizontal bars: category name right-aligned in a label column on the
  // left, bar growing from the axis to the right, value label at the bar end.
  // Rows split the plot height evenly; the bar stops short of the value-label
  // gutter so the longest label always fits.
  const LBL_W = 58;                    // label column (right edge of names)
  const BX = LBL_W + 8;                // bar axis (baseline) x
  const BAR_MAX_W = VB_W - BX - 30;    // gutter for the end-of-bar value label
  const max = Math.max(1, ...full);
  // Adaptive height: the rows split the CURRENT plot height (plotHeight of
  // the adaptive viewBox) — default 86 for the authored 104 viewBox.
  let curVbH = VB_H;
  const rowHOf = (vbH) => plotHeight(vbH) / count;
  let rowH = rowHOf(curVbH);
  let barH = Math.min(9, rowH - 3.5);
  const rowY = (i) => PLOT_Y + i * rowH + (rowH - barH) / 2;
  const rowMid = (i) => PLOT_Y + i * rowH + rowH / 2;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    class: "chart-svg",
    role: "img",
    "aria-label": title,
  });
  // Baseline axis: one vertical hairline the bars grow from — reads as an
  // axis, not as a card edge.
  const axisLine = svgEl("line", {
    x1: BX, y1: PLOT_Y, x2: BX, y2: PLOT_Y + PLOT_H,
    stroke: "#ffffff2e", "stroke-width": 0.7,
  });
  svg.appendChild(axisLine);
  const filterBars = [];
  const fullBars = [];
  const valueLabels = [];
  const nameLabels = [];
  for (let b = 0; b < count; b++) {
    const fw = (full[b] / max) * BAR_MAX_W;
    const fb = svgEl("rect", {
      x: BX, y: rowY(b), width: fw, height: barH, class: "bar-full",
    });
    const rb = svgEl("rect", {
      x: BX, y: rowY(b), width: 0, height: barH, class: "bar-filter",
    });
    svg.appendChild(fb);
    svg.appendChild(rb);
    filterBars.push(rb);
    fullBars.push(fb);
    // Value label: the full-dataset count, just past the bar end.
    const vl = svgEl("text", {
      x: BX + fw + 3, y: rowMid(b) + 2.4,
      class: "axis", "text-anchor": "start", "font-size": 6.5,
      style: "fill:#8b94a7",
    });
    vl.textContent = fmtCompact(full[b]);
    svg.appendChild(vl);
    valueLabels.push(vl);
    // Row label: the category name, right-aligned in the label column.
    const t = svgEl("text", {
      x: LBL_W, y: rowMid(b) + 2.6, class: "axis", "text-anchor": "end",
      "font-size": AXIS_FONT,
    });
    t.textContent = labels[b];
    svg.appendChild(t);
    nameLabels.push(t);
  }
  // Translucent brush overlay band over the brushed rows.
  const band = svgEl("rect", {
    class: "brush-band", x: 0, y: PLOT_Y, width: VB_W, height: 0,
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
    band.setAttribute("y", String(PLOT_Y + lo * rowH));
    band.setAttribute("height", String((hi - lo + 1) * rowH));
    band.setAttribute("visibility", "visible");
  };
  // ----- adaptive height: relayout every row against the current plot height
  const relayout = (vbH) => {
    curVbH = vbH;
    rowH = rowHOf(vbH);
    barH = Math.min(9, rowH - 3.5);
    axisLine.setAttribute("y2", String(PLOT_Y + plotHeight(vbH)));
    for (let b = 0; b < count; b++) {
      for (const el of [fullBars[b], filterBars[b]]) {
        el.setAttribute("y", String(rowY(b)));
        el.setAttribute("height", String(barH));
      }
      valueLabels[b].setAttribute("y", String(rowMid(b) + 2.4));
      nameLabels[b].setAttribute("y", String(rowMid(b) + 2.6));
    }
    renderBand(selected());
  };
  const vbNow = adaptiveViewBox(svg, relayout);
  curVbH = vbNow();
  rowH = rowHOf(curVbH);
  barH = Math.min(9, rowH - 3.5);

  const hoverSig = signal(-1);
  const totalFull = totalOf(full);
  const body = html`
    <figure class="chart card">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-hover" data-hover></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
    </figure>
  `;
  const slot = body.fragment.querySelector(".chart-svg-slot");
  slot.appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const totalParts = splitTotal(totalEl);
  const hoverEl = body.fragment.querySelector("[data-hover]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  // ----- pointer interaction: click toggles, drag brushes a span -----------
  // Clamped to the row grid: a drag starting above the first row or below the
  // last pins to the nearest category.
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const y = (e.clientY - rect.top) * (vbNow() / rect.height);
    const b = Math.floor((y - PLOT_Y) / rowH);
    return b < 0 ? 0 : b >= count ? count - 1 : b;
  };
  // ----- manipulating an existing selection: move / resize ------------------
  // The band spans the selection's min..max; a press on the band moves it,
  // a press within EDGE_GRAB_PX of an edge resizes that edge. The result is
  // the contiguous id list of the moved/resized span.
  const spanOf = (sel) => [Math.min(...sel), Math.max(...sel)];
  const idsInRange = (lo, hi) => {
    const out = [];
    for (let i = lo; i <= hi; i++) out.push(i);
    return out;
  };
  const hitTest = (e) => {
    const sel = selected();
    if (sel === null || sel.length === 0) return null;
    const p = pointerInVB(svg, e, vbNow());
    if (p === null) return null;
    const tol = EDGE_GRAB_PX * p.ky;
    const [lo, hi] = spanOf(sel);
    const top = PLOT_Y + lo * rowH;
    const bottom = PLOT_Y + (hi + 1) * rowH;
    if (Math.abs(p.y - top) <= tol) return { mode: "resize-lo", base: [lo, hi] };
    if (Math.abs(p.y - bottom) <= tol) return { mode: "resize-hi", base: [lo, hi] };
    if (p.y >= top && p.y <= bottom) return { mode: "move", base: [lo, hi] };
    return null;
  };
  const dragHit = (hit, startPos, pos) => {
    const d = pos - startPos;
    let [lo, hi] = hit.base;
    switch (hit.mode) {
      case "move": {
        const nlo = shiftClamp(lo, hi, d, count - 1);
        lo = nlo;
        hi = nlo + (hit.base[1] - hit.base[0]);
        break;
      }
      case "resize-lo":
        lo = Math.max(0, Math.min(hi, lo + d));
        break;
      default:
        hi = Math.max(lo, Math.min(count - 1, hi + d));
        break;
    }
    return idsInRange(lo, hi);
  };
  attachBrush(svg, {
    posFromEvent,
    // Brushed span = the contiguous ids from the start to the current bar,
    // normalized for either drag direction. It REPLACES the dimension.
    select: (a, b) => idsInRange(Math.min(a, b), Math.max(a, b)),
    preview: renderBand,
    onBrush,
    onClick: (b) => onToggle(b),
    onClear,
    hitTest,
    dragHit,
  });
  const onMove = (e) => hoverSig.set(posFromEvent(e) ?? -1);
  const onLeave = () => hoverSig.set(-1);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerleave", onLeave);

  const effects = () => {
    // Accent bars: exclude-self. Header: include-self (see createRangeHistogram).
    effect(() => {
      const fc = filtered();
      for (let b = 0; b < count; b++) {
        filterBars[b].setAttribute("width", String((fc[b] / max) * BAR_MAX_W));
      }
    });
    effect(() => {
      totalParts.shown.textContent = fmt(totalOf(selfFiltered()));
      totalParts.dim.textContent = fmt(totalFull);
    });
    effect(() => {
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
    // "shown" = rows in this category visible in the selection (include-self).
    effect(() => {
      const sc = selfFiltered();
      const b = hoverSig();
      hoverEl.textContent =
        b < 0
          ? ""
          : `${labels[b]} — ${fmt(sc[b])} shown · ${fmt(full[b])} total`;
    });
  };

  return chartResult(body, effects);
}

/**
 * Weekday × hour heatmap. Cell fill opacity encodes the filtered count
 * (sqrt scale so low counts stay visible); selected cells get an outline.
 *
 * @param opts.full      Int32Array[168] full counts
 * @param opts.filtered  Signal<Int32Array> filtered counts (own dimension
 *                       excluded) — drives the cell fills only
 * @param opts.selfFiltered Signal<Int32Array> counts over the fully filtered
 *                       set (own dimension included) — header + readout
 * @param opts.selected  Signal<readonly number[] | null> selected cells
 * @param opts.onToggle  (cellIndex) => void — click toggles membership
 * @param opts.onBrush   (cells) => void — live drag-brush commit (bounding box)
 * @param opts.onClear   () => void — double-click clears the dimension
 */
export function createHeatmap(opts) {
  const { title, full, filtered, selfFiltered, selected, onToggle, onBrush, onClear } = opts;
  // The heatmap sits in the 2×2 grid beside the map, same viewBox as every
  // other chart (340×104): seven tall rows fill the panel exactly — no empty
  // band under the grid — and axis type is sized in viewBox units for the
  // render scale so labels land at ~10px on screen.
  const X0 = 16; // room for weekday labels
  const CELL_W = (VB_W - X0 - 6) / HOURS;
  const Y0 = 3;
  const HEAT_FONT = 6;
  const max = Math.max(1, ...full);
  // Adaptive height: the seven rows split the current plot height minus the
  // hour-label band (default: (104 - 3 - 17) / 7 = 12 per row).
  let curVbH = VB_H;
  let cellH = (VB_H - 20) / WEEK;
  const svg = svgEl("svg", {
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    class: "chart-svg heatmap",
    role: "img",
    "aria-label": title,
  });
  const cells = [];
  const dayLabels = [];
  for (let wd = 0; wd < 7; wd++) {
    const label = svgEl("text", {
      x: X0 - 3, y: Y0 + wd * cellH + cellH - 3, class: "axis",
      "text-anchor": "end", "font-size": HEAT_FONT,
    });
    label.textContent = WEEKDAYS[wd];
    svg.appendChild(label);
    dayLabels.push(label);
    for (let h = 0; h < HOURS; h++) {
      const cell = svgEl("rect", {
        x: X0 + h * CELL_W + 0.4, y: Y0 + wd * cellH + 0.4,
        width: CELL_W - 0.8, height: cellH - 0.8, class: "heat-cell",
      });
      const v = full[wd * HOURS + h] / max;
      cell.setAttribute("fill-opacity", String(0.05 + 0.95 * Math.sqrt(v)));
      svg.appendChild(cell);
      cells.push(cell);
    }
  }
  const hourLabels = [];
  for (let h = 0; h < HOURS; h += 3) {
    const label = svgEl("text", {
      x: X0 + h * CELL_W + CELL_W / 2, y: Y0 + WEEK * cellH + 12,
      class: "axis", "text-anchor": "middle", "font-size": HEAT_FONT,
    });
    label.textContent = `${String(h).padStart(2, "0")}`;
    svg.appendChild(label);
    hourLabels.push(label);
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
  let selNow = null;
  const renderBand = (sel) => {
    selNow = sel;
    if (sel === null || sel.length === 0) {
      band.setAttribute("visibility", "hidden");
      return;
    }
    const { wd0, wd1, h0, h1 } = spanBox(sel[0], sel[sel.length - 1]);
    band.setAttribute("x", String(X0 + h0 * CELL_W));
    band.setAttribute("y", String(Y0 + wd0 * cellH));
    band.setAttribute("width", String((h1 - h0 + 1) * CELL_W));
    band.setAttribute("height", String((wd1 - wd0 + 1) * cellH));
    band.setAttribute("visibility", "visible");
  };
  // ----- adaptive height: relayout every row against the current cell
  // height. Declared after renderBand so the first synchronous fit (measured
  // layouts) has the whole drawing defined.
  const relayout = (vbH) => {
    curVbH = vbH;
    cellH = (vbH - 20) / WEEK;
    for (let wd = 0; wd < WEEK; wd++) {
      dayLabels[wd].setAttribute("y", String(Y0 + wd * cellH + cellH - 3));
      for (let h = 0; h < HOURS; h++) {
        const c = cells[wd * HOURS + h];
        c.setAttribute("y", String(Y0 + wd * cellH + 0.4));
        c.setAttribute("height", String(cellH - 0.8));
      }
    }
    for (const label of hourLabels) {
      label.setAttribute("y", String(Y0 + WEEK * cellH + 12));
    }
    renderBand(selNow);
  };
  const vbNow = adaptiveViewBox(svg, relayout);
  curVbH = vbNow();
  cellH = (curVbH - 20) / WEEK;

  const hoverSig = signal(-1);
  const body = html`
    <figure class="chart card chart-heat">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-hover" data-hover></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot"></div>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);
  const totalEl = body.fragment.querySelector("[data-total]");
  const totalParts = splitTotal(totalEl);
  const hoverEl = body.fragment.querySelector("[data-hover]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  // ----- pointer interaction: click toggles, drag brushes the grid --------
  // Clamped to the grid in both axes: drags that leave the chart pin to the
  // edge cells; the captured pointerup finalizes a release outside.
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return null;
    const x = (e.clientX - rect.left) * (VB_W / rect.width);
    const y = (e.clientY - rect.top) * (vbNow() / rect.height);
    const h = Math.floor((x - X0) / CELL_W);
    const wd = Math.floor((y - Y0) / cellH);
    const hc = h < 0 ? 0 : h >= HOURS ? HOURS - 1 : h;
    const wdc = wd < 0 ? 0 : wd >= WEEK ? WEEK - 1 : wd;
    return wdc * HOURS + hc;
  };
  const cellsOfBox = ({ wd0, wd1, h0, h1 }) => {
    const out = [];
    for (let wd = wd0; wd <= wd1; wd++) {
      for (let h = h0; h <= h1; h++) out.push(wd * HOURS + h);
    }
    return out;
  };
  const selectBox = (a, b) => cellsOfBox(spanBox(a, b));
  // ----- manipulating an existing selection: move / resize ------------------
  // The band is the selection's bounding box. A press inside moves the whole
  // box; a press within EDGE_GRAB_PX of an edge resizes that edge — the
  // left/right edges resize the hour range, the top/bottom edges the weekday
  // range (a corner press takes the hour edge first). All clamped to the grid.
  const boxOf = (sel) => {
    let wd0 = WEEK - 1, wd1 = 0, h0 = HOURS - 1, h1 = 0;
    for (const c of sel) {
      const wd = Math.floor(c / HOURS);
      const h = c % HOURS;
      if (wd < wd0) wd0 = wd;
      if (wd > wd1) wd1 = wd;
      if (h < h0) h0 = h;
      if (h > h1) h1 = h;
    }
    return { wd0, wd1, h0, h1 };
  };
  const hitTest = (e) => {
    const sel = selected();
    if (sel === null || sel.length === 0) return null;
    const p = pointerInVB(svg, e, vbNow());
    if (p === null) return null;
    const base = boxOf(sel);
    const bx = X0 + base.h0 * CELL_W;
    const bw = (base.h1 - base.h0 + 1) * CELL_W;
    const by = Y0 + base.wd0 * cellH;
    const bh = (base.wd1 - base.wd0 + 1) * cellH;
    const tolX = EDGE_GRAB_PX * p.kx;
    const tolY = EDGE_GRAB_PX * p.ky;
    const inX = p.x >= bx && p.x <= bx + bw;
    const inY = p.y >= by && p.y <= by + bh;
    if (Math.abs(p.x - bx) <= tolX && inY) return { mode: "resize-h-lo", base };
    if (Math.abs(p.x - (bx + bw)) <= tolX && inY) return { mode: "resize-h-hi", base };
    if (Math.abs(p.y - by) <= tolY && inX) return { mode: "resize-wd-lo", base };
    if (Math.abs(p.y - (by + bh)) <= tolY && inX) return { mode: "resize-wd-hi", base };
    if (inX && inY) return { mode: "move", base };
    return null;
  };
  const dragHit = (hit, startPos, pos) => {
    const dwd = Math.floor(pos / HOURS) - Math.floor(startPos / HOURS);
    const dh = (pos % HOURS) - (startPos % HOURS);
    const { wd0, wd1, h0, h1 } = hit.base;
    const box = { wd0, wd1, h0, h1 };
    switch (hit.mode) {
      case "move": {
        const wlo = shiftClamp(wd0, wd1, dwd, WEEK - 1);
        const hlo = shiftClamp(h0, h1, dh, HOURS - 1);
        box.wd0 = wlo;
        box.wd1 = wlo + (wd1 - wd0);
        box.h0 = hlo;
        box.h1 = hlo + (h1 - h0);
        break;
      }
      case "resize-h-lo":
        box.h0 = Math.max(0, Math.min(box.h1, h0 + dh));
        break;
      case "resize-h-hi":
        box.h1 = Math.max(box.h0, Math.min(HOURS - 1, h1 + dh));
        break;
      case "resize-wd-lo":
        box.wd0 = Math.max(0, Math.min(box.wd1, wd0 + dwd));
        break;
      default:
        box.wd1 = Math.max(box.wd0, Math.min(WEEK - 1, wd1 + dwd));
        break;
    }
    return cellsOfBox(box);
  };
  attachBrush(svg, {
    posFromEvent,
    select: selectBox,
    preview: renderBand,
    onBrush,
    onClick: (c) => onToggle(c),
    onClear,
    hitTest,
    dragHit,
  });
  const onMove = (e) => hoverSig.set(posFromEvent(e) ?? -1);
  const onLeave = () => hoverSig.set(-1);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerleave", onLeave);

  const effects = () => {
    // Cell fills: exclude-self. Header: include-self (see createRangeHistogram).
    const totalFull = totalOf(full);
    effect(() => {
      const fc = filtered();
      for (let c = 0; c < CELL_COUNT; c++) {
        const v = fc[c] / max;
        cells[c].setAttribute("fill-opacity", String(0.05 + 0.95 * Math.sqrt(Math.max(0, v))));
      }
    });
    effect(() => {
      totalParts.shown.textContent = fmt(totalOf(selfFiltered()));
      totalParts.dim.textContent = fmt(totalFull);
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
    // "shown" = rows in this cell visible in the selection (include-self).
    effect(() => {
      const sc = selfFiltered();
      const c = hoverSig();
      if (c < 0) {
        hoverEl.textContent = "";
      } else {
        const wd = Math.floor(c / HOURS);
        const h = c % HOURS;
        hoverEl.textContent = `${WEEKDAYS[wd]} ${String(h).padStart(2, "0")}:00 — ${fmt(sc[c])} shown · ${fmt(full[c])} total`;
      }
    });
  };

  return chartResult(body, effects);
}