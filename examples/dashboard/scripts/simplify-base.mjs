/**
 * Build-time base-layer geometry generator.
 *
 *   node scripts/simplify-base.mjs        # writes data/base-layer.js
 *
 * Fetches REAL borough-boundary geometry ONCE, at build/dev time, simplifies
 * it with Douglas–Peucker to a committed point budget, and writes the result
 * as a plain ES module (data/base-layer.js). The demo itself stays
 * zero-dep and zero-fetch at runtime — it only ever imports the committed
 * module.
 *
 * Source (verified serving GeoJSON from this machine on the run below):
 *   US Census Bureau TIGERweb cartographic county layer, plain node fetch:
 *   https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query
 *     ?where=GEOID IN ('36047','36081','36005','36061','36085')
 *     &outFields=GEOID,NAME&outSR=4326&f=geojson
 * NYC's five boroughs ARE counties: New York (Manhattan), Kings (Brooklyn),
 * Queens, Bronx and Richmond (Staten Island) — each polygon's coastline IS
 * real shoreline (the boroughs are islands/peninsulas), down to the
 * Rockaway spit and the Upper/Below-East-Series of the East River.
 *
 * Borough ids match filters.js BOROUGHS: Manhattan 0, Brooklyn 1, Queens 2,
 * Bronx 3 (JFK 4 / LGA 5 are point markers, no polygon). Staten Island has
 * no filter slot (it sits almost entirely west of the map's lon box); it is
 * emitted with id -1 so the shoreline sliver in the corner renders, and the
 * app skips it for click-toggling and highlighting.
 *
 * Simplification: one global Douglas–Peucker epsilon (binary-searched) so
 * the total across all rings lands within the point budget — coastline
 * detail at the map's rendered size, small enough to read as a module.
 */

const SOURCE_URL =
  "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query" +
  "?where=GEOID+IN+(%2736047%27,%2736081%27,%2736005%27,%2736061%27,%2736085%27)" +
  "&outFields=GEOID,NAME&outSR=4326&f=geojson";

/** GEOID → { borough id (filters.js BOROUGHS), display name }. */
const GEOID_MAP = {
  "36061": { id: 0, name: "Manhattan" },
  "36047": { id: 1, name: "Brooklyn" },
  "36081": { id: 2, name: "Queens" },
  "36005": { id: 3, name: "Bronx" },
  "36085": { id: -1, name: "Staten Island" }, // outside the filter slots: shoreline sliver only
};

/** Total point budget across all rings (task: ~1500–3000). */
const POINT_BUDGET = 2400;

// ---------------------------------------------------------------------------
// Douglas–Peucker (iterative, no recursion-depth risk on long coastlines).
// ---------------------------------------------------------------------------

/** Perpendicular distance of p from segment a→b (degree space). */
function perpDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Douglas–Peucker on an open polyline. Rings are closed shapes: the caller
 * passes the ring points with the closure implied (the renderer appends Z),
 * so we split at the point farthest from points[0] to keep the seam out of
 * the error budget, then DP both halves and rejoin.
 */
function douglasPeucker(points, eps) {
  const n = points.length;
  if (n < 3 || eps <= 0) return points;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let maxD = -1;
    let maxK = -1;
    for (let k = i + 1; k < j; k++) {
      const d = perpDistance(points[k], points[i], points[j]);
      if (d > maxD) {
        maxD = d;
        maxK = k;
      }
    }
    if (maxD > eps && maxK > 0) {
      keep[maxK] = 1;
      stack.push([i, maxK], [maxK, j]);
    }
  }
  const out = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(points[k]);
  return out;
}

/** DP a closed ring: split at the seam farthest from the first point. */
function simplifyRing(ring, eps) {
  const n = ring.length;
  if (n < 4 || eps <= 0) return ring;
  let seam = 0;
  let seamD = -1;
  for (let k = 1; k < n - 1; k++) {
    const d = Math.abs(ring[k][0] - ring[0][0]) + Math.abs(ring[k][1] - ring[0][1]);
    if (d > seamD) {
      seamD = d;
      seam = k;
    }
  }
  const a = douglasPeucker(ring.slice(0, seam + 1), eps);
  const b = douglasPeucker([ring[n - 1], ...ring.slice(seam, n - 1)], eps);
  // b starts with the seam point (shared) and ends with the first point
  // (shared): drop both from the tail join.
  return [...a, ...b.slice(1, b.length - 1)];
}

