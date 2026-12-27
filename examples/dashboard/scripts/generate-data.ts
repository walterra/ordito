/**
 * Deterministic synthetic NYC yellow-taxi trip generator for the ordito
 * dashboard demo.
 *
 * ~200,000 trips spread over 30 days (2026-11-01 .. 2026-11-30), generated
 * with a seeded PRNG (mulberry32, seed 42) so every run — and every test —
 * produces byte-identical data. The generator deliberately bakes in
 * correlations (rush-hour demand, congestion, airport fares, weekend
 * nightlife) so cross-filtering the dashboard *reveals structure*.
 *
 * Output: `data/trips.bin`, an ordito IPC buffer (encodeTable) that the
 * browser app decodes with decodeTable() into zero-copy typed-array columns.
 *
 * Run:  node scripts/generate-data.ts   (Node >= 23.6, native TS stripping)
 */

import { encodeTable, table } from "@orditojs/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Default trip count for the demo dataset. */
export const TRIP_COUNT = 200_000;
/** Default PRNG seed. */
export const SEED = 42;

/** Columns encoded as float32 on the wire (half the bytes, plenty precise). */
export const FLOAT32_COLUMNS = ["distance", "duration", "fare"] as const;

/** Borough ids and labels. Ids 4 and 5 are the airport boroughs. */
export const BOROUGHS = [
  "Manhattan",
  "Brooklyn",
  "Queens",
  "Bronx",
  "JFK",
  "LGA",
] as const;

/** Payment method ids and labels. */
export const PAYMENTS = ["Card", "Cash", "Split", "Other"] as const;

/** Start of the 30-day window: Sunday 2026-11-01 00:00 UTC (epoch seconds). */
export const START_EPOCH_SEC = Math.floor(Date.UTC(2026, 10, 1) / 1000);
/** Days in the window. */
export const DAYS = 30;

/** mulberry32 — small, fast, well-distributed seeded PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One generated trip, as plain column values. */
export interface TripColumns {
  readonly ts: number[];
  readonly day: number[];
  readonly hour: number[];
  readonly weekday: number[];
  readonly borough: number[];
  readonly passengers: number[];
  readonly payment: number[];
  readonly distance: number[];
  readonly duration: number[];
  readonly fare: number[];
}

/** Per-hour demand weights. Weekdays have morning + evening peaks; weekends
 *  shift to midday + late-night nightlife. Index = hour of day. */
const WEEKDAY_DEMAND = [
  0.8, 0.5, 0.4, 0.5, 1.0, 2.2, 4.5, 7.5, 9.5, 7.0, 4.5, 4.2, 4.6, 4.6, 4.8,
  5.6, 7.8, 9.2, 8.6, 6.2, 4.6, 3.4, 2.2, 1.2,
];
const WEEKEND_DEMAND = [
  1.6, 1.1, 0.7, 0.4, 0.3, 0.4, 0.8, 1.4, 2.2, 3.2, 4.4, 5.8, 6.8, 7.2, 7.4,
  7.0, 6.4, 5.8, 5.4, 5.6, 6.2, 6.8, 5.4, 3.0,
];

/** Borough demand weights (index = borough id). */
const BOROUGH_WEIGHTS = [0.38, 0.22, 0.18, 0.1, 0.06, 0.06];

function cumulative(weights: readonly number[]): number[] {
  const out: number[] = [];
  let sum = 0;
  for (const w of weights) {
    sum += w;
    out.push(sum);
  }
  return out;
}

function pickWeighted(cum: readonly number[], r: number): number {
  const target = r * cum[cum.length - 1]!;
  for (let i = 0; i < cum.length; i++) {
    if (target < cum[i]!) return i;
  }
  return cum.length - 1;
}

