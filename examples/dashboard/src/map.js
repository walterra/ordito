/**
 * ordito dashboard — the crossfiltering pickup map. Hand-rolled SVG, zero
 * deps: a stylized-but-structurally-true NYC base layer (hand-embedded
 * coastline tables, no runtime fetch) plus pickup density binned on a 40×40
 * lon/lat grid (GEO_GRID in filters.js).
 *
 * The base layer draws the five borough masses so the silhouette reads as
 * NYC at a glance: Manhattan is a long thin NW–SE island (Hudson on its
 * west, East River + Upper New York Bay on its east/south); the Bronx hugs
 * the north bank of the Harlem River gap; Brooklyn is the wide flat-bottom
 * mass across from the Lower East Side; Queens is the big eastern landfall
 * with Jamaica Bay notched into its south shore and the Rockaways as a
 * thin peninsula jutting along it. All water between the masses is real
 * water — the polygons are disjoint and every channel/bay gap is wide
 * enough to read at this scale.
 *
 * Presentation: land is near-black with a hairline lighter stroke; water is
 * the slightly bluer backdrop behind it (a full-viewBox rect), so the
 * rivers and bays READ as water. All base-layer styling is inline/attribute
 * based from this file (no external CSS dependence). Density cells stay
 * accent circles whose opacity scales with sqrt(filtered count / full count),
 * airport markers keep their warm accent.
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

/** "lon,lat lon,lat …" polygon path from [lon, lat] pairs. */
function pointsD(points) {
  return points
    .map(([lon, lat], i) => `${i === 0 ? "M" : "L"}${pxOf(lon).toFixed(1)},${pyOf(lat).toFixed(1)}`)
    .join("") + "Z";
}

// ---------------------------------------------------------------------------
// Borough outlines (degrees, WGS84). Stylized at ~1–2km granularity — not
// survey-grade — but every structural feature is real and disjoint, so the
// silhouette reads as NYC:
//
//   Manhattan: the thin island, Battery (40.70,-74.01) to the Inwood tip
//   (40.884,-73.914), ~21km long, tapering 0.8km → 2.5km wide.
//   Bronx: mainland north of the East River; its SW bank runs parallel to
//   Manhattan's NE bank across a ~600m Harlem River gap that stays visible
//   all the way up to the tip.
//   Brooklyn: wide mass SW of the East River with the flat south shore
//   (Brighton → Coney Island) and the Hudson/Upper Bay on its west.
//   Queens: the big eastern landfall; Astoria faces the Upper East Side
//   across the widening East River, its south shore carries Jamaica Bay
//   (narrowing toward its inlet at the SE), and the Rockaways are a thin
//   ~1km peninsula south of the bay.
//   Water gaps are ≥ ~5 viewBox px everywhere land approaches land, so the
//   rivers and bays always render as water, never as merged blobs.
// ---------------------------------------------------------------------------

