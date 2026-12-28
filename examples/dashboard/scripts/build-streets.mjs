/**
 * Build-time street-geometry generator.
 *
 *   node scripts/build-streets.mjs        # writes data/streets.js
 *
 * Fetches REAL road geometry ONCE, at build/dev time, simplifies it with
 * Douglas–Peucker to a committed segment budget, and writes the result as a
 * plain ES module (data/streets.js). The demo itself stays zero-dep and
 * zero-fetch at runtime — it only ever imports the committed module.
 *
 * Source (all three verified serving GeoJSON from this machine on 2026-12-28):
 *   US Census Bureau TIGERweb Transportation service, plain node fetch:
 *   https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer
 *     layer 2 "Primary Roads"        — interstates, highways, avenues
 *     layer 6 "Secondary Roads"      — 289k–144k scale city arterials
 *     layer 7 "Local Roads"          — queried for the MANHATTAN box only:
 *                                      the numbered cross-street grid is what
 *                                      makes the island read as Manhattan
 *   Each query: where=OBJECTID>0, geometry = lon/lat envelope,
 *   outSR=4326, f=geojson.
 *
 * Simplification: per-group global Douglas–Peucker epsilon (binary-searched
 * per group) so the committed SEGMENT count lands inside the per-class
 * budget. Straight streets (the whole Manhattan grid) survive simplification
 * at ~1 segment each; winding suburban shapes lose points first. Short
 * polylines (< 2 points after simplification) are dropped.
 */

const SERVICE =
  "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer";

/** [xmin, ymin, xmax, ymax] envelopes (WGS84). */
const NYC_BOX = [-74.06, 40.55, -73.72, 40.9];
const MANHATTAN_BOX = [-74.045, 40.68, -73.93, 40.88];

const QUERIES = [
  { layer: 2, name: "Primary Roads", box: NYC_BOX },
  { layer: 6, name: "Secondary Roads", box: NYC_BOX },
  { layer: 7, name: "Local Roads (Manhattan grid)", box: MANHATTAN_BOX },
];

/** Committed segment budgets per group (task: ~4–8k total).
 *  Note: Douglas–Peucker keeps every polyline's endpoints, so a group's
 *  floor is its polyline count — budgets must clear that floor. */
const BUDGETS = {
  "Primary Roads": 700,
  "Secondary Roads": 1100,
  "Local Roads (Manhattan grid)": 6100,
};

// ---------------------------------------------------------------------------
// Douglas–Peucker (iterative open polyline).
// ---------------------------------------------------------------------------

function perpDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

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

// ---------------------------------------------------------------------------
// fetch → simplify → emit
// ---------------------------------------------------------------------------

async function fetchLayer({ layer, name, box }) {
  const [xmin, ymin, xmax, ymax] = box;
  const geometry = encodeURIComponent(
    JSON.stringify({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 4326 } }),
  );
  const url =
    `${SERVICE}/${layer}/query?where=OBJECTID%3E0&geometry=${geometry}` +
    `&geometryType=esriGeometryEnvelope&inSR=4326&outFields=RTTYP` +
    `&outSR=4326&f=geojson`;
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const gj = await res.json();
  if (!gj.features) throw new Error(`${name}: unexpected response ${JSON.stringify(gj).slice(0, 160)}`);
  const lines = [];
  let rawSegments = 0;
  for (const f of gj.features) {
    const geom = f.geometry;
    if (!geom) continue;
    const parts = geom.type === "MultiLineString" ? geom.coordinates : [geom.coordinates];
    for (const part of parts) {
      rawSegments += part.length - 1;
      if (part.length >= 2) lines.push(part.map(([lon, lat]) => [lon, lat]));
    }
  }
  console.log(`  ${name}: ${gj.features.length} features → ${lines.length} polylines, ${rawSegments} raw segments`);
  return { lines, rawSegments, url };
}

/** Simplify a group to its segment budget; returns { lines, segments }. */
function simplifyToBudget(lines, budget) {
  const segmentsOf = (ls) => ls.reduce((s, l) => s + l.length - 1, 0);
  // Point count decreases with epsilon → binary-search the smallest fitting.
  let lo = 0;
  let hi = 0.2; // 0.2° ≈ 16km: nothing survives
  let best = [];
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const attempt = lines
      .map((l) => douglasPeucker(l, mid))
      .filter((l) => l.length >= 2);
    if (segmentsOf(attempt) <= budget) {
      best = attempt;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return { lines: best, segments: segmentsOf(best) };
}

const groups = [];
for (const q of QUERIES) {
  const { lines, rawSegments, url } = await fetchLayer(q);
  const budget = BUDGETS[q.name];
  const { lines: simple, segments } = simplifyToBudget(lines, budget);
  groups.push({ name: q.name, url, rawSegments, segments, lines: simple });
}

const fmt = (v) => Number(v.toFixed(5));
const emitLines = (lines) => {
  const out = [];
  for (const l of lines) {
    const flat = [];
    for (const [lon, lat] of l) flat.push(fmt(lon), fmt(lat));
    out.push(`    [${flat.join(", ")}],`);
  }
  return out.join("\n");
};

const totalSegments = groups.reduce((s, g) => s + g.segments, 0);
const totalRaw = groups.reduce((s, g) => s + g.rawSegments, 0);

const module = `/**
 * demo map — committed street geometry (BUILD-TIME, do not edit by hand).
 *
 * Generated by scripts/build-streets.mjs from US Census TIGERweb
 * Transportation (${totalRaw} raw segments → ${totalSegments} committed,
 * Douglas–Peucker, per-class budgets ${Object.values(BUDGETS).join(" + ")}).
 * Regenerate with \`node scripts/build-streets.mjs\`.
 *
 * Each line is a flat [lon, lat, lon, lat, …] polyline (WGS84). Classes:
 * primary (highways/avenues), secondary (city arterials), local (the
 * Manhattan cross-street grid).
 */

export const STREETS_SOURCE = ${JSON.stringify(SERVICE)};
export const STREET_SEGMENTS = ${JSON.stringify({
    raw: totalRaw,
    committed: totalSegments,
    byClass: Object.fromEntries(groups.map((g) => [g.name, { raw: g.rawSegments, committed: g.segments }])),
  })};

/** Source URLs per class, for the data README and provenance tests. */
export const STREET_QUERY_URLS = ${JSON.stringify(Object.fromEntries(groups.map((g) => [g.name, g.url])))};

export const STREETS_PRIMARY = [
${emitLines(groups[0].lines)}
];

export const STREETS_SECONDARY = [
${emitLines(groups[1].lines)}
];

export const STREETS_LOCAL = [
${emitLines(groups[2].lines)}
];
`;

const { writeFile } = await import("node:fs/promises");
await writeFile(new URL("../data/streets.js", import.meta.url), module);
console.log(
  `streets.js written: ${totalRaw} raw segments → ${totalSegments} committed ` +
    `(budget ${Object.values(BUDGETS).reduce((a, b) => a + b, 0)})`,
);
for (const g of groups) console.log(`  ${g.name}: ${g.segments} segments, ${g.lines.length} polylines`);