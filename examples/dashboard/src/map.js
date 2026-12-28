/**
 * ordito dashboard — the crossfiltering pickup map. Hand-rolled SVG, zero
 * deps: a REAL-geometry NYC base layer plus pickup density binned on a 40×40
 * lon/lat grid (GEO_GRID in filters.js).
 *
 * The base layer's borough masses are real census cartographic boundaries
 * (Census TIGERweb county geometry — NYC boroughs are counties), fetched and
 * Douglas–Peucker-simplified ONCE at build time by scripts/simplify-base.mjs
 * and committed as data/base-layer.js (~2400 points). Runtime is zero-dep
 * and zero-fetch: this module only imports the committed geometry. Every
 * coastline, river, bay and spit on screen is the real thing: Manhattan's
 * west bank, the Harlem River gap, Jamaica Bay, the Rockaway spit, the
 * Upper Bay shorelines.
 *
 * Presentation follows the dark reference standard: a textured water
 * backdrop (slightly lighter than the panel, faint dot pattern), near-black
 * land with hairline strokes, Central Park as a darker cutout inside
 * Manhattan, muted borough labels, and a faint lat/lon graticule. All
 * base-layer styling is inline/attribute based from this file (no external
 * CSS dependence). Density cells stay accent circles whose opacity scales
 * with sqrt(filtered count / full count), airport markers keep their warm
 * accent — the data layer sits untouched on top of the base layer.
 *
 * Interactions (pointer events, same gesture discipline as charts.js):
 * - press-drag a rectangle → lon/lat bounding-box filter, committed live at
 *   most once per animation frame while dragging;
 * - press INSIDE the current box to MOVE it; press within ~6px of an edge to
 *   RESIZE that edge (clamped to the grid, never inverted);
 * - click a borough polygon (or an airport marker) to toggle that borough;
 * - double-click clears the geo filter.
 *
 * The drag gesture is a deliberate near-copy of charts.js's attachBrush:
 * that one is scalar (a 1-D bin axis with integer selections), this one is a
 * 2-D rectangle with pan/resize hit-testing. Factoring them together would
 * mean abstracting position, selection and hit-test types across three
 * charts; duplicating ~70 lines here with this note keeps both readable.
 */

import { effect, effectScope, html, signal } from "@orditojs/core";
import { GEO_GRID, geoCellOf, describeFilter } from "./filters.js";
import { BOROUGH_SHAPES } from "../data/base-layer.js";

// ---------------------------------------------------------------------------
// Projection: degrees → viewBox units, aspect-corrected with a cos(lat)
// x-scale so the city isn't squashed. The viewBox height follows from the
// true kilometre proportions of the box.
// ---------------------------------------------------------------------------

const W = 340;
const MID_LAT = (GEO_GRID.lat0 + GEO_GRID.lat1) / 2;
const KM_LAT = 110.574;
const KM_LON = 111.32 * Math.cos((MID_LAT * Math.PI) / 180);
const H = Math.round(
  (W * ((GEO_GRID.lat1 - GEO_GRID.lat0) * KM_LAT)) /
    ((GEO_GRID.lon1 - GEO_GRID.lon0) * KM_LON),
);

const pxOf = (lon) => ((lon - GEO_GRID.lon0) / (GEO_GRID.lon1 - GEO_GRID.lon0)) * W;
const pyOf = (lat) => ((GEO_GRID.lat1 - lat) / (GEO_GRID.lat1 - GEO_GRID.lat0)) * H;
const lonAt = (x) => GEO_GRID.lon0 + (x / W) * (GEO_GRID.lon1 - GEO_GRID.lon0);
const latAt = (y) => GEO_GRID.lat1 - (y / H) * (GEO_GRID.lat1 - GEO_GRID.lat0);

const fmt = (n) => n.toLocaleString("en-US");

/** Create an namespaced SVG element with attributes. */
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** One ring → closed SVG path from [lon, lat] pairs. */
function ringD(ring) {
  return (
    ring
      .map(([lon, lat], i) => `${i === 0 ? "M" : "L"}${pxOf(lon).toFixed(1)},${pyOf(lat).toFixed(1)}`)
      .join("") + "Z"
  );
}

/** Multi-ring shape → path (disjoint islands as subpaths). */
function shapeD(shape) {
  return shape.rings.map(ringD).join("");
}

