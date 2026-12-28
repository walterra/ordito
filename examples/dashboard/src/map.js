/**
 * ordito dashboard — the crossfiltering pickup map. Hand-rolled SVG, zero
 * deps: stylized borough outlines (small embedded coordinate tables, ~12–22
 * hand-simplified points each — stylized, not survey-grade) plus pickup
 * density binned on a 40×40 lon/lat grid (GEO_GRID in filters.js).
 *
 * Presentation follows the charts' muted-vs-accent discipline: every grid
 * cell is an accent circle whose opacity scales with sqrt(filtered count /
 * full count) for that cell, so brushing the box visibly drains the cells
 * inside it while everything outside stays lit. The map draws its own
 * dimension unfiltered-by-itself (the app feeds it `exclude: "geo"` counts),
 * and every OTHER dimension's filter reshapes the density live.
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

/**
 * Hand-simplified borough outlines (degrees, WGS84), stylized at ~1–2km
 * granularity — not survey-grade, but the coastline RELATIONSHIPS are the
 * real ones: Manhattan is a long thin NW–SE island up the middle (Hudson
 * west, East River east), Brooklyn sits SE across the East River, Queens
 * fills the east with Jamaica Bay notched into its south shore and the
 * Rockaway peninsula jutting WSW, and the Bronx wraps the north around the
 * Harlem River. Upper New York Bay opens south of Manhattan between the
 * two banks.
 */
const BOROUGH_SHAPES = [
  {
    id: 0,
    name: "Manhattan",
    // Battery → Inwood: west bank up the Hudson, tip, east bank (Harlem
    // River + East River) back down. ~2–3km wide along its spine.
    points: [
      [-74.016, 40.702], [-74.018, 40.714], [-74.013, 40.727], [-74.01, 40.741],
      [-73.999, 40.753], [-73.99, 40.764], [-73.98, 40.776], [-73.972, 40.787],
      [-73.967, 40.799], [-73.96, 40.811], [-73.951, 40.824], [-73.944, 40.837],
      [-73.939, 40.85], [-73.935, 40.862], [-73.931, 40.873], [-73.92, 40.87],
      [-73.924, 40.857], [-73.928, 40.844], [-73.934, 40.83], [-73.937, 40.816],
      [-73.939, 40.802], [-73.945, 40.789], [-73.95, 40.777], [-73.956, 40.765],
      [-73.964, 40.751], [-73.973, 40.737], [-73.983, 40.723], [-73.994, 40.71],
      [-74.006, 40.703],
    ],
  },
  {
    id: 3,
    name: "Bronx",
    // South shore on the East River, Bronx River border with Queens to the
    // east, Westchester line north, and the Harlem River cutting SE down its
    // west bank (hugging Manhattan's east bank with the river between).
    points: [
      [-73.93, 40.806], [-73.918, 40.8], [-73.905, 40.798], [-73.892, 40.794],
      [-73.882, 40.792], [-73.872, 40.79], [-73.862, 40.792], [-73.855, 40.8],
      [-73.852, 40.808], [-73.849, 40.818], [-73.848, 40.828], [-73.85, 40.838],
      [-73.852, 40.846], [-73.858, 40.854], [-73.868, 40.862], [-73.876, 40.868],
      [-73.885, 40.872], [-73.895, 40.878], [-73.906, 40.884], [-73.916, 40.884],
      [-73.926, 40.882], [-73.921, 40.874], [-73.918, 40.866], [-73.915, 40.858],
      [-73.914, 40.85], [-73.915, 40.842], [-73.916, 40.834], [-73.919, 40.827],
      [-73.924, 40.82], [-73.928, 40.813],
    ],
  },
  {
    id: 1,
    name: "Brooklyn",
    // Greenpoint across from Manhattan's spine, north shore down the East
    // River, Upper New York Bay + Hudson on the west, Coney → Sheepshead →
    // Breezy-style south shore, Queens border up the east side.
    points: [
      [-73.955, 40.74], [-73.966, 40.734], [-73.978, 40.724], [-73.986, 40.713],
      [-73.992, 40.702], [-74.0, 40.695], [-74.008, 40.686], [-74.015, 40.677],
      [-74.023, 40.667], [-74.032, 40.658], [-74.04, 40.648], [-74.045, 40.638],
      [-74.044, 40.626], [-74.04, 40.615], [-74.035, 40.605], [-74.028, 40.595],
      [-74.017, 40.585], [-74.005, 40.578], [-73.993, 40.573], [-73.982, 40.57],
      [-73.968, 40.571], [-73.955, 40.573], [-73.942, 40.575], [-73.93, 40.578],
      [-73.92, 40.585], [-73.912, 40.592], [-73.903, 40.597], [-73.895, 40.602],
      [-73.892, 40.609], [-73.889, 40.615], [-73.878, 40.627], [-73.869, 40.638],
      [-73.866, 40.65], [-73.864, 40.662], [-73.869, 40.675], [-73.876, 40.687],
      [-73.886, 40.696], [-73.897, 40.703], [-73.907, 40.712], [-73.917, 40.722],
      [-73.925, 40.733], [-73.932, 40.745],
    ],
  },
  {
    id: 2,
    name: "Queens",
    // Mainland: Astoria/College Point on the East River, Long Island Sound
    // line north, Nassau border east, then the south shore with Jamaica Bay
    // notched in (Howard Beach dip) and the Brooklyn border up the west side.
    points: [
      [-73.936, 40.766], [-73.928, 40.78], [-73.9, 40.788], [-73.86, 40.795],
      [-73.82, 40.792], [-73.78, 40.788], [-73.75, 40.78], [-73.735, 40.762],
      [-73.74, 40.73], [-73.742, 40.7], [-73.752, 40.66], [-73.756, 40.625],
      [-73.755, 40.6], [-73.775, 40.615], [-73.8, 40.622], [-73.825, 40.63],
      [-73.845, 40.622], [-73.868, 40.616], [-73.881, 40.615], [-73.861, 40.638],
      [-73.856, 40.662], [-73.868, 40.687], [-73.889, 40.703], [-73.909, 40.722],
      [-73.924, 40.745],
    ],
  },
  {
    id: 2,
    name: "Rockaways",
    // The Rockaway peninsula: a thin Atlantic sandbar WSW of the inlet,
    // separated from the Queens mainland by Jamaica Bay water.
    points: [
      [-73.762, 40.585], [-73.79, 40.578], [-73.84, 40.577], [-73.88, 40.583],
      [-73.915, 40.594], [-73.925, 40.6], [-73.905, 40.601], [-73.87, 40.594],
      [-73.83, 40.588], [-73.79, 40.588],
    ],
  },
];