const BOROUGH_SHAPES = [
  {
    id: 0,
    name: "Manhattan",
    // Battery → Inwood tip → back down the east bank. West bank up the
    // Hudson, thin rounded tip, east bank (Harlem River + East River) south.
    points: [
      [-74.016, 40.701], [-74.011, 40.713], [-74.009, 40.727], [-74.008, 40.742],
      [-74.004, 40.755], [-73.995, 40.766], [-73.986, 40.778], [-73.976, 40.789],
      [-73.968, 40.800], [-73.959, 40.812], [-73.952, 40.824], [-73.945, 40.836],
      [-73.939, 40.848], [-73.934, 40.859], [-73.928, 40.870], [-73.921, 40.880],
      [-73.914, 40.884], // the Inwood tip
      [-73.918, 40.874], [-73.924, 40.862], [-73.929, 40.850], [-73.934, 40.838],
      [-73.938, 40.826], [-73.941, 40.814], [-73.943, 40.802], [-73.948, 40.790],
      [-73.953, 40.778], [-73.958, 40.766], [-73.963, 40.754], [-73.969, 40.742],
      [-73.976, 40.730], [-73.982, 40.719], [-73.990, 40.711], [-73.998, 40.705],
      [-74.005, 40.699], [-74.010, 40.698],
    ],
  },
  {
    id: 3,
    name: "Bronx",
    // SW tip at the East River head of the Harlem gap, then up the west
    // bank parallel to Manhattan's east bank (the ~600m gap between them is
    // the Harlem River), along the top of the box (Westchester beyond),
    // down the Bronx River border with Queens, and west along the South
    // Bronx waterfront.
    points: [
      [-73.935, 40.800], [-73.933, 40.813], [-73.929, 40.826], [-73.925, 40.838],
      [-73.920, 40.850], [-73.915, 40.862], [-73.910, 40.874], [-73.907, 40.885],
      [-73.906, 40.890], [-73.880, 40.890], [-73.872, 40.890],
      [-73.867, 40.872], [-73.863, 40.858], [-73.860, 40.844], [-73.859, 40.830],
      [-73.861, 40.816], [-73.865, 40.804],
      [-73.868, 40.798], [-73.878, 40.793], [-73.890, 40.790], [-73.902, 40.789],
      [-73.914, 40.792], [-73.926, 40.796],
    ],
  },
  {
    id: 1,
    name: "Brooklyn",
    // Greenpoint tip at the top, east border down (a broad creek/channel
    // gap keeps it visually separate from Queens), the flat south shore
    // westward past Brighton to Coney Island, then the Hudson/Upper Bay
    // bank north back to the Brooklyn Bridge shoreline and Greenpoint.
    points: [
      [-73.963, 40.737], // Greenpoint tip
      [-73.955, 40.724], [-73.945, 40.708], [-73.934, 40.692], [-73.924, 40.676],
      [-73.913, 40.660], [-73.901, 40.644], [-73.889, 40.628], [-73.879, 40.612],
      [-73.873, 40.598], [-73.880, 40.590], [-73.892, 40.586],
      // south shore, westward:
      [-73.910, 40.582], [-73.930, 40.578], [-73.950, 40.576], [-73.970, 40.574],
      [-73.990, 40.574], [-74.008, 40.573], // Coney Island
      // west bank northward (Lower / Upper New York Bay):
      [-74.016, 40.577], [-74.028, 40.592], [-74.036, 40.608], [-74.043, 40.626],
      [-74.045, 40.642], [-74.042, 40.656], [-74.036, 40.666], [-74.026, 40.673],
      [-74.018, 40.679], // Red Hook
      [-74.012, 40.688], [-74.005, 40.695], [-73.997, 40.701], [-73.986, 40.709],
      [-73.978, 40.717], [-73.970, 40.726], [-73.964, 40.733],
    ],
  },
  {
    id: 2,
    name: "Queens",
    // The big eastern mainland: Astoria across from the Upper East Side,
    // the Long Island Sound coast east (LGA sits just inland), the Nassau
    // border straight down the right edge, then the Atlantic coast curving
    // SW into Jamaica Bay — whose shore narrows toward the inlet at the SE —
    // and the west border back up to Astoria with a visible creek gap from
    // Brooklyn.
    points: [
      [-73.925, 40.766], // Astoria
      [-73.905, 40.775], [-73.885, 40.780], [-73.865, 40.783], [-73.845, 40.788],
      [-73.825, 40.782], [-73.805, 40.786], [-73.790, 40.780], [-73.772, 40.775],
      [-73.758, 40.768], // Little Neck
      [-73.742, 40.750], [-73.744, 40.710], [-73.748, 40.670], [-73.750, 40.645],
      [-73.756, 40.628], [-73.762, 40.612], [-73.768, 40.600], // Atlantic coast
      [-73.778, 40.592], // inlet corner of Jamaica Bay
      [-73.792, 40.596], [-73.815, 40.603], [-73.832, 40.608], [-73.848, 40.613],
      [-73.860, 40.618], [-73.872, 40.632], [-73.878, 40.648], // Howard Beach
      [-73.886, 40.664], [-73.893, 40.680], [-73.899, 40.698], [-73.907, 40.714],
      [-73.913, 40.730], [-73.919, 40.746],
    ],
  },
  {
    id: 2,
    name: "Rockaways",
    // The Rockaway peninsula: a thin ~1km sandbar along the south shore,
    // south of Jamaica Bay, tip curving SE at the inlet. Same borough id —
    // clicking it filters Queens.
    points: [
      [-73.888, 40.579],
      [-73.862, 40.573], [-73.836, 40.571], [-73.812, 40.572], [-73.792, 40.575],
      [-73.777, 40.579], // the tip
      [-73.784, 40.583], [-73.800, 40.586], [-73.820, 40.587], [-73.842, 40.586],
      [-73.862, 40.584], [-73.878, 40.581],
    ],
  },
];

/** Airport markers: point boroughs rendered as labeled dots. */
const AIRPORT_MARKERS = [
  { id: 4, name: "JFK", lat: 40.644, lon: -73.782 },
  { id: 5, name: "LGA", lat: 40.775, lon: -73.872 },
];

// Base-layer palette (inline-styled from here, never from external CSS):
// near-black land on a clearly bluer water backdrop, hairline lighter
// strokes so every shoreline reads — tuned so the silhouettes survive even
// when the panel shrinks the map to thumbnail size; warm accent survives on
// the markers.
const LAND_FILL = "#05070d";
const LAND_HOVER_FILL = "#12192a";
const LAND_STROKE = "#5a6f96";
const LAND_STROKE_W = 1;
const LAND_ON_FILL = "#24344f";
const WATER_FILL = "#182440";
const ACCENT_CELL = "#7fb2d9";
const MUTED_CELL = "#3c4c66";
const WARM_MARKER = "#e8a04c";

/** Ray-casting point-in-polygon test on [lon, lat] pairs. */
function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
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
  // masses reads as water (Hudson, East River, Upper Bay, Jamaica Bay).
  svg.appendChild(svgEl("rect", {
    x: 0, y: 0, width: W, height: H,
    fill: WATER_FILL, stroke: "none",
  }));

  // Borough outlines (near-black land, hairline stroke, click to toggle).
  const gShapes = svgEl("g");
  svg.appendChild(gShapes);
  const boroughPaths = [];
  for (const shape of BOROUGH_SHAPES) {
    const path = svgEl("path", {
      d: pointsD(shape.points),
      class: "map-borough",
      fill: LAND_FILL,
      stroke: LAND_STROKE,
      "stroke-width": LAND_STROKE_W,
      "stroke-linejoin": "round",
      style: `cursor:pointer;fill:${LAND_FILL};stroke:${LAND_STROKE};stroke-width:${LAND_STROKE_W}`,
    });
    path.dataset.borough = String(shape.id);
    path.addEventListener("pointerenter", () => {
      if (path.dataset.on !== "1") path.style.fill = LAND_HOVER_FILL;
    });
    path.addEventListener("pointerleave", () => {
      if (path.dataset.on !== "1") path.style.fill = LAND_FILL;
    });
    gShapes.appendChild(path);
    boroughPaths.push(path);
  }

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
  // anything else is ignored.
  const clickShape = (pos) => {
    for (const shape of BOROUGH_SHAPES) {
      if (pointInPolygon(pos.x, pos.y, shape.points)) {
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