// ---------------------------------------------------------------------------
// Borough geometry: BOROUGH_SHAPES is imported from data/base-layer.js —
// real census county boundaries, build-time simplified (see the header and
// scripts/simplify-base.mjs). Each shape is { id, name, rings: ring[] },
// rings being [lon, lat] vertex loops; multi-ring shapes are disjoint islands.
// id -1 (Staten Island) has no filter slot: it renders as shoreline only and
// is skipped for click-toggling and highlight.
// ---------------------------------------------------------------------------

/** Airport markers: point boroughs rendered as labeled dots. */
const AIRPORT_MARKERS = [
  { id: 4, name: "JFK", lat: 40.644, lon: -73.782 },
  { id: 5, name: "LGA", lat: 40.775, lon: -73.872 },
];

// Base-layer palette (inline-styled from here, never from external CSS):
// near-black land on a slightly-lighter-than-panel water backdrop with a
// faint dot texture, hairline strokes so every real shoreline reads; muted
// slate labels and a faint graticule follow the dark professional reference;
// warm accent survives on the markers.
const LAND_FILL = "#05070d";
const LAND_HOVER_FILL = "#12192a";
const LAND_STROKE = "#4e6693";          // coastal hairline: must survive 0.6×
const LAND_STROKE_W = 1.75;             // viewBox units ≈ 1px rendered
const LAND_ON_FILL = "#24344f";
const WATER_FILL = "#17253f";           // clearly lighter than the near-black land
const WATER_TEXTURE = "#3d5b8c";        // faint dot pattern over the water
const PARK_FILL = "#0e2016";            // Central Park: dark green cutout inside Manhattan
const PARK_STROKE = "#1f4030";
const GRATICULE = "#8fa3c8";
const LABEL_FILL = "#6f82a3";
const ACCENT_CELL = "#7fb2d9";
const MUTED_CELL = "#3c4c66";
const WARM_MARKER = "#e8a04c";

/** Borough labels: small, muted, positioned over their mass (lon/lat/rot°). */
const BOROUGH_LABELS = [
  { text: "MANHATTAN", lon: -73.969, lat: 40.768, rot: -62 },
  { text: "BROOKLYN", lon: -73.953, lat: 40.636, rot: 0 },
  { text: "QUEENS", lon: -73.845, lat: 40.712, rot: 0 },
  { text: "THE BRONX", lon: -73.866, lat: 40.847, rot: 0 },
];

/** Central Park: the cutout quad inside Manhattan (SW→SE→NE→NW corners). */
const CENTRAL_PARK = [
  [-73.9819, 40.7681], [-73.9737, 40.7645], [-73.9491, 40.7969], [-73.9583, 40.8006],
];

// The two narrow rivers. Census county boundaries follow the MID-CHANNEL of
// the East/Harlem rivers, so both banks' polygons tile the water: without
// treatment the rivers would render as land with a seam. At this scale
// (≈0.6 px per 100 m) narrow rivers are cartographically drawn as channels
// anyway, so each river is re-carved as a water-coloured stroke along its
// real course, drawn over the land and under the data layer. Waypoints are
// the rivers' actual centerlines (Upper Bay mouth → the Harlem confluence,
// then up the Harlem to High Bridge).
const RIVERS = [
  {
    name: "East River",
    width: 3.6,
    points: [
      [-74.012, 40.697], [-73.993, 40.705], [-73.972, 40.713], [-73.960, 40.724],
      [-73.952, 40.737], [-73.945, 40.750], [-73.941, 40.760], [-73.936, 40.772],
      [-73.930, 40.785], [-73.924, 40.797], [-73.919, 40.810], [-73.915, 40.822],
      [-73.912, 40.833], [-73.914, 40.842],
    ],
  },
  {
    name: "Harlem River",
    width: 2.6,
    points: [
      [-73.914, 40.842], [-73.918, 40.850], [-73.920, 40.858], [-73.917, 40.866],
      [-73.912, 40.874], [-73.907, 40.884], [-73.904, 40.890],
    ],
  },
];

/** Ray-casting point-in-ring test on [lon, lat] pairs (viewBox units). */
function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const px = pxOf(xi);
    const py = pyOf(yi);
    const qx = pxOf(xj);
    const qy = pyOf(yj);
    if (py > y !== qy > y && x < ((qx - px) * (y - py)) / (qy - py) + px) {
      inside = !inside;
    }
  }
  return inside;
}

