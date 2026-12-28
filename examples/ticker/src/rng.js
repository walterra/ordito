/**
 * Seeded PRNG utilities — the demo's only "data source". Everything the
 * ticker shows is generated locally from a fixed seed: no network, no
 * fixtures, byte-identical across runs.
 *
 * mulberry32: public-domain 32-bit PRNG (Mature Greenwell's formulation,
 * widely reproduced). gaussian(): Box–Muller transform over mulberry32
 * uniforms — enough normality for a price walk.
 */

/** mulberry32: a fast, seedable 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal via Box–Muller, from a mulberry32 stream. */
export function gaussian(rng) {
  const u = Math.max(rng(), Number.MIN_VALUE); // log(0) guard
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}