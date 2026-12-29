/**
 * Build-time zone-centroid generator.
 *
 *   node scripts/build-zone-centroids.mjs   # writes data/zone-centroids.json
 *
 * TLC trip records only carry a PULocationID / DOLocationID per trip — no
 * coordinates. The demo's map dimension needs a lat/lon per pickup, so this
 * script derives ONE representative point per TLC taxi zone: the centroid of
 * the zone's official polygon, from the NYC Taxi & Limousine Commission's
 * own published zone shapefile:
 *
 *   Source (verified reachable from this machine on 2026-12-28, linked from
 *   the TLC trip-record-data page as "Taxi Zone Shapefile"):
 *   https://d37ci6vzurychx.cloudfront.net/misc/taxi_zones.zip
 *   sha256 f6d711917bb4340f8f644d5366c51665489eb2d426dd1a4a55677721ae5adf17
 *   (1,022,574 bytes; ESRI shapefile, EPSG:2263 — NAD83 New York Long
 *   Island state plane, US survey feet)
 *
 * Pipeline: download the zip → unzip → DuckDB's spatial extension computes
 * ST_Centroid per polygon and ST_Transform to WGS84 (EPSG:4326) → commit
 * data/zone-centroids.json ({ LocationID: [lat, lon] }).
 *
 * The centroids are DERIVED (polygon centroids, not official TLC-published
 * points, and not trip locations) — provenance is documented in
 * data/README.md. The runtime demo only imports the committed JSON through
 * the committed trips.bin; nothing here ships to the browser.
 *
 * Tooling (build-time only, like scripts/build-real-data.ts):
 *   - the DuckDB CLI with the `spatial` extension: ~/.duckdb/cli/latest/duckdb
 *     (or $DUCKDB_BIN). First run: INSTALL spatial; LOAD spatial.
 *   - ZIP extraction is a minimal built-in reader (stored + deflate entries,
 *     node:zlib) — no `unzip` binary required.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

const SOURCE_URL = "https://d37ci6vzurychx.cloudfront.net/misc/taxi_zones.zip";
const SOURCE_SHA256 = "f6d711917bb4340f8f644d5366c51665489eb2d426dd1a4a55677721ae5adf17";
const SOURCE_BYTES = 1_022_574;

const OUT_PATH = join(ROOT, "data", "zone-centroids.json");
const CACHE_DIR = join(ROOT, "data", ".cache");
const ZIP_PATH = join(CACHE_DIR, "taxi_zones.zip");
const SHP_PATH = join(CACHE_DIR, "taxi_zones", "taxi_zones", "taxi_zones.shp");

function duckdbBin() {
  const candidates = [
    process.env.DUCKDB_BIN,
    join(homedir(), ".duckdb", "cli", "latest", "duckdb"),
    "duckdb",
  ].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  throw new Error("DuckDB CLI not found (set DUCKDB_BIN or install to ~/.duckdb/cli/latest/duckdb)");
}

/** duckdb runs with proxy env stripped: its httpfs cannot parse this
 *  machine's proxy URL format and we only read local files here. */
function duckdbEnv() {
  const env = { ...process.env };
  for (const k of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) {
    delete env[k];
  }
  return env;
}

