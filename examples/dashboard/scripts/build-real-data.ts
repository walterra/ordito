/**
 * Real-data builder for the ordito dashboard demo: REAL NYC TLC yellow-taxi
 * trip records → data/trips.bin (the same ordito IPC buffer the synthetic
 * generator produces; the browser app is unchanged).
 *
 *   node scripts/build-real-data.ts   # deterministic: byte-identical output
 *
 * Pinned sources (verified reachable from this machine on 2026-12-28):
 *   trips:  https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2026-10.parquet
 *           sha256 c6f2b92a084aaea876f54fe191c0b0059fac657ffa9fc7435289ae96e1318368
 *           (75,037,842 bytes — October 2026, the month right before the
 *           demo's fictional November window)
 *   zones:  https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv
 *           sha256 1a99e105092230f8620f301edcca7f80d3080642ff404d28ed957d3fa222c8ed
 *   The pickup lat/lon come from data/zone-centroids.json — DERIVED polygon
 *   centroids committed by scripts/build-zone-centroids.mjs (see
 *   data/README.md for the full provenance and mapping rules).
 *
 * Extraction runs through the DuckDB CLI (read-only, build-time only): the
 * pinned parquet and CSV are filtered, deterministically sampled to 200,000
 * rows (stable ORDER BY md5 of a unique-ish trip key), and emitted as a
 * numeric CSV; this script derives the demo's columns and encodes them with
 * the SAME encodeTable path as scripts/generate-data.ts.
 *
 * Determinism: same pinned inputs + same DuckDB version → byte-identical
 * trips.bin (verified by hashing two consecutive runs).
 *
 * Tooling: DuckDB CLI at ~/.duckdb/cli/latest/duckdb (or $DUCKDB_BIN or
 * `duckdb` on PATH). Downloads are cached in data/.cache/ and sha256-checked
 * against the pins above; the proxy environment is stripped for DuckDB
 * subprocesses (it cannot parse this machine's proxy URL format, and it
 * only reads the local cache).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeTrips, tripStats, type TripColumns } from "./generate-data.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// --- pinned sources ---------------------------------------------------------

export const TRIPS_URL =
  "https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2026-10.parquet";
export const TRIPS_SHA256 =
  "c6f2b92a084aaea876f54fe191c0b0059fac657ffa9fc7435289ae96e1318368";
export const TRIPS_BYTES = 75_037_842;

export const ZONES_URL = "https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv";
export const ZONES_SHA256 =
  "1a99e105092230f8620f301edcca7f80d3080642ff404d28ed957d3fa222c8ed";
export const ZONES_BYTES = 12_331;

// --- pipeline constants (all documented in data/README.md) -------------------

/** Pickup window: October 2026, America/New_York local wall time as stored
 *  in the TLC file (timestamps are naive local time). Rows outside the month
 *  are stray records in the monthly file and are excluded. */
const WINDOW_START = "2026-10-01 00:00:00";
const WINDOW_END = "2026-11-01 00:00:00";

/** Fare cap: total_amount must be ≤ this (USD). TLC files contain disputed /
 *  corrupt totals; $500 is far above any plausible yellow-taxi fare. */
const FARE_CAP_USD = 500;

/** Distance cap: trip_distance must be ≤ this (miles). The monthly file
 *  contains impossible pickups (e.g. 200k+ "miles" inside one borough);
 *  50 miles is far beyond any plausible yellow-taxi trip. */
const DISTANCE_CAP_MILES = 50;

/** Duration must be in (0, 240] minutes. */
const MAX_DURATION_MIN = 240;

/** trip_distance (miles) → km, rounded like the synthetic data. */
const MILES_TO_KM = 1.60934;

/** Rows sampled per build. */
export const SAMPLE_COUNT = 200_000;

/** Day index origin: 2026-10-01T00:00 UTC epoch seconds (day = floor(ts/86400) − this/86400). */
const DAY0_EPOCH_SEC = Math.floor(Date.UTC(2026, 9, 1) / 1000);

/** Borough name → demo borough id (filters.js BOROUGHS: 0..3 are the four
 *  land boroughs; 4/5 are the airports, matched by ZONE NAME). */
