/**
 * ordito resource cache — the keyed entry registry shared by resource()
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
  /**
   * Number of live optimistic writes on this key from mutation runs with
   * `holdRevalidation` enabled. While > 0, invalidations and swr-window
   * reads mark the entry stale WITHOUT refetching: the deferred revalidation
   * fires when the mutation run settles (see acquire/releaseOptimisticHold).
   */
  optimisticHolds: number;
  /**
   * True when a revalidation was suppressed while the entry was held (an
   * expired swr-window read or an invalidate call): consumed and fired by
   * the release that drains the hold count to zero.
   */
  deferredRevalidation: boolean;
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
    optimisticHolds: 0,
    deferredRevalidation: false,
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

/**
 * Iterate every entry in the registry with its key, in insertion order.
 * Read-only: the visitor must not mutate the registry while iterating.
 */
export function forEachEntry(fn: (key: string, entry: CacheEntry<unknown>) => void): void {
  for (const [key, entry] of registry) fn(key, entry);
}

/** One cache entry captured for dehydration (SSR state payloads). */
export interface SnapshotEntry {
  readonly key: string;
  /** The entry's current state, untracked. */
  readonly state: ResourceState<unknown>;
  /** Mirrors the entry's updatedAt (== state.updatedAt for settled entries). */
  readonly updatedAt: number;
}

/**
 * Snapshot every entry currently in the registry, without mutating it or
 * aborting inflight fetches. Used by ssr/payload.ts to dehydrate the cache.
 */
export function snapshotEntries(): SnapshotEntry[] {
  const snapshots: SnapshotEntry[] = [];
  for (const [key, entry] of registry) {
    snapshots.push({
      key,
      state: entry.stateSignal.peek() as ResourceState<unknown>,
      updatedAt: entry.updatedAt,
    });
  }
  return snapshots;
}

/**
 * Mark an entry stale (when it holds data) and kick its own fetcher.
 *
 * Mutation-aware revalidation: while the entry is held by a live optimistic
 * write (optimisticHolds > 0), the stale mark stands but the refetch is
 * suppressed — the entry records the pending revalidation instead, and it
 * fires when the hold count drains (the mutation run settles). Returns
 * whether the entry was invalidated.
 */
export function invalidateEntry(entry: CacheEntry<unknown>): boolean {
  const state = entry.stateSignal.peek();
  if (state.status === "pending" || state.data === undefined) return false;
  entry.stateSignal.set({
    status: "stale",
    data: state.data,
    error: state.error,
    updatedAt: state.updatedAt,
  });
  if (entry.optimisticHolds > 0) {
    entry.deferredRevalidation = true;
    return true;
  }
  void entry.refetch?.();
  return true;
}

/**
 * Acquire a mutation hold on the entry for `key`: while held, revalidation
 * is suppressed (mark-stale-without-refetch) so a concurrent or background
 * refetch cannot settle over a live optimistic write.
 *
 * Called on a run's FIRST write to the key (the hold count tracks concurrent
 * runs). The first hold also aborts any inflight fetch and clears its
 * bookkeeping, so a fetch already in flight when the optimistic write lands
 * is neutralized instead of clobbering it on its late settle.
 */
export function acquireOptimisticHold(key: string): void {
  const entry = peekEntry(key);
  if (entry === undefined) return;
  if (entry.inflight !== undefined) {
    // The inflight fetch is a suppressed revalidation: record that the entry
    // wants one so the release that drains the hold revalidates it.
    entry.controller?.abort();
    entry.inflight = undefined;
    entry.controller = undefined;
    entry.forced = false;
    entry.deferredRevalidation = true;
  }
  entry.optimisticHolds += 1;
}

/**
 * Release a mutation hold on the entry for `key` (once per key per run).
 * When the hold count drains to zero, the deferred revalidation fires when
 * `revalidate` is true (a rollback restoring pre-write state) or when a
 * revalidation was suppressed while the entry was held; while other runs
 * still hold the key, the request is deferred until their settles drain it.
 */
export function releaseOptimisticHold(key: string, revalidate: boolean): void {
  const entry = peekEntry(key);
  if (entry === undefined) return;
  if (entry.optimisticHolds > 0) entry.optimisticHolds -= 1;
  if (entry.optimisticHolds > 0) {
    if (revalidate) entry.deferredRevalidation = true;
    return;
  }
  if (revalidate || entry.deferredRevalidation) {
    entry.deferredRevalidation = false;
    invalidateEntry(entry);
  }
}

/**
 * Apply a data write to the entry for `key` and wake its dependents: the
 * patched value becomes the entry's data, stamped with a new kernel version.
 *
 * When the entry exists, the write pins its status to "fresh" (an optimistic
 * value renders even if the entry was stale or errored) and leaves `updatedAt`
 * untouched — a client-side write is not a server settle. When the entry does
 * not exist, a provisional entry is created instead: the patched data is set
 * immediately, but the status stays "pending" and `updatedAt` stays 0, so a
 * resource() that later joins this key triggers its real fetch on first read
 * and the server truth takes over.
 *
 * Returns the state captured immediately before the write — `undefined` when
 * the entry did not exist — for rollback via {@link rollbackOptimisticWrite}.
 */
export function applyOptimisticWrite<T>(
  key: string,
  patcher: (previous: T | undefined) => T | undefined,
): ResourceState<T> | undefined {
  const existing = peekEntry(key) as CacheEntry<T> | undefined;
  if (existing === undefined) {
    const entry = getEntry<T>(key, { status: "pending", data: undefined, error: undefined, updatedAt: 0 });
    entry.stateSignal.set({ status: "pending", data: patcher(undefined), error: undefined, updatedAt: 0 });
    return undefined;
  }
  const previous = existing.stateSignal.peek();
  existing.stateSignal.set({
    status: "fresh",
    data: patcher(previous.data),
    error: undefined,
    updatedAt: previous.updatedAt,
  });
  return previous as ResourceState<T>;
}

/**
 * Undo a write applied by {@link applyOptimisticWrite}: the state captured
 * before that write is restored (the entry stays registered, so resources that
 * joined it keep the same entry object). When `previous` is undefined — the
 * entry was provisional, created by the write itself — the entry is reset to
 * an empty "pending" state.
 */
export function rollbackOptimisticWrite<T>(
  key: string,
  previous: ResourceState<T> | undefined,
): void {
  const entry = peekEntry(key);
  if (entry === undefined) return;
  entry.stateSignal.set(
    previous ?? { status: "pending", data: undefined, error: undefined, updatedAt: 0 },
  );
}

/**
 * Restore `state` into the entry for `key` as if it had just settled
 * successfully: the entry lands fresh with the given data and updatedAt and
 * no inflight fetch. Any existing entry for the key is replaced (its inflight
 * fetch, if any, is aborted). A later resource() call for the same key joins
 * this entry via getEntry instead of refetching.
 */
export function restoreEntry<T>(key: string, state: ResourceState<T>): void {
  registry.get(key)?.controller?.abort();
  const entry: CacheEntry<T> = {
    stateSignal: signal(state),
    updatedAt: state.updatedAt,
    lastBackgroundAt: 0,
    optimisticHolds: 0,
    deferredRevalidation: false,
  };
  registry.set(key, entry as unknown as CacheEntry<never>);
}