/** Box–Muller: standard normal from two uniforms (deterministic). */
function gauss(rand: () => number): number {
  const u1 = Math.max(rand(), 1e-12);
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function isRushHour(hour: number): boolean {
  return (hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 19);
}

/**
 * Generate the dataset as plain number arrays (one per column), fully
 * deterministic for a given (count, seed).
 *
 * Correlations baked in:
 * - demand is rush-hour weighted on weekdays and nightlife-weighted weekends;
 * - rush hour slows traffic (~0.55x speed) → longer durations for the same
 *   distance, and higher fares (time-based meter component);
 * - airport boroughs (JFK/LGA) → much longer distances, bigger fares
 *   (+ airport surcharge), faster average speed (highways), more passengers
 *   and card-heavy payment;
 * - fares are distance + time based (log-normal distance, congestion-modulated
 *   speed), so fare/distance/duration all correlate but are not redundant.
 */
export function genTrips(count = TRIP_COUNT, seed = SEED): TripColumns {
  const rand = mulberry32(seed);

  const ts: number[] = [];
  const day: number[] = [];
  const hour: number[] = [];
  const weekday: number[] = [];
  const borough: number[] = [];
  const passengers: number[] = [];
  const payment: number[] = [];
  const distance: number[] = [];
  const duration: number[] = [];
  const fare: number[] = [];

  const weekdayDemandCum = cumulative(WEEKDAY_DEMAND);
  const weekendDemandCum = cumulative(WEEKEND_DEMAND);
  const boroughCum = cumulative(BOROUGH_WEIGHTS);
  const normalPassengersCum = cumulative([0.52, 0.28, 0.12, 0.06, 0.02]);
  const airportPassengersCum = cumulative([0.34, 0.3, 0.19, 0.11, 0.06]);
  const normalPaymentCum = cumulative([0.72, 0.19, 0.05, 0.04]);
  const airportPaymentCum = cumulative([0.88, 0.05, 0.05, 0.02]);

  for (let i = 0; i < count; i++) {
    // --- when: day, then hour from the demand-weighted distribution --------
    const d = Math.floor(rand() * DAYS);
    const wd = d % 7; // START_EPOCH_SEC is a Sunday
    const isWeekend = wd === 0 || wd === 6;
    const h = pickWeighted(
      isWeekend ? weekendDemandCum : weekdayDemandCum,
      rand(),
    );
    const minute = Math.floor(rand() * 60);
    const second = Math.floor(rand() * 60);

    // --- where: borough (ids 4/5 are airports) ------------------------------
    const b = pickWeighted(boroughCum, rand());
    const airport = b >= 4;

    // --- who: passengers (airport trips skew larger) ------------------------
    const p = pickWeighted(
      airport ? airportPassengersCum : normalPassengersCum,
      rand(),
    );

    // --- how far: log-normal distance with borough modifier -----------------
    const boroughDistFactor = [0.85, 1.1, 1.05, 1.15, 3.1, 1.55][b]!;
    let dist = Math.exp(1.05 + 0.55 * gauss(rand)) * boroughDistFactor;
    // Weekends drift a bit longer (leisure trips).
    if (isWeekend) dist *= 1.12;
    dist = Math.min(90, Math.max(0.4, dist));

    // --- how long: congestion-modulated speed -------------------------------
    let speed = isWeekend ? 29 : 25; // km/h baseline
    if (!isWeekend && isRushHour(h)) speed *= 0.55; // rush-hour gridlock
    if (airport) speed *= 1.5; // highways to/from the airports
    if (b === 0) speed *= 0.9; // Manhattan surface streets
    speed *= 0.85 + 0.3 * rand(); // per-trip noise
    const rushPenalty = !isWeekend && isRushHour(h) ? 4 + 4 * rand() : 0;
    const mins = (dist / speed) * 60 + 2 + 3 * rand() + rushPenalty;

    // --- how much: metered fare + surcharges --------------------------------
    // $2.50 base + $2.60/km + $0.35/min moving + airport surcharge +
    // late-night surcharge, rounded to cents.
    let f =
      2.5 + 2.6 * dist + 0.35 * mins + (airport ? (b === 4 ? 6 : 2.5) : 0);
    if (h >= 0 && h < 5) f += 1.0; // overnight surcharge
    f = Math.round(f * 100) / 100;

    // --- payment ------------------------------------------------------------
    const pay = pickWeighted(
      airport ? airportPaymentCum : normalPaymentCum,
      rand(),
    );

    ts.push(START_EPOCH_SEC + d * 86400 + h * 3600 + minute * 60 + second);
    day.push(d);
    hour.push(h);
    weekday.push(wd);
    borough.push(b);
    passengers.push(p + 1);
    payment.push(pay);
    distance.push(Math.round(dist * 100) / 100);
    duration.push(Math.round(mins * 10) / 10);
    fare.push(f);
  }

  return { ts, day, hour, weekday, borough, passengers, payment, distance, duration, fare };
}

/** Encode generated columns to an ordito IPC ArrayBuffer (float32 metrics). */
export function encodeTrips(columns: TripColumns): ArrayBuffer {
  const t = table({
    ts: columns.ts,
    day: columns.day,
    hour: columns.hour,
    weekday: columns.weekday,
    borough: columns.borough,
    passengers: columns.passengers,
    payment: columns.payment,
    distance: columns.distance,
    duration: columns.duration,
    fare: columns.fare,
  });
  return encodeTable(t, { float32: [...FLOAT32_COLUMNS] });
}

/** Summary statistics printed after generation. */
export function tripStats(columns: TripColumns): Record<string, unknown> {
  const n = columns.fare.length;
  const mean = (xs: readonly number[]) =>
    xs.reduce((a, b) => a + b, 0) / xs.length;
  let rush = 0;
  let airport = 0;
  for (let i = 0; i < n; i++) {
    if (isRushHour(columns.hour[i]!)) rush++;
    if (columns.borough[i]! >= 4) airport++;
  }
  return {
    trips: n,
    meanFare: Math.round(mean(columns.fare) * 100) / 100,
    meanDistanceKm: Math.round(mean(columns.distance) * 100) / 100,
    meanDurationMin: Math.round(mean(columns.duration) * 10) / 10,
    rushHourShare: `${((rush / n) * 100).toFixed(1)}%`,
    airportShare: `${((airport / n) * 100).toFixed(1)}%`,
  };
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = join(here, "..", "data", "trips.bin");

  const columns = genTrips();
  const bytes = encodeTrips(columns);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(bytes));

  console.log(`generated ${outPath}`);
  console.log(`  rows:      ${columns.fare.length.toLocaleString("en-US")}`);
  console.log(`  size:      ${(bytes.byteLength / 1024 / 1024).toFixed(2)} MiB`);
  for (const [k, v] of Object.entries(tripStats(columns))) {
    console.log(`  ${k.padEnd(16)} ${v}`);
  }
}

// Run only when invoked directly (tests import the module for its exports).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}