const BOROUGH_ID: Record<string, number> = {
  Manhattan: 0,
  Brooklyn: 1,
  Queens: 2,
  Bronx: 3,
};

const OUT_PATH = join(ROOT, "data", "trips.bin");
const CENTROID_PATH = join(ROOT, "data", "zone-centroids.json");
const CACHE_DIR = join(ROOT, "data", ".cache");

// --- tooling -----------------------------------------------------------------

function duckdbBin(): string {
  const candidates = [
    process.env.DUCKDB_BIN,
    join(homedir(), ".duckdb", "cli", "latest", "duckdb"),
    "duckdb",
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  throw new Error("DuckDB CLI not found (set DUCKDB_BIN or install to ~/.duckdb/cli/latest/duckdb)");
}

/** DuckDB runs with the proxy env stripped: its httpfs cannot parse this
 *  machine's proxy URL format, and here it only reads the local cache. */
function duckdbEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of [
    "http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY",
    "all_proxy", "ALL_PROXY",
  ]) {
    delete env[k];
  }
  return env;
}

function runDuckdb(duckdb: string, sql: string): void {
  const r = spawnSync(duckdb, ["-unsigned", "-csv", "-c", sql], {
    encoding: "utf8",
    env: duckdbEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`duckdb failed: ${r.stderr}`);
}

/** Fetch → data/.cache/, sha256-verified against the pinned hash. */
async function ensureCached(url: string, sha256: string, bytes: number, name: string): Promise<string> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const path = join(CACHE_DIR, name);
  if (existsSync(path)) {
    const buf = readFileSync(path);
    const sha = createHash("sha256").update(buf).digest("hex");
    if (sha === sha256 && buf.byteLength === bytes) return path;
  }
  console.log(`fetching ${url} …`);
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  if (sha !== sha256) throw new Error(`${name}: sha256 mismatch (got ${sha})`);
  if (buf.byteLength !== bytes) throw new Error(`${name}: size ${buf.byteLength} != ${bytes}`);
  writeFileSync(path, buf);
  return path;
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

// --- the DuckDB queries ------------------------------------------------------

/** Shared WHERE clause — the documented filter funnel, in order:
 *  month window → borough/zone filter → total_amount > 0 → fare cap →
 *  duration in (0, 240] min → trip_distance > 0. */
function filterClause(trips: string, zones: string): string {
  return `
    t.tpep_pickup_datetime >= TIMESTAMP '${WINDOW_START}'
    AND t.tpep_pickup_datetime <  TIMESTAMP '${WINDOW_END}'
    AND (z.Borough IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx')
         OR z.Zone IN ('JFK Airport', 'LaGuardia Airport'))
    AND t.total_amount > 0
    AND t.total_amount <= ${FARE_CAP_USD}
    AND date_diff('second', t.tpep_pickup_datetime, t.tpep_dropoff_datetime) > 0
    AND date_diff('second', t.tpep_pickup_datetime, t.tpep_dropoff_datetime) <= ${MAX_DURATION_MIN * 60}
    AND t.trip_distance > 0
    AND t.trip_distance <= ${DISTANCE_CAP_MILES}`;
}

/** Per-step funnel counts (one pass; each step adds one filter). */
function funnelSql(trips: string, zones: string): string {
  return `
    WITH base AS (
      SELECT t.tpep_pickup_datetime AS pk,
             date_diff('second', t.tpep_pickup_datetime, t.tpep_dropoff_datetime) AS dur_s,
             t.total_amount AS amt,
             t.trip_distance AS dist,
             z.Borough AS zb, z.Zone AS zn
      FROM read_parquet(${q(trips)}) t
      JOIN read_csv(${q(zones)}) z ON z.LocationID = t.PULocationID
    )
    SELECT
      count(*) AS rows_total,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}') AS in_month_window,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))) AS in_boroughs,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))
        AND amt > 0) AS fare_positive,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))
        AND amt > 0 AND amt <= ${FARE_CAP_USD}) AS fare_capped,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))
        AND amt > 0 AND amt <= ${FARE_CAP_USD}
        AND dur_s > 0 AND dur_s <= ${MAX_DURATION_MIN * 60}) AS duration_ok,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))
        AND amt > 0 AND amt <= ${FARE_CAP_USD}
        AND dur_s > 0 AND dur_s <= ${MAX_DURATION_MIN * 60}
        AND dist > 0) AS distance_positive,
      count(*) FILTER (WHERE pk >= TIMESTAMP '${WINDOW_START}' AND pk < TIMESTAMP '${WINDOW_END}'
        AND (zb IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx') OR zn IN ('JFK Airport', 'LaGuardia Airport'))
        AND amt > 0 AND amt <= ${FARE_CAP_USD}
        AND dur_s > 0 AND dur_s <= ${MAX_DURATION_MIN * 60}
        AND dist > 0 AND dist <= ${DISTANCE_CAP_MILES}) AS sample_pool
    FROM base`;
}

/** The deterministic sample: stable ORDER BY md5 of a unique-ish key
 *  (pickup ts + PULocationID + DOLocationID + fare_amount), first 200k.
 *  Emits numeric CSV: ts, pu, borough_id, pax, payment_id, miles, dur_s, fare.
 *  ts is the pickup's local wall time encoded as UTC epoch seconds (so the
 *  app's getUTC* rendering shows New York wall time, consistent with the
 *  hour/weekday columns — see data/README.md). */
function sampleSql(trips: string, zones: string, outCsv: string): string {
  return `
    COPY (
      SELECT
        epoch(t.tpep_pickup_datetime) AS ts,
        t.PULocationID AS pu,
        CASE
          WHEN z.Zone = 'JFK Airport' THEN 4
          WHEN z.Zone = 'LaGuardia Airport' THEN 5
          WHEN z.Borough = 'Manhattan' THEN 0
          WHEN z.Borough = 'Brooklyn' THEN 1
          WHEN z.Borough = 'Queens' THEN 2
          ELSE 3
        END AS borough,
        -- passenger_count is NULL on ~30% of rows (the card/flex-fare rows
        -- where TLC has no rider count): 0 is TLC's own "not reported"
        -- sentinel and the demo's bin-0 label, so NULL → 0.
        coalesce(t.passenger_count, 0) AS pax,
        CASE t.payment_type WHEN 0 THEN 0 WHEN 1 THEN 1 ELSE 3 END AS payment,
        t.trip_distance AS miles,
        date_diff('second', t.tpep_pickup_datetime, t.tpep_dropoff_datetime) AS dur_s,
        t.total_amount AS fare
      FROM read_parquet(${q(trips)}) t
      JOIN read_csv(${q(zones)}) z ON z.LocationID = t.PULocationID
      WHERE ${filterClause(trips, zones)}
      -- Total order, or LIMIT across md5 ties is nondeterministic: rows whose
      -- key collides (duplicate trips) must be ordered by everything that
      -- could differ. Two rows tied on ALL of these are byte-identical, so
      -- their relative order cannot change the output.
      ORDER BY md5(concat(
        epoch(t.tpep_pickup_datetime), '|',
        t.PULocationID, '|', t.DOLocationID, '|', t.fare_amount
      )),
      t.tpep_pickup_datetime, t.tpep_dropoff_datetime,
      t.PULocationID, t.DOLocationID, t.passenger_count, t.payment_type,
      t.trip_distance, t.total_amount, t.fare_amount, t.RatecodeID,
      t.VendorID
      LIMIT ${SAMPLE_COUNT}
    ) TO ${q(outCsv)} (HEADER false, DELIMITER ',');`;
}

// --- column derivation -------------------------------------------------------

interface RawRow {
  readonly ts: number;
  readonly pu: number;
  readonly borough: number;
  readonly pax: number;
  readonly payment: number;
  readonly miles: number;
  readonly durS: number;
  readonly fare: number;
}

function parseRows(csv: string): RawRow[] {
  const out: RawRow[] = [];
  for (const line of csv.trim().split("\n")) {
    if (line.length === 0) continue;
    const fields = line.split(",");
    if (fields.length !== 8 || fields.some((f) => f === "" || !Number.isFinite(Number(f)))) {
      throw new Error(`unexpected sample row (empty or non-numeric field): ${line}`);
    }
    const [ts, pu, borough, pax, payment, miles, durS, fare] = fields.map(Number);
    out.push({ ts, pu, borough, pax, payment, miles, durS, fare });
  }
  return out;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
const round1 = (v: number): number => Math.round(v * 10) / 10;

/** Rows → the demo's TripColumns (same column set/shape as generate-data).
 *  lat/lon are the PICKUP-ZONE centroids (derived — see data/README.md);
 *  a zone without a committed centroid is a hard error, never a guess. */
function toColumns(rows: RawRow[], centroids: Record<string, [number, number]>): TripColumns {
  const cols: TripColumns = {
    ts: [], day: [], hour: [], weekday: [], borough: [], passengers: [],
    payment: [], distance: [], duration: [], fare: [], lat: [], lon: [],
  };
  const day0 = Math.floor(DAY0_EPOCH_SEC / 86_400);
  for (const r of rows) {
    const c = centroids[String(r.pu)];
    if (c === undefined) throw new Error(`no committed centroid for PULocationID ${r.pu}`);
    cols.ts.push(r.ts);
    cols.day.push(Math.floor(r.ts / 86_400) - day0);
    cols.hour.push(Math.floor(r.ts / 3_600) % 24);
    cols.weekday.push(new Date(r.ts * 1000).getUTCDay());
    cols.borough.push(r.borough);
    cols.passengers.push(r.pax);
    cols.payment.push(r.payment);
    cols.distance.push(round2(r.miles * MILES_TO_KM));
    cols.duration.push(round1(r.durS / 60));
    cols.fare.push(round2(r.fare));
    cols.lat.push(c[0]);
    cols.lon.push(c[1]);
  }
  return cols;
}

// --- main --------------------------------------------------------------------

async function main(): Promise<void> {
  const duckdb = duckdbBin();
  const tripsPath = await ensureCached(TRIPS_URL, TRIPS_SHA256, TRIPS_BYTES, "yellow_tripdata_2026-10.parquet");
  const zonesPath = await ensureCached(ZONES_URL, ZONES_SHA256, ZONES_BYTES, "taxi_zone_lookup.csv");

  const centroidsArtifact = JSON.parse(readFileSync(CENTROID_PATH, "utf8")) as {
    centroids: Record<string, [number, number]>;
  };

  // 1. funnel counts (reported, not used for filtering directly).
  const funnelCsv = join(CACHE_DIR, "funnel.csv");
  runDuckdb(duckdb, `COPY (${funnelSql(tripsPath, zonesPath)}) TO ${q(funnelCsv)} (HEADER true, DELIMITER ',');`);
  const lines = readFileSync(funnelCsv, "utf8").trim().split("\n");
  const keys = lines[0].split(",");
  const vals = lines[1].split(",").map(Number);
  const funnelMap = Object.fromEntries(keys.map((k, i) => [k, vals[i]])) as Record<string, number>;

  // 2. deterministic sample → CSV → columns.
  const sampleCsv = join(CACHE_DIR, "sample.csv");
  runDuckdb(duckdb, sampleSql(tripsPath, zonesPath, sampleCsv));
  const rows = parseRows(readFileSync(sampleCsv, "utf8"));
  if (rows.length !== SAMPLE_COUNT) {
    throw new Error(`sample produced ${rows.length} rows, expected ${SAMPLE_COUNT}`);
  }

  const cols = toColumns(rows, centroidsArtifact.centroids);

  // 3. encode → trips.bin.
  const bytes = encodeTrips(cols);
  const buf = Buffer.from(bytes);
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, buf);
  const sha = createHash("sha256").update(buf).digest("hex");

  console.log(`built ${OUT_PATH} from REAL TLC yellow-taxi data`);
  console.log("  filter funnel:");
  for (const [k, v] of Object.entries(funnelMap)) {
    console.log(`    ${k.padEnd(18)} ${v.toLocaleString("en-US")}`);
  }
  console.log(`  sampled:       ${rows.length.toLocaleString("en-US")} rows (stable md5-order LIMIT)`);
  console.log(`  size:          ${(buf.byteLength / 1024 / 1024).toFixed(2)} MiB`);
  console.log(`  trips.bin sha256 ${sha}`);
  for (const [k, v] of Object.entries(tripStats(cols))) {
    console.log(`  ${k.padEnd(16)} ${v}`);
  }
}

// Run only when invoked directly (tests may import the module).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}