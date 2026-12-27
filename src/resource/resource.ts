/**
 * ordito resource — a keyed async data primitive with SWR semantics.
 *
 * A resource() call registers a cache entry (see cache.ts) and returns a
 * kernel-tracked read of its state. Effects that read a resource re-run
 * when it settles. Data is shared by key, kept across errors (stale-while-
 * revalidate), and revalidated in the background once the `swr` window
 * has passed.
 */

import { applyOptimisticWrite, getEntry, peekEntry, type CacheEntry } from "./cache.ts";

let nextId = 0;

/** Lifecycle of a resource's cached data. */
export type ResourceStatus = "pending" | "fresh" | "stale" | "errored";

/** Snapshot state of a resource. */
export interface ResourceState<T> {
  status: ResourceStatus;
  /** Last good data; kept across errors (SWR). */
  data: T | undefined;
  /** Last error; undefined when not errored. */
  error: unknown;
  /** Epoch ms of the last successful settle; 0 if never. */
  updatedAt: number;
}

/** A reactive, keyed resource. Call it to read its state (tracked). */
export interface Resource<T> {
  /** Tracked read: records a dependency on the active collector. */
  (): ResourceState<T>;
  /** Untracked read. */
  peek(): ResourceState<T>;
  /** The dedupe identity of this resource. */
  readonly key: string;
  /**
   * Force revalidation. Aborts any inflight fetch and starts a new one;
   * concurrent refresh() calls share one promise. Keeps old data visible.
   * Resolves with the settled state — it never rejects.
   */
  refresh(): Promise<ResourceState<T>>;
}

/** Options for resource(). */
export interface ResourceOptions<T = unknown> {
  /** Dedupe identity. Reuse across call sites requires the same explicit key. */
  key?: string;
  /**
   * Ms window during which cached data reads as "fresh". Outside it, a read
   * marks the data "stale" and fires one background refresh per window.
   * Default 0.
   */
  swr?: number;
  /** Seed the cache entry (e.g. from an SSR payload). */
  initialData?: T;
  /** Injectable clock (default Date.now), for tests. */
  now?: () => number;
}

/**
 * Create (or join, by key) a resource around `fetcher`. The fetcher receives
 * an AbortSignal that is aborted when the fetch is superseded by a refresh
 * or by clearResourceCache().
 */
export function resource<T>(
  fetcher: (signal: AbortSignal) => Promise<T> | T,
  opts?: ResourceOptions<T>,
): Resource<T> {
  const options = opts ?? {};
  const swr = options.swr ?? 0;
  const clock = options.now ?? Date.now;
  const key = options.key ?? `resource:${++nextId}`;
  const seeded = options.initialData !== undefined;
  const entry: CacheEntry<T> = getEntry<T>(key, seeded
    ? { status: "fresh", data: options.initialData, error: undefined, updatedAt: clock() }
    : { status: "pending", data: undefined, error: undefined, updatedAt: 0 });

  /** Abort any inflight fetch and start a new one. */
  function startFetch(forced: boolean): Promise<ResourceState<T>> {
    entry.controller?.abort();
    const controller = new AbortController();
    entry.controller = controller;
    entry.forced = forced;
    const promise = (async (): Promise<ResourceState<T>> => {
      try {
        const data = await fetcher(controller.signal);
        if (entry.controller === controller) {
          entry.updatedAt = clock();
          entry.stateSignal.set({
            status: "fresh",
            data,
            error: undefined,
            updatedAt: entry.updatedAt,
          });
        }
      } catch (error) {
        if (entry.controller === controller) {
          const previous = entry.stateSignal.peek();
          entry.stateSignal.set({
            status: "errored",
            data: previous.data,
            error,
            updatedAt: entry.updatedAt,
          });
        }
      } finally {
        // Superseded (or cache cleared) fetches leave the newer fields alone.
        if (entry.controller === controller) {
          entry.inflight = undefined;
          entry.controller = undefined;
          entry.forced = false;
        }
      }
      return entry.stateSignal.peek();
    })();
    entry.inflight = promise;
    return promise;
  }

  function refresh(): Promise<ResourceState<T>> {
    // Concurrent refresh() calls share the one inflight refresh.
    if (entry.inflight !== undefined && entry.forced === true) return entry.inflight;
    return startFetch(true);
  }

  const read = (): ResourceState<T> => {
    let state = entry.stateSignal();
    if (state.status === "pending") {
      if (entry.inflight === undefined) startFetch(false);
      return state;
    }
    // SWR window passed: mark stale (once) and revalidate in the background.
    const expired = state.updatedAt > 0 && clock() - state.updatedAt > swr;
    if (expired && state.status !== "stale") {
      state = { status: "stale", data: state.data, error: state.error, updatedAt: state.updatedAt };
      entry.stateSignal.set(state);
    }
    if (
      expired &&
      state.status === "stale" &&
      entry.inflight === undefined &&
      clock() - entry.lastBackgroundAt > swr
    ) {
      entry.lastBackgroundAt = clock();
      startFetch(false);
    }
    return state;
  };

  const api = read as Resource<T>;
  api.peek = () => entry.stateSignal.peek();
  api.refresh = refresh;
  Object.defineProperty(api, "key", { value: key, enumerable: true });
  entry.refetch = refresh;
  return api;
}

/**
 * Write a value into the cache registry under the exact `key`: `patcher` is
 * called with the entry's current data (or `undefined` when there is none)
 * and its result becomes the entry's new data. The write stamps a new kernel
 * version on the entry and wakes tracked readers (effects re-run on the next
 * scheduler flush).
 *
 * When the entry exists, the write pins its status to "fresh" so the new
 * value renders even if the entry was stale or errored, and leaves
 * `updatedAt` untouched — a client-side write is not a server settle.
 *
 * When no entry exists yet under `key`, a provisional entry is created: the
 * patched data is set immediately, but the status stays "pending" and
 * `updatedAt` stays 0. A later resource() call with the same key joins this
 * entry, and its first read triggers the real fetch, after which the server
 * truth takes over.
 *
 * Writes made inside a mutation()'s `optimistic` hook are snapshotted and
 * rolled back automatically on failure. A standalone call here is never
 * rolled back — use it for writes you mean to keep (seeding, placeholders),
 * or pair it with your own bookkeeping.
 */
export function updateResource<T>(
  key: string,
  patcher: (previous: T | undefined) => T | undefined,
): void {
  applyOptimisticWrite<T>(key, patcher);
}

/**
 * Mark the entry for `key` stale and revalidate it in the background.
 * No-op when the key is unknown, the entry has no data, or a fetch is
 * already inflight.
 */
export function invalidateResource(key: string): void {
  const entry = peekEntry(key);
  if (entry === undefined) return;
  const state = entry.stateSignal.peek();
  if (state.status === "pending" || state.data === undefined) return;
  entry.stateSignal.set({ status: "stale", data: state.data, error: state.error, updatedAt: state.updatedAt });
  void entry.refetch?.();
}