/** Point-in-shape: inside any of its rings. */
function pointInShape(x, y, shape) {
  for (const ring of shape.rings) if (pointInRing(x, y, ring)) return true;
  return false;
}

/** Movement below this (client px) counts as a click, not a drag. */
const DRAG_SLOP_PX = 4;

/** Distance from a box edge (client px) that grabs it for resizing. */
const EDGE_GRAB_PX = 6;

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
 * 2-D box-brush gesture — a deliberate near-copy of charts.js's attachBrush
 * (see the file header). pointerdown starts a rectangle; pointermove extends
 * it and live-commits through `onBrush`, frame-throttled to one write per
 * animation frame; pointerup finalizes. A press ON the existing box grabs it
 * via `hitTest` (move, or resize of one edge) — anything else is create-new.
 *
 * opts:
 * - posFromEvent(e) => {x, y} | null   clamped viewBox position
 * - select(a, b) => value              geo box for a (start, now) pair
 * - preview(value) => void             draw the band immediately
 * - onBrush(value)                     live commit
 * - onClick(pos)                       pointer gesture without drag movement
 * - onClear()                          double-click clears the dimension
 * - hitTest(e, pos) => hit | null      grab an existing selection
 * - dragHit(hit, start, now) => value  transform a grab-drag
 */
function attachBoxBrush(svg, opts) {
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
    const hit = hitTest === undefined ? null : hitTest(e, pos);
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, start: pos, moved: false, hit };
    e.preventDefault();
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
    preview(value);
    queued = value;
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
      onBrush(value); // synchronous final commit
    } else {
      onClick(start); // click without drag
    }
  };
  svg.addEventListener("pointerup", finish);
  svg.addEventListener("pointercancel", finish);
  svg.addEventListener("dblclick", () => onClear?.());
}

/**
 * The pickup map.
 *
 * @param opts.title            card title
 * @param opts.full             Int32Array[nx*ny] full-dataset density (fixed)
 * @param opts.filtered         Signal<Int32Array> filtered density (this
 *                               map's geo dimension excluded from its own
 *                               filter)
 * @param opts.selected         Signal<[minLat, maxLat, minLon, maxLon] | null>
 * @param opts.boroughSelected  Signal<readonly number[] | null> — the borough
 *                               filter, for polygon highlight state
 * @param opts.onBrush          (geoBox) => void — live drag-brush commit
 * @param opts.onToggleBorough  (id) => void — polygon/marker click
 * @param opts.onClear          () => void — double-click clears the geo box
 */