async function ensureZip() {
  mkdirSync(CACHE_DIR, { recursive: true });
  if (existsSync(ZIP_PATH)) {
    const buf = readFileSync(ZIP_PATH);
    const sha = createHash("sha256").update(buf).digest("hex");
    if (sha === SOURCE_SHA256 && buf.byteLength === SOURCE_BYTES) return;
    rmSync(ZIP_PATH);
  }
  console.log(`fetching ${SOURCE_URL} …`);
  const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`taxi_zones.zip: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  if (sha !== SOURCE_SHA256) throw new Error(`taxi_zones.zip sha256 mismatch: ${sha}`);
  if (buf.byteLength !== SOURCE_BYTES) throw new Error(`taxi_zones.zip size ${buf.byteLength} != ${SOURCE_BYTES}`);
  writeFileSync(ZIP_PATH, buf);
}

/** Minimal ZIP reader: extracts every stored/deflate entry of `zipPath`
 *  into `destDir` via the central directory (no external tooling). */
function unzip(zipPath, destDir) {
  const zip = readFileSync(zipPath);
  // Locate the End Of Central Directory record (scan back for its signature).
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0 && i >= zip.length - 22 - 65_535; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a ZIP file (no EOCD)");
  const count = zip.readUInt16LE(eocd + 10);
  let off = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = zip.readUInt16LE(off + 10);
    const compSize = zip.readUInt32LE(off + 20);
    const nameLen = zip.readUInt16LE(off + 28);
    const extraLen = zip.readUInt16LE(off + 30);
    const commentLen = zip.readUInt16LE(off + 32);
    const localOff = zip.readUInt32LE(off + 42);
    const name = zip.toString("utf8", off + 46, off + 46 + nameLen);
    // Local header: skip its name/extra fields to reach the data.
    const lNameLen = zip.readUInt16LE(localOff + 26);
    const lExtraLen = zip.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = zip.subarray(dataStart, dataStart + compSize);
    if (!name.endsWith("/") && !name.includes("..")) {
      const out = join(destDir, name);
      mkdirSync(dirname(out), { recursive: true });
      if (method === 0) writeFileSync(out, data);
      else if (method === 8) writeFileSync(out, inflateRawSync(data));
      else throw new Error(`unsupported ZIP compression method ${method} for ${name}`);
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
}

function extractShapefile() {
  rmSync(join(CACHE_DIR, "taxi_zones"), { recursive: true, force: true });
  unzip(ZIP_PATH, join(CACHE_DIR, "taxi_zones"));
  if (!existsSync(SHP_PATH)) throw new Error(`expected ${SHP_PATH} after unzip`);
}

function extractCentroids(duckdb) {
  // geometry_always_xy=true: v2.0 default assumes CRS axis order (lat, lon)
  // for WGS84 targets; the shapefile and our output are always (x=lon, y=lat).
  const sql = `
    LOAD spatial;
    SET geometry_always_xy = true;
    COPY (
      SELECT "LocationID" AS id,
             round(ST_Y(ST_Transform(ST_Centroid(geom), 'EPSG:4326')), 6) AS lat,
             round(ST_X(ST_Transform(ST_Centroid(geom), 'EPSG:4326')), 6) AS lon
      FROM ST_Read('${SHP_PATH.replace(/'/g, "''")}')
      ORDER BY id
    ) TO '${join(CACHE_DIR, "centroids.csv").replace(/'/g, "''")}' (HEADER, DELIMITER ',');
  `;
  const r = spawnSync(duckdb, ["-unsigned", "-csv", "-c", sql], {
    encoding: "utf8",
    env: duckdbEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`duckdb failed: ${r.stderr}`);
  const rows = readFileSync(join(CACHE_DIR, "centroids.csv"), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));
  const centroids = {};
  for (const [id, lat, lon] of rows) {
    centroids[Number(id)] = [Number(lat), Number(lon)];
  }
  return centroids;
}

async function main() {
  const duckdb = duckdbBin();
  await ensureZip();
  extractShapefile();
  const centroids = extractCentroids(duckdb);
  const n = Object.keys(centroids).length;
  if (n !== 263) throw new Error(`expected 263 zone polygons, got ${n}`);
  // Sanity: the three landmark zones must land where geography says.
  const near = (id, lat, lon) =>
    Math.abs(centroids[id][0] - lat) < 0.05 && Math.abs(centroids[id][1] - lon) < 0.05;
  if (!near(132, 40.647, -73.787)) throw new Error("zone 132 (JFK Airport) centroid is wrong");
  if (!near(138, 40.774, -73.874)) throw new Error("zone 138 (LaGuardia Airport) centroid is wrong");
  const artifact = {
    source: SOURCE_URL,
    sha256: SOURCE_SHA256,
    accessed: "2026-12-28",
    note: "Polygon centroids (ST_Centroid) of the official TLC taxi-zone shapefile, reprojected to WGS84. Derived representative points — NOT official TLC coordinates and NOT trip locations.",
    centroids,
  };
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(artifact, null, 2) + "\n");
  console.log(`wrote ${OUT_PATH} (${n} zone centroids)`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});