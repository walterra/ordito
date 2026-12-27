/**
 * filament resource cache — the keyed entry registry shared by resource()
 * and mutation(). Internal plumbing: not part of the stable public API,
 * but exported so resource.ts / mutation.ts (and tests) can share it.
 */

import { signal, type Signal } from "../kernel/signal.ts";
import type { ResourceState } from "./resource.ts";

/** One cache entry, keyed by a resource key. */
export interface CacheEntry<T> {
  /** Kernel signal holding the current state object; tracked reads flow through it. */
  readonly stateSignal: Signal<ResourceState<T>>;
  /** Promise of the inflight fetch, while one is running. */
  inflight?: Promise<ResourceState<T>> | undefined;
  /** AbortController of the inflight fetch. */
  controller?: AbortController | undefined;
  /** True while the inflight fetch was started by an explicit refresh(). */
  forced?: boolean | undefined;
  /**
   * The refresh closure of the most recent resource() created for this key;
   * invalidateResource() uses it to revalidate without holding a fetcher.
   */
  refetch?: (() => Promise<ResourceState<T>>) | undefined;
  /** Epoch ms of the last successful settle; 0 if never. Mirrors state.updatedAt. */
  updatedAt: number;
  /** Time of the last background (swr) refresh, for the once-per-window guard; 0 if none. */
  lastBackgroundAt: number;
}

// Entries are heterogeneous; the map type is erased and casts happen at the boundaries.
const registry = new Map<string, CacheEntry<never>>();

/**
 * Return the entry for `key`, creating it from `initial` on first use.
 * Entries are shared across every resource() created with the same key.
 */
export function getEntry<T>(key: string, initial: ResourceState<T>): CacheEntry<T> {
  const existing = registry.get(key);
  if (existing !== undefined) return existing as unknown as CacheEntry<T>;
  const entry: CacheEntry<T> = {
    stateSignal: signal(initial),
    updatedAt: initial.updatedAt,
    lastBackgroundAt: 0,
  };
  registry.set(key, entry as unknown as CacheEntry<never>);
  return entry;
}

/** Return the current entry for `key`, or undefined. Does not create. */
export function peekEntry(key: string): CacheEntry<unknown> | undefined {
  return registry.get(key);
}

/**
 * Drop every entry: aborts inflight fetches (their late settles are
 * discarded) and clears the registry. Tests use this to reset between cases.
 */
export function clearResourceCache(): void {
  for (const entry of registry.values()) {
    entry.controller?.abort();
    entry.inflight = undefined;
    entry.controller = undefined;
  }
  registry.clear();
}