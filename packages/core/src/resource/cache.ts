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
  /**
   * Reactive flag: true while any fetch (initial load, background
   * revalidation, or refresh) is inflight. Kept in lockstep with
   * `inflight`: raised in resource.ts's startFetch and cleared on every
   * path that settles or neutralizes the fetch (settle, error, abort by
   * eviction/cache-clear/optimistic hold). Separate from stateSignal so a
   * revalidation over fresh data flips this without committing state (#122).
   */
  readonly fetchingSignal: Signal<boolean>;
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
    fetchingSignal: signal(false),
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
    entry.fetchingSignal.set(false);
  }
  registry.clear();
}

/**
 * Drop the entry for `key`, returning whether it was removed.
 *
 * Treats a live optimistic hold as a refusal: while `optimisticHolds > 0`
 * the entry's state is an uncommitted optimistic write owned by a mutation
 * run, and evicting it would leave that run's release/rollback operating on
 * an orphan — the eviction returns `false` and the entry stays. Retry once
 * the run settles (the hold drains). An inflight fetch is NOT a refusal:
 * like {@link clearResourceCache}, eviction aborts it and clears the
 * bookkeeping, so its late settle lands on the detached entry and is
 * discarded; a later consumer re-joins the key with a fresh entry and fetch.
 */
export function evictResource(key: string): boolean {
  const entry = registry.get(key);
  if (entry === undefined) return false;
  if (entry.optimisticHolds > 0) return false;
  entry.controller?.abort();
  entry.inflight = undefined;
  entry.controller = undefined;
  entry.forced = false;
  entry.fetchingSignal.set(false);
  registry.delete(key);
  return true;
}

/**
 * Evict all but the `keep` most-recently-settled entries whose key starts
 * with `prefix` (an empty prefix matches every key), returning how many
 * entries were evicted. `keep` is clamped to zero: `evictOldestResources(p, 0)`
 * evicts the whole prefix's unprotected population.
 *
 * "Most recent" is `updatedAt` (epoch ms of the last successful settle),
 * descending; ties break by insertion order — the later-inserted entry of
 * two equal-`updatedAt` keys counts as more recent and is kept. This is the
 * bounded-growth primitive for keyed-cache consumers (e.g. date-range
 * resources keyed per range) that want their per-prefix population capped.
 *
 * Never-settled entries (`updatedAt === 0`) are evicted FIRST and never
 * occupy the `keep` budget: they carry no server truth yet, so dropping
 * them costs nothing — a consumer that re-joins the key refetches. Settled
 * entries take the budget in recency order; overflow plus every
 * never-settled entry is evicted.
 *
 * Entries are evicted exactly like {@link evictResource}: a live optimistic
 * hold protects an entry (it is skipped entirely — never evicted, never
 * counted against `keep`), and an evicted entry's inflight fetch is aborted
 * with its late settle discarded.
 */
export function evictOldestResources(prefix: string, keep: number): number {
  // Insertion index: a stable tie-break for equal updatedAt values.
  const insertedAt = new Map<string, number>();
  let order = 0;
  for (const key of registry.keys()) insertedAt.set(key, order++);

  const settled: { key: string; entry: CacheEntry<unknown> }[] = [];
  const unsettled: { key: string; entry: CacheEntry<unknown> }[] = [];
  for (const [key, entry] of registry) {
    if (!key.startsWith(prefix)) continue;
    // A live optimistic hold protects the entry: skip it entirely.
    if (entry.optimisticHolds > 0) continue;
    if (entry.updatedAt > 0) settled.push({ key, entry });
    else unsettled.push({ key, entry });
  }

  // Most-recent first: higher updatedAt wins; ties keep the later insert.
  settled.sort((a, b) => {
    if (a.entry.updatedAt !== b.entry.updatedAt) return b.entry.updatedAt - a.entry.updatedAt;
    return insertedAt.get(b.key)! - insertedAt.get(a.key)!;
  });

  const budget = Math.max(0, Math.floor(keep));
  const evicted: { key: string; entry: CacheEntry<unknown> }[] = settled.slice(budget);
  evicted.push(...unsettled);

  for (const { key, entry } of evicted) {
    entry.controller?.abort();
    entry.inflight = undefined;
    entry.controller = undefined;
    entry.forced = false;
    entry.fetchingSignal.set(false);
    registry.delete(key);
  }
  return evicted.length;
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
    entry.fetchingSignal.set(false);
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
    fetchingSignal: signal(false),
    updatedAt: state.updatedAt,
    lastBackgroundAt: 0,
    optimisticHolds: 0,
    deferredRevalidation: false,
  };
  registry.set(key, entry as unknown as CacheEntry<never>);
}