/** Airport markers: point boroughs rendered as labeled dots. */
const AIRPORT_MARKERS = [
  { id: 4, name: "JFK", lat: 40.644, lon: -73.782 },
  { id: 5, name: "LGA", lat: 40.775, lon: -73.872 },
];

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
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "chart-svg map-svg",
    role: "img",
    "aria-label": title,
  });

  // Water backdrop + borough outlines (subtle fill, click to toggle).
  const gShapes = svgEl("g");
  svg.appendChild(gShapes);
  const boroughPaths = [];
  for (const shape of BOROUGH_SHAPES) {
    const path = svgEl("path", { d: pointsD(shape.points), class: "map-borough" });
    path.dataset.borough = String(shape.id);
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
  const r = 0.34 * Math.min(cellW, cellH);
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
        "fill-opacity": (0.12 + 0.5 * Math.sqrt(full[c] / cellMax)).toFixed(3),
      });
      gFullCells.appendChild(under);
      const circle = svgEl("circle", {
        cx,
        cy,
        r: r.toFixed(2),
        class: "map-cell",
        "fill-opacity": "0",
      });
      gCells.appendChild(circle);
      cells.push({ el: circle, idx: c, full: full[c] });
    }
  }

  // Airport markers (point boroughs) on top of the density.
  const gMarkers = svgEl("g");
  svg.appendChild(gMarkers);
  const markerDots = [];
  for (const m of AIRPORT_MARKERS) {
    const dot = svgEl("circle", {
      cx: pxOf(m.lon).toFixed(1),
      cy: pyOf(m.lat).toFixed(1),
      r: 3.4,
      class: "map-marker",
    });
    dot.dataset.borough = String(m.id);
    const label = svgEl("text", {
      x: (pxOf(m.lon) + 5).toFixed(1),
      y: (pyOf(m.lat) + 3).toFixed(1),
      class: "map-marker-label",
    });
    label.textContent = m.name;
    gMarkers.appendChild(dot);
    gMarkers.appendChild(label);
    markerDots.push(dot);
  }

  // Translucent brush band over the active geo box.
  const band = svgEl("rect", {
    class: "brush-band", x: 0, y: 0, width: 0, height: 0, visibility: "hidden",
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
      <div class="chart-svg-slot"></div>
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
      for (const path of boroughPaths) {
        path.classList.toggle("map-borough-on", bor !== null && bor.includes(Number(path.dataset.borough)));
      }
      for (const dot of markerDots) {
        dot.classList.toggle("map-borough-on", bor !== null && bor.includes(Number(dot.dataset.borough)));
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
  // Positions clamp to the map, so a drag that starts or ends outside just
  // pins to the edge, and the captured pointerup finalizes a release outside.
  const posFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: Math.max(0, Math.min(W, ((e.clientX - rect.left) * W) / rect.width)),
      y: Math.max(0, Math.min(H, ((e.clientY - rect.top) * H) / rect.height)),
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
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const p = posFromEvent(e);
    if (p === null) return null;
    const kx = W / rect.width;
    const ky = H / rect.height;
    const tolX = EDGE_GRAB_PX * kx;
    const tolY = EDGE_GRAB_PX * ky;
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