/** Simplify every ring of every feature with one epsilon; total point count. */
function simplifyAll(features, eps) {
  let total = 0;
  const out = [];
  for (const f of features) {
    const rings = f.rings.map((r) => simplifyRing(r, eps));
    total += rings.reduce((s, r) => s + r.length, 0);
    out.push({ ...f, rings });
  }
  return { out, total };
}

// ---------------------------------------------------------------------------
// fetch → simplify → emit
// ---------------------------------------------------------------------------

const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`source fetch failed: HTTP ${res.status}`);
const gj = await res.json();

const features = [];
let rawTotal = 0;
for (const f of gj.features) {
  const meta = GEOID_MAP[f.properties.GEOID];
  if (!meta) continue;
  const polys =
    f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates];
  const rings = polys.flatMap((poly) => poly.map((ring) => ring.map(([lon, lat]) => [lon, lat])));
  rawTotal += rings.reduce((s, r) => s + r.length, 0);
  features.push({ id: meta.id, name: meta.name, rings });
}
if (features.length !== 5) {
  throw new Error(`expected 5 borough features, got ${features.length}`);
}

// Binary-search one global epsilon so the total lands just under budget.
// Point count decreases with epsilon, so the smallest fitting epsilon keeps
// the most detail: "fits" pushes the upper bound DOWN, not up.
let hi = 0.05; // 0.05° ≈ 4km — everything gone by here
let lo = 0;
let best = null;
for (let i = 0; i < 40; i++) {
  const mid = (lo + hi) / 2;
  const attempt = simplifyAll(features, mid);
  if (attempt.total <= POINT_BUDGET) {
    best = attempt;
    hi = mid;
  } else {
    lo = mid;
  }
}
if (best === null) best = simplifyAll(features, hi); // fallback (never hit in practice)

const { out, total } = best;

// Round to 5 decimals (~1cm — far past anything the 270px map can show) so
// the committed module stays small and readable.
const fmt = (v) => Number(v.toFixed(5));
const lines = [];
for (const f of out) {
  lines.push(`  {`);
  lines.push(`    id: ${f.id}, name: ${JSON.stringify(f.name)}, rings: [`);
  for (const r of f.rings) {
    lines.push(`      [`);
    for (let i = 0; i < r.length; i += 8) {
      lines.push(`        ${r.slice(i, i + 8).map(([lo2, la]) => `[${fmt(lo2)}, ${fmt(la)}]`).join(", ")},`);
    }
    lines.push(`      ],`);
  }
  lines.push(`    ],`);
  lines.push(`  },`);
}

const module = `/**
 * demo map — committed base-layer geometry (BUILD-TIME, do not edit by hand).
 *
 * Generated by scripts/simplify-base.mjs from real census county boundaries:
 *
 *   ${SOURCE_URL}
 *
 * US Census cartographic boundaries, WGS84; NYC boroughs-as-counties
 * (New York/Kings/Queens/Bronx/Richmond). Douglas–Peucker-simplified with one
 * global epsilon to ${total} points (raw source: ${rawTotal}). Staten Island
 * (id -1) has no filter slot — it renders as shoreline only. Regenerate with
 * \`node scripts/simplify-base.mjs\`.
 */

/** Provenance: source URL + point counts, for the data README and tests. */
export const BASE_LAYER_SOURCE = ${JSON.stringify(SOURCE_URL)};
export const BASE_LAYER_POINTS = ${JSON.stringify({ raw: rawTotal, committed: total })};

/**
 * Borough masses, [lon, lat] rings. Ids: Manhattan 0, Brooklyn 1, Queens 2,
 * Bronx 3, Staten Island -1 (decorative). Multi-ring shapes are disjoint
 * land masses (islands), never holes.
 */
export const BOROUGH_SHAPES = [
${lines.join("\n")}
];
`;

await import("node:fs/promises").then(({ writeFile }) =>
  writeFile(new URL("../data/base-layer.js", import.meta.url), module),
);
console.log(
  `base-layer.js written: ${rawTotal} raw points → ${total} committed (budget ${POINT_BUDGET})`,
);
for (const f of out) {
  const n = f.rings.reduce((s, r) => s + r.length, 0);
  console.log(`  ${f.name} (id ${f.id}): ${f.rings.length} ring(s), ${n} pts`);
}