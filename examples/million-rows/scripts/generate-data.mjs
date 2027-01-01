/**
 * Deterministic synthetic sensor-telemetry generator for the ordito
 * million-rows example.
 *
 * 1,000,000 readings spread over 30 days across 16 sensors in 4 sites,
 * produced with a seeded PRNG (mulberry32, seed 1337) so every run — and
 * every test — produces byte-identical data. The generator deliberately
 * bakes in correlations (per-sensor bias, per-site offset, a diurnal cycle
 * in the reading, and fault spikes that push readings past the warn/fault
 * thresholds) so filtering the explorer *reveals structure* rather than
 * noise.
 *
 * Output: `data/telemetry.bin`, an ordito IPC buffer (encodeTable) that the
 * browser app decodes with decodeTable() into zero-copy typed-array columns.
 *
 * Attribution: mulberry32 is Bryc's 32-bit PRNG variant, widely published
 * (e.g. stackoverflow.com/a/47593316); the implementation here is an
 * independent transcription of that published algorithm.
 *
 * Run:  node scripts/generate-data.mjs   (Node >= 23.6)
 */

import { encodeTable, table } from "@orditojs/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Default reading count for the demo dataset. */
export const ROW_COUNT = 1_000_000;
/** Default PRNG seed. */
export const SEED = 1337;
/** Number of sensors; sensor s lives on site s >> 2. */
export const SENSORS = 16;
/** Number of sites (SENSORS / 4). */
export const SITES = SENSORS / 4;
/** Dataset window: 30 days from 2026-11-02T00:00:00Z. */
export const START_MS = Date.UTC(2026, 10, 2);
export const SPAN_MS = 30 * 86_400_000;
/** Reading thresholds: >= FAULT is a fault, >= WARN is a warning. */
export const WARN_AT = 45;
export const FAULT_AT = 55;

/**
 * mulberry32 — a seeded 32-bit PRNG (independent transcription of the
 * algorithm published by Bryc). Deterministic for a given seed.
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per-sensor additive bias (°C-ish units), stable across runs. */
function sensorBias(rand) {
  const out = [];
  for (let s = 0; s < SENSORS; s++) out.push(rand() * 6 - 3);
  return out;
}

/** Per-site multiplicative gain, stable across runs. */
function siteGain(rand) {
  const out = [];
  for (let s = 0; s < SITES; s++) out.push(0.85 + rand() * 0.3);
  return out;
}

/** Classify a reading against the thresholds. */
export function statusOf(value) {
  if (value >= FAULT_AT) return 2;
  if (value >= WARN_AT) return 1;
  return 0;
}

/**
 * Generate the dataset as plain arrays (the ordito IPC encoder takes plain
 * arrays; the browser decodes them back into typed-array views).
 *
 * @param {number} n row count
 * @param {number} seed PRNG seed
 * @returns {{id:number[], ts:number[], sensor:number[], site:number[],
 *            value:number[], status:number[]}}
 */
export function generate(n, seed = SEED) {
  const rand = mulberry32(seed);
  const bias = sensorBias(rand);
  const gain = siteGain(rand);

  const id = new Array(n);
  const ts = new Array(n);
  const sensor = new Array(n);
  const site = new Array(n);
  const value = new Array(n);
  const status = new Array(n);

  const step = SPAN_MS / n;
  const dayMs = 86_400_000;

  for (let i = 0; i < n; i++) {
    // Timestamps: monotone sweep across the 30-day span plus sub-step
    // jitter, so rows stay time-ordered but no two share a millisecond.
    const t = START_MS + i * step + Math.floor(rand() * step);
    ts[i] = Math.round(t);

    const s = Math.floor(rand() * SENSORS);
    sensor[i] = s;
    site[i] = s >> 2;
    id[i] = i;

    // Diurnal cycle: warmest mid-afternoon, coolest before dawn.
    const hourOfDay = ((ts[i] - START_MS) % dayMs) / 3_600_000;
    const diurnal = 6 * Math.sin(((hourOfDay - 9) / 24) * 2 * Math.PI);

    // Base reading + structure + noise.
    let v = 20 + bias[s] + diurnal * gain[site[i]] + (rand() * 4 - 2);

    // A rare spike (0.8%) shoots past the fault threshold; a moderate
    // excursion (4%) lands mostly in the warn band.
    const roll = rand();
    if (roll < 0.008) v += 40 + rand() * 40;
    else if (roll < 0.048) v += 12 + rand() * 20;

    value[i] = v;
    status[i] = statusOf(v);
  }

  return { id, ts, sensor, site, value, status };
}

/** Encode generated columns to an ordito IPC ArrayBuffer. */
export function encodeTelemetry(columns) {
  const t = table({
    id: columns.id,
    ts: columns.ts,
    sensor: columns.sensor,
    site: columns.site,
    value: columns.value,
    status: columns.status,
  });
  return encodeTable(t, { float32: ["value"] });
}

/** Summary statistics printed after generation. */
export function datasetStats(columns) {
  const n = columns.value.length;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  const byStatus = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const v = columns.value[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    byStatus[columns.status[i]]++;
  }
  return {
    rows: n,
    valueMin: min,
    valueMax: max,
    valueMean: sum / n,
    ok: byStatus[0],
    warn: byStatus[1],
    fault: byStatus[2],
  };
}

// --- CLI entry -------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const defaultOutPath = join(here, "..", "data", "telemetry.bin");

function cliOptions(argv) {
  let rows = ROW_COUNT;
  let out = defaultOutPath;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--rows" || arg.startsWith("--rows=")) {
      rows = Number(arg === "--rows" ? argv[++i] : arg.slice("--rows=".length));
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      out = resolve(arg === "--out" ? argv[++i] : arg.slice("--out=".length));
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(rows) || rows < 1) {
    throw new Error("--rows must be a positive integer");
  }
  return { rows, out };
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  const { rows, out } = cliOptions(process.argv.slice(2));
  const columns = generate(rows);
  const bytes = encodeTelemetry(columns);

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(bytes));

  console.log(`generated ${out}`);
  const stats = datasetStats(columns);
  console.log(`  rows:      ${stats.rows.toLocaleString("en-US")}`);
  console.log(`  size:      ${(bytes.byteLength / 1024 / 1024).toFixed(2)} MiB`);
  console.log(`  value:     min ${stats.valueMin.toFixed(2)} · mean ${stats.valueMean.toFixed(2)} · max ${stats.valueMax.toFixed(2)}`);
  console.log(`  status:    ok ${stats.ok.toLocaleString("en-US")} · warn ${stats.warn.toLocaleString("en-US")} · fault ${stats.fault.toLocaleString("en-US")}`);
}