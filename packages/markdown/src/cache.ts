/**
 * Compile cache — a bounded LRU of compiled template factories keyed by
 * `source|options` strings. The cache stores the COMPILED FACTORY (core's
 * `compile()` output: markup parsed once into a program), never DOM: every
 * invocation instantiates fresh nodes, so cached factories are safely shared
 * across re-renders. A cache hit returns the factory without running the
 * remark pipeline.
 */

/** Maximum number of compiled factories kept (least recently used evicted). */
export const DEFAULT_CACHE_LIMIT = 64;

/** A core compiled factory: markup parsed once, invoked with binding values. */
export type CompiledFactory = (values: unknown[]) => {
  fragment: DocumentFragment;
  dispose(): void;
};

/**
 * Insertion-ordered map doubles as the LRU: `get` refreshes recency by
 * re-inserting, eviction drops the first (oldest) entry.
 */
const cache = new Map<string, CompiledFactory>();

let limit = DEFAULT_CACHE_LIMIT;

/** Override the cache bound (tests). Pass `undefined` to restore the default. */
export function setCacheLimit(next: number | undefined): void {
  limit = next ?? DEFAULT_CACHE_LIMIT;
  evict();
}

function evict(): void {
  while (cache.size > limit) {
    const oldest = cache.keys().next();
    if (oldest.done === true) break;
    cache.delete(oldest.value);
  }
}

/**
 * Return the factory for `key`, creating it with `create` on a miss. Hits
 * refresh recency; the result is evicted from the LRU beyond the bound.
 */
export function cachedFactory(key: string, create: () => CompiledFactory): CompiledFactory {
  const hit = cache.get(key);
  if (hit !== undefined) {
    // Refresh recency: delete + re-insert moves the key to the newest end.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const factory = create();
  cache.set(key, factory);
  evict();
  return factory;
}

/** Number of cached factories (tests and observability). */
export function cacheSize(): number {
  return cache.size;
}

/** Drop every cached factory (tests). */
export function clearCache(): void {
  cache.clear();
}