export function createGeoMap(opts) {
  const { title, full, filtered, selected, boroughSelected, onBrush, onToggleBorough, onClear } = opts;
  const cellW = W / GEO_GRID.nx;
  const cellH = H / GEO_GRID.ny;
  const cellMax = Math.max(1, ...full);

  // ----- build the static svg skeleton --------------------------------------
  // Sizing is inline from here (never external CSS): the svg is given an
  // explicit rendered height that keeps it within the dashboard's compact
  // chart rows (it must not inflate the grid), width follows the aspect, and
  // it centers in whatever slot it's mounted in — so the element box IS the
  // viewBox box (pointer coordinates map linearly from the element rect).
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
    preserveAspectRatio: "xMidYMid meet",
    class: "chart-svg map-svg",
    role: "img",
    "aria-label": title,
  });
  // Desktop: a taller strip (~270px of svg) so the base layer carries the
  // geography — the table row below is the grid's only flexible row, so the
  // extra height comes out of the table, keeping the layout one-viewport.
  // Stacked mobile cards get an even taller map.
  const mobileQ = window.matchMedia("(max-width: 900px)");
  const fitSvg = () => {
    svg.setAttribute("style", `display:block;margin-inline:auto;width:auto;height:${mobileQ.matches ? 320 : 270}px`);
  };
  fitSvg();
  mobileQ.addEventListener("change", fitSvg);

  // Water: a full-viewBox backdrop rect so every gap between the land
  // masses reads as water (Hudson, East River, Upper Bay, Jamaica Bay),
  // plus a faint dot pattern over it — the subtle "water texture" of the
  // reference. The defs/pattern live under a stable id; one instance only.
  const defs = svgEl("defs");
  const pattern = svgEl("pattern", {
    id: "water-dots", width: 7, height: 7, patternUnits: "userSpaceOnUse",
  });
  pattern.appendChild(svgEl("circle", {
    cx: 3.5, cy: 3.5, r: 0.5, fill: WATER_TEXTURE, "fill-opacity": 0.35,
  }));
  defs.appendChild(pattern);
  svg.appendChild(defs);
  svg.appendChild(svgEl("rect", {
    x: 0, y: 0, width: W, height: H,
    fill: WATER_FILL, stroke: "none",
  }));
  svg.appendChild(svgEl("rect", {
    x: 0, y: 0, width: W, height: H,
    fill: "url(#water-dots)", stroke: "none", "pointer-events": "none",
  }));

  // Faint graticule: two latitudes and two longitudes crossing the viewbox
  // at low opacity — map chrome under the land, like the reference.
  const gGraticule = svgEl("g", {
    stroke: GRATICULE,
    "stroke-opacity": 0.12,
    "stroke-width": 0.8,
    "pointer-events": "none",
  });
  for (const lat of [40.65, 40.85]) {
    const y = pyOf(lat);
    gGraticule.appendChild(svgEl("line", { x1: 0, y1: y.toFixed(1), x2: W, y2: y.toFixed(1) }));
  }
  for (const lon of [-73.95, -73.85]) {
    const x = pxOf(lon);
    gGraticule.appendChild(svgEl("line", { x1: x.toFixed(1), y1: 0, x2: x.toFixed(1), y2: H }));
  }
  svg.appendChild(gGraticule);

  // Borough outlines (near-black land, hairline stroke, click to toggle).
  // Staten Island (id -1) is shoreline only: no cursor, no hover, no toggle.
  const gShapes = svgEl("g");
  svg.appendChild(gShapes);
  const boroughPaths = [];
  for (const shape of BOROUGH_SHAPES) {
    const interactive = shape.id >= 0;
    const path = svgEl("path", {
      d: shapeD(shape),
      class: "map-borough",
      fill: LAND_FILL,
      stroke: LAND_STROKE,
      "stroke-width": LAND_STROKE_W,
      "stroke-linejoin": "round",
      style: `cursor:${interactive ? "pointer" : "default"};fill:${LAND_FILL};stroke:${LAND_STROKE};stroke-width:${LAND_STROKE_W}`,
    });
    path.dataset.borough = String(shape.id);
    if (interactive) {
      path.addEventListener("pointerenter", () => {
        if (path.dataset.on !== "1") path.style.fill = LAND_HOVER_FILL;
      });
      path.addEventListener("pointerleave", () => {
        if (path.dataset.on !== "1") path.style.fill = LAND_FILL;
      });
      boroughPaths.push(path);
    }
    gShapes.appendChild(path);
  }

  // The rivers: water-coloured channel strokes re-carved over the land so
  // the East River and Harlem River READ as water at this scale (see the
  // RIVERS note). Base layer — never intercepts pointers.
  const gRivers = svgEl("g", {
    fill: "none",
    stroke: WATER_FILL,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "pointer-events": "none",
  });
  for (const river of RIVERS) {
    const d = river.points
      .map(([lon, lat], i) => `${i === 0 ? "M" : "L"}${pxOf(lon).toFixed(1)},${pyOf(lat).toFixed(1)}`)
      .join("");
    gRivers.appendChild(svgEl("path", { d, "stroke-width": river.width }));
  }
  svg.appendChild(gRivers);

  // Central Park: a darker cutout inside Manhattan (the single most
  // recognizable feature). Pure base layer — never intercepts pointers.
  svg.appendChild(svgEl("path", {
    d: ringD(CENTRAL_PARK),
    class: "map-park",
    fill: PARK_FILL,
    stroke: PARK_STROKE,
    "stroke-width": 0.8,
    "pointer-events": "none",
  }));

  // Borough labels: small, muted, letter-spaced — base layer, above land
  // and park, below the data layer; never intercepts pointers.
  const gLabels = svgEl("g", {
    fill: LABEL_FILL,
    "font-family": "ui-monospace,SFMono-Regular,Menlo,monospace",
    "font-size": 8,
    "letter-spacing": "1.4",
    "text-anchor": "middle",
    "pointer-events": "none",
  });
  for (const l of BOROUGH_LABELS) {
    const attrs = { x: pxOf(l.lon).toFixed(1), y: pyOf(l.lat).toFixed(1) };
    if (l.rot) {
      attrs.transform = `rotate(${l.rot} ${attrs.x} ${attrs.y})`;
    }
    const t = svgEl("text", attrs);
    t.textContent = l.text;
    gLabels.appendChild(t);
  }
  svg.appendChild(gLabels);

  // Density cells: one circle per non-empty grid cell (created once; only
  // opacity is reactive). Row 0 is the northern edge. Two layers, the same
  // muted-vs-accent discipline as the bar charts: a static muted underlay of
  // the FULL density, and the reactive accent overlay on top.
  const gFullCells = svgEl("g");
  svg.appendChild(gFullCells);
  const gCells = svgEl("g");
  svg.appendChild(gCells);
  const cells = []; // { el, idx (density-array index), full }
  // Dots stay small enough that the base-layer silhouette leads the read.
  const r = 0.3 * Math.min(cellW, cellH);
  for (let row = 0; row < GEO_GRID.ny; row++) {
    for (let col = 0; col < GEO_GRID.nx; col++) {
      const c = row * GEO_GRID.nx + col;
      if (full[c] === 0) continue; // empty cells need no node at all
      const lon = GEO_GRID.lon0 + (col + 0.5) * (GEO_GRID.lon1 - GEO_GRID.lon0) / GEO_GRID.nx;
      const lat = GEO_GRID.lat1 - (row + 0.5) * (GEO_GRID.lat1 - GEO_GRID.lat0) / GEO_GRID.ny;
      const cx = pxOf(lon).toFixed(1);
      const cy = pyOf(lat).toFixed(1);
      const under = svgEl("circle", {
        cx, cy, r: r.toFixed(2), class: "map-cell-full",
        fill: MUTED_CELL,
        "fill-opacity": (0.12 + 0.5 * Math.sqrt(full[c] / cellMax)).toFixed(3),
      });
      gFullCells.appendChild(under);
      const circle = svgEl("circle", {
        cx,
        cy,
        r: r.toFixed(2),
        class: "map-cell",
        fill: ACCENT_CELL,
        "fill-opacity": "0",
      });
      gCells.appendChild(circle);
      cells.push({ el: circle, idx: c, full: full[c] });
    }
  }

  // Airport markers (point boroughs) on top of the density, warm accent.
  const gMarkers = svgEl("g");
  svg.appendChild(gMarkers);
  const markerDots = [];
  for (const m of AIRPORT_MARKERS) {
    const dot = svgEl("circle", {
      cx: pxOf(m.lon).toFixed(1),
      cy: pyOf(m.lat).toFixed(1),
      r: 3.4,
      class: "map-marker",
      fill: WARM_MARKER,
      style: `cursor:pointer;fill:${WARM_MARKER};stroke:#0b0e14;stroke-width:1`,
    });
    dot.dataset.borough = String(m.id);
    const label = svgEl("text", {
      x: (pxOf(m.lon) + 5).toFixed(1),
      y: (pyOf(m.lat) + 3).toFixed(1),
      class: "map-marker-label",
      style: "fill:#8b94a7;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px",
    });
    label.textContent = m.name;
    gMarkers.appendChild(dot);
    gMarkers.appendChild(label);
    markerDots.push(dot);
  }

  // Translucent brush band over the active geo box.
  const band = svgEl("rect", {
    class: "brush-band", x: 0, y: 0, width: 0, height: 0, visibility: "hidden",
    fill: "rgba(127,178,217,0.12)", stroke: "rgba(160,200,255,0.55)", "stroke-width": 1,
  });
  svg.appendChild(band);
  const renderBand = (sel) => {
    if (sel === null) {
      band.setAttribute("visibility", "hidden");
      return;
    }
    band.setAttribute("x", pxOf(sel[2]).toFixed(1));
    band.setAttribute("y", pyOf(sel[1]).toFixed(1));
    band.setAttribute("width", Math.max(0, pxOf(sel[3]) - pxOf(sel[2])).toFixed(1));
    band.setAttribute("height", Math.max(0, pyOf(sel[0]) - pyOf(sel[1])).toFixed(1));
    band.setAttribute("visibility", "visible");
  };

  // ----- reactive state ------------------------------------------------------
  const hoverSig = signal(null); // { lat, lon, cell } | null
  const totalFull = full.reduce((a, b) => a + b, 0);

  const body = html`
    <figure class="chart card chart-map">
      <figcaption>
        <h3>${title}</h3>
        <span class="chart-side">
          <span class="chart-range" data-range></span>
          <span class="chart-total" data-total></span>
        </span>
      </figcaption>
      <div class="chart-svg-slot" style="position:relative;flex:1 1 auto;min-height:120px;min-width:0;display:flex;align-items:center;justify-content:center"></div>
      <p class="chart-readout" data-readout></p>
    </figure>
  `;
  body.fragment.querySelector(".chart-svg-slot").appendChild(svg);

  const totalEl = body.fragment.querySelector("[data-total]");
  const readoutEl = body.fragment.querySelector("[data-readout]");
  const rangeEl = body.fragment.querySelector("[data-range]");

  const effects = () => {
    // Density overlay: opacity ∝ sqrt(filtered / full) per cell — the same
    // sqrt + muted-vs-accent discipline as the heatmap.
    effect(() => {
      const fc = filtered();
      let shown = 0;
      for (const cell of cells) {
        const shownHere = fc[cell.idx];
        shown += shownHere;
        const v = shownHere / cell.full;
        cell.el.setAttribute("fill-opacity", String(0.05 + 0.95 * Math.sqrt(Math.max(0, v))));
      }
      totalEl.textContent = `${fmt(shown)} / ${fmt(totalFull)}`;
    });
    // Active geo box + brush band + range label + borough highlight state.
    // Reads live during a drag: the brush writes the filter signal per
    // animation frame, so the band follows while the pointer moves.
    effect(() => {
      const sel = selected();
      renderBand(sel);
      rangeEl.textContent = sel === null ? "" : describeFilter("geo", sel, null);
      const bor = boroughSelected();
      const apply = (el, on) => {
        el.dataset.on = on ? "1" : "0";
        el.style.fill = on ? LAND_ON_FILL : (el.classList.contains("map-borough") ? LAND_FILL : WARM_MARKER);
        el.style.stroke = on ? "#ffffffcc" : (el.classList.contains("map-marker") ? "#0b0e14" : LAND_STROKE);
      };
      for (const path of boroughPaths) {
        const on = bor !== null && bor.includes(Number(path.dataset.borough));
        apply(path, on);
      }
      for (const dot of markerDots) {
        const on = bor !== null && bor.includes(Number(dot.dataset.borough));
        apply(dot, on);
      }
    });
    // Hover readout: coordinates under the pointer + that cell's counts.
    effect(() => {
      const fc = filtered();
      const h = hoverSig();
      if (h === null) {
        readoutEl.textContent = "";
      } else if (h.cell < 0) {
        readoutEl.textContent = `${h.lat.toFixed(3)}, ${h.lon.toFixed(3)} — outside the grid`;
      } else {
        readoutEl.textContent = `${h.lat.toFixed(3)}, ${h.lon.toFixed(3)} — ${fmt(fc[h.cell])} shown · ${fmt(full[h.cell])} total`;
      }
    });
  };

  // ----- pointer interaction --------------------------------------------------
  // The svg fills its slot but the viewBox letterboxes inside it (meet).
  // Client → viewBox conversion therefore has to subtract the letterbox
  // offset and divide by the uniform content scale, not the element size.
  const viewMetrics = () => {
    const rect = svg.getBoundingClientRect();
    const s = Math.min(rect.width / W, rect.height / H);
    return { rect, s, ox: (rect.width - W * s) / 2, oy: (rect.height - H * s) / 2 };
  };
  // Positions clamp to the map, so a drag that starts or ends outside just
  // pins to the edge, and the captured pointerup finalizes a release outside.
  const posFromEvent = (e) => {
    const { rect, s, ox, oy } = viewMetrics();
    if (rect.width === 0 || rect.height === 0 || s <= 0) return null;
    return {
      x: Math.max(0, Math.min(W, (e.clientX - rect.left - ox) / s)),
      y: Math.max(0, Math.min(H, (e.clientY - rect.top - oy) / s)),
      rect,
    };
  };

  // The geo box value for a dragged rectangle (either direction).
  const boxFromPos = (a, b) => [
    latAt(Math.max(a.y, b.y)), // minLat = the lower (southern) edge
    latAt(Math.min(a.y, b.y)), // maxLat = the upper (northern) edge
    lonAt(Math.min(a.x, b.x)),
    lonAt(Math.max(a.x, b.x)),
  ];

  // ----- manipulating an existing box: move / resize -------------------------
  // A press within EDGE_GRAB_PX (client px) of an edge grabs that edge; a
  // press inside the box grabs the whole thing for panning. All results are
  // clamped to the grid box and never invert.
  const hitTest = (e) => {
    const sel = selected();
    if (sel === null) return null;
    const { rect, s } = viewMetrics();
    if (!rect.width || !rect.height || s <= 0) return null;
    const p = posFromEvent(e);
    if (p === null) return null;
    const tolX = EDGE_GRAB_PX / s;
    const tolY = EDGE_GRAB_PX / s;
    const x0 = pxOf(sel[2]);
    const x1 = pxOf(sel[3]);
    const y0 = pyOf(sel[1]); // top = maxLat
    const y1 = pyOf(sel[0]); // bottom = minLat
    const inX = p.x >= x0 && p.x <= x1;
    const inY = p.y >= y0 && p.y <= y1;
    if (Math.abs(p.x - x0) <= tolX && inY) return { mode: "resize-lon-lo", base: sel };
    if (Math.abs(p.x - x1) <= tolX && inY) return { mode: "resize-lon-hi", base: sel };
    if (Math.abs(p.y - y0) <= tolY && inX) return { mode: "resize-lat-hi", base: sel };
    if (Math.abs(p.y - y1) <= tolY && inX) return { mode: "resize-lat-lo", base: sel };
    if (inX && inY) return { mode: "move", base: sel };
    return null;
  };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dragHit = (hit, startPos, pos) => {
    const dLon = lonAt(pos.x) - lonAt(startPos.x);
    // Screen y grows downward while latitude grows upward, so the latitude
    // delta is current minus start in LATITUDE space (an upward drag yields
    // a positive delta — the selection moves north, tracking the cursor).
    const dLat = latAt(pos.y) - latAt(startPos.y);
    const [minLat, maxLat, minLon, maxLon] = hit.base;
    switch (hit.mode) {
      case "move": {
        const spanLat = maxLat - minLat;
        const spanLon = maxLon - minLon;
        const nLo = clamp(minLat + dLat, GEO_GRID.lat0, GEO_GRID.lat1 - spanLat);
        const nW = clamp(minLon + dLon, GEO_GRID.lon0, GEO_GRID.lon1 - spanLon);
        return [nLo, nLo + spanLat, nW, nW + spanLon];
      }
      case "resize-lon-lo":
        return [minLat, maxLat, clamp(minLon + dLon, GEO_GRID.lon0, maxLon), maxLon];
      case "resize-lon-hi":
        return [minLat, maxLat, minLon, clamp(maxLon + dLon, minLon, GEO_GRID.lon1)];
      case "resize-lat-hi":
        return [minLat, clamp(maxLat + dLat, minLat, GEO_GRID.lat1), minLon, maxLon];
      default:
        return [clamp(minLat + dLat, GEO_GRID.lat0, maxLat), maxLat, minLon, maxLon];
    }
  };

  // Click (no drag): a borough polygon or airport marker toggles its borough;
  // anything else is ignored. Staten Island (id -1) is shoreline only.
  const clickShape = (pos) => {
    for (const shape of BOROUGH_SHAPES) {
      if (shape.id < 0) continue;
      if (pointInShape(pos.x, pos.y, shape)) {
        onToggleBorough(shape.id);
        return;
      }
    }
    for (const m of AIRPORT_MARKERS) {
      const dx = pos.x - pxOf(m.lon);
      const dy = pos.y - pyOf(m.lat);
      if (dx * dx + dy * dy <= 64) {
        onToggleBorough(m.id);
        return;
      }
    }
  };

  attachBoxBrush(svg, {
    posFromEvent,
    select: boxFromPos,
    preview: renderBand,
    onBrush,
    onClick: clickShape,
    onClear,
    hitTest,
    dragHit,
  });

  svg.addEventListener("pointermove", (e) => {
    const p = posFromEvent(e);
    if (p === null) return;
    const lat = latAt(p.y);
    const lon = lonAt(p.x);
    hoverSig.set({ lat, lon, cell: geoCellOf(lat, lon) });
  });
  svg.addEventListener("pointerleave", () => hoverSig.set(null));

  // Wrap the effects in a scope so the map disposes like the charts do.
  const scope = effectScope();
  scope.run(effects);
  return {
    fragment: body.fragment,
    dispose: () => {
      scope.dispose();
      body.dispose();
    },
  };
}