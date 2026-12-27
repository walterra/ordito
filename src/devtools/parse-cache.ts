/**
 * ordito devtools — html() template parse-cache observability.
 *
 * The `html` runtime (src/dom/template.ts) parses each template literal
 * exactly once per call site: the parsed skeleton is cached in a WeakMap
 * keyed by the template literal's `strings` array identity (stable per call
 * site by JS semantics), and every later invocation clones the skeleton
 * instead of re-parsing. This module counts those cache hits and misses so
 * the behavior is testable and observable.
 *
 * Counting rule:
 * - a MISS is the first invocation at a call site that finds no cached
 *   skeleton and therefore parses (a literal whose parse threw also counts
 *   a miss on each retry, since nothing is cached on failure);
 * - a HIT is any later invocation that reuses a cached skeleton.
 *
 * Counters are process-wide and monotonic until {@link resetParseCacheStats}
 * zeroes them. Only the html() runtime writes these counters; `compile()`
 * factories and `parseMarkup()` are deliberately NOT cached and do not
 * participate.
 *
 * Not exported from the package root yet; the maintainer wires public
 * exports after review.
 */

let hitCount = 0;
let missCount = 0;

/** Hits and misses of the html() template parse cache since start/last reset. */
export interface ParseCacheStats {
  /** Cached skeletons reused since start (or last reset). */
  readonly hits: number;
  /** Templates parsed because no skeleton was cached, since start/last reset. */
  readonly misses: number;
}

/** A snapshot of the html() parse-cache counters (copied, not live). */
export function parseCacheStats(): ParseCacheStats {
  return { hits: hitCount, misses: missCount };
}

/** Zero the html() parse-cache counters. Does not clear the cache itself. */
export function resetParseCacheStats(): void {
  hitCount = 0;
  missCount = 0;
}

/** Internal: record one reuse of a cached skeleton (html runtime only). */
export function recordParseCacheHit(): void {
  hitCount += 1;
}

/** Internal: record one parse because nothing was cached (html runtime only). */
export function recordParseCacheMiss(): void {
  missCount += 1;
}