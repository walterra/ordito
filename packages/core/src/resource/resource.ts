/**
 * ordito resource — a keyed async data primitive with SWR semantics.
 *
 * A resource() call registers a cache entry (see cache.ts) and returns a
 * kernel-tracked read of its state. Effects that read a resource re-run
 * when it settles. Data is shared by key, kept across errors (stale-while-
 * revalidate), and revalidated in the background once the `swr` window
 * has passed.
 */

import type { Versioned } from "../kernel/signal.ts";
import {
  applyOptimisticWrite,
  forEachEntry,
  getEntry,
  invalidateEntry,
  peekEntry,
  type CacheEntry,
} from "./cache.ts";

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

/**
 * A reactive, keyed resource. Call it to read its state (tracked).
 *
 * Extends {@link Versioned}: a resource carries the kernel's subscription
 * surface (`subscribe` + monotonic `version`), passed through from its
 * internal state signal. External stores (React `useSyncExternalStore`,
 * Svelte stores, Vue refs) can subscribe directly —
 * `useSyncExternalStore(res.subscribe, res.peek)` — without a
 * tracked-read bridge through an effect. `set` is deliberately NOT part
 * of this surface: resource state is written only by the fetch pipeline
 * and `updateResource()`.
 */
export interface Resource<T> extends Versioned {
  /** Tracked read: records a dependency on the active collector. */
  (): ResourceState<T>;
  /** Untracked read. */
  peek(): ResourceState<T>;
  /**
   * True while ANY fetch is in flight — the initial load, a background
   * (swr-window) revalidation, and an explicit refresh() alike (#122,
   * react-query's `isFetching`). Flips down again when the fetch settles,
   * success or error. Carried as a separate reactive read rather than a
   * ResourceState field: a revalidation over fresh data must be
   * observable WITHOUT committing a state change, so data identity stays
   * stable across revalidations.
   */
  fetching: { (): boolean; peek(): boolean };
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
   *
   * With `swr: 0` a read that wakes on a fetch's own settle commit is
   * suppressed (#123): it re-reads data that just settled and answers with
   * no refetch. Any LATER tracked read is still expired by the zero-length
   * window and fires a background refetch — and with optimistic writes
   * (`mutation({ optimistic })`, `updateResource`) be CAREFUL: a refetch that
   * resolves after an optimistic write overwrites it — last-writer
   * semantics — which reads as "my optimistic update randomly reverts". While
   * a mutation's optimistic write is live its own invalidations and
   * swr-window reads hold the refetch (it fires when the run settles); opt
   * out per mutation with `mutation({ holdRevalidation: false })`. Standalone
   * `updateResource` writes are never protected: they are not transactions.
   * For keys that accept optimistic writes, prefer a nonzero window sized to
   * the server's settle time — e.g. a chat page streaming message deltas over
   * a connection while optimistic appends land client-side pins a 30s window
   * so background revalidation never races the stream.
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
  // Settle-pass read suppression (#123): a tracked read that wakes on the
  // fetch's own settle commit — the same effect pass — is a re-read of data
  // that just settled. With the default swr: 0 such a read is expired by
  // definition, and revalidating from inside the commit wakes the same pass
  // again: every fetch is answered by a background refetch (and, because the
  // stale mark commits too, the wake can cascade into an unbounded loop).
  // While the flag is up, reads return the settled state untouched — no
  // stale mark, no refetch. It closes on the microtask right after the
  // commit's scheduler flush, so ANY later read revalidates per the swr
  // window as before; refresh() and invalidateResource() bypass read()
  // entirely and are unaffected. Scoped to swr: 0 — a nonzero window is
  // unchanged.
  let settleQuiet = false;
  const entry: CacheEntry<T> = getEntry<T>(key, seeded
    ? { status: "fresh", data: options.initialData, error: undefined, updatedAt: clock() }
    : { status: "pending", data: undefined, error: undefined, updatedAt: 0 });

  /** Abort any inflight fetch and start a new one. */
  function startFetch(forced: boolean): Promise<ResourceState<T>> {
    entry.controller?.abort();
    const controller = new AbortController();
    entry.controller = controller;
    entry.forced = forced;
    // A fetch is inflight from this point: raise the flag before the fetch
    // starts (a superseded fetch never lowers it — the newer fetch keeps it
    // up; only settles and neutralizations clear it, see below).
    entry.fetchingSignal.set(true);
    // The bookkeeping fields are cleared BEFORE the state write is committed,
    // never after (a post-commit `finally` is too late). Subscribers that
    // observe the commit synchronously — a computed's eager refresh runs the
    // resource's read() right inside `stateSignal.set` — must see a consistent
    // entry: a fetch that has settled is no longer inflight. Clearing after
    // the write let a read during the commit skip its background revalidation
    // (the `inflight === undefined` guard saw a settled-but-not-yet-cleared
    // fetch), which could stick the entry at "stale" forever with nothing to
    // revalidate it and no later reader to wake it. Superseded (or cache
    // cleared) fetches never reach these branches (the controller check
    // fails), so they leave the newer fields alone.
    const promise = (async (): Promise<ResourceState<T>> => {
      try {
        const data = await fetcher(controller.signal);
        if (entry.controller === controller) {
          entry.updatedAt = clock();
          entry.inflight = undefined;
          entry.controller = undefined;
          entry.forced = false;
          // Lower the flag with the rest of the bookkeeping, BEFORE the state
          // commit, so a read made inside the commit sees a settled entry.
          entry.fetchingSignal.set(false);
          // Flag before the commit so reads made inside it (a computed's
          // eager refresh runs the resource's read synchronously during
          // stateSignal.set) stay suppressed; the clearing microtask is
          // queued after it, so the flush of the commit's own listeners —
          // the effect pass the settle wakes — runs while still flagged.
          settleQuiet = true;
          entry.stateSignal.set({
            status: "fresh",
            data,
            error: undefined,
            updatedAt: entry.updatedAt,
          });
          queueMicrotask(() => {
            settleQuiet = false;
          });
        }
      } catch (error) {
        if (entry.controller === controller) {
          const previous = entry.stateSignal.peek();
          entry.inflight = undefined;
          entry.controller = undefined;
          entry.forced = false;
          entry.fetchingSignal.set(false);
          entry.stateSignal.set({
            status: "errored",
            data: previous.data,
            error,
            updatedAt: entry.updatedAt,
          });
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
    // The settle pass (#123): a read woken by the fetch's own settle commit
    // does not revalidate — return the just-settled state untouched.
    if (settleQuiet && swr === 0) return state;
    // SWR window passed: mark stale (once) and revalidate in the background.
    // While a live optimistic write holds the entry, the stale mark stands
    // but the refetch is suppressed: the pending revalidation is recorded and
    // fires when the mutation run settles (see invalidateEntry).
    const expired = state.updatedAt > 0 && clock() - state.updatedAt > swr;
    if (expired) {
      if (state.status !== "stale") {
        state = { status: "stale", data: state.data, error: state.error, updatedAt: state.updatedAt };
        entry.stateSignal.set(state);
      }
      if (entry.optimisticHolds > 0) {
        entry.deferredRevalidation = true;
      } else if (
        state.status === "stale" &&
        entry.inflight === undefined &&
        clock() - entry.lastBackgroundAt > swr
      ) {
        entry.lastBackgroundAt = clock();
        startFetch(false);
      }
    }
    return state;
  };

  const api = read as Resource<T>;
  api.peek = () => entry.stateSignal.peek();
  // Read-only Signal surface: the tracked read and the untracked peek of the
  // entry's fetching flag, without exposing set/update — like Resource
  // itself, the flag is written only by the fetch pipeline.
  const fetching = (() => entry.fetchingSignal()) as Resource<T>["fetching"];
  fetching.peek = (): boolean => entry.fetchingSignal.peek();
  api.fetching = fetching;
  api.refresh = refresh;
  api.subscribe = (listener: () => void): (() => void) => entry.stateSignal.subscribe(listener);
  // Live getter, not a snapshot: Versioned semantics require `version` to
  // track the current kernel stamp for as long as the resource lives.
  Object.defineProperty(api, "version", {
    get: () => entry.stateSignal.version,
    enumerable: true,
  });
  Object.defineProperty(api, "key", { value: key, enumerable: true });
  entry.refetch = refresh;
  return api;
}

/**
 * Separator used by {@link resourceKey} to join key segments. Segments must
 * not contain this character (it is invisible control code U+001F).
 */
const KEY_SEPARATOR = "\u001f";

/**
 * A cache-key prefix for the introspection APIs: either a pre-serialized key
 * string, or an array of segments to serialize with {@link resourceKey}
 * (e.g. `["todos", "byDueDate"]`).
 */
export type ResourceKeyPrefix = string | ReadonlyArray<string | number>;

/**
 * Serialize key segments into a canonical resource-key string: the stringified
 * segments joined by the invisible U+001F separator. Build resource keys with
 * this so the prefix APIs ({@link listResourceKeys}, {@link peekResource},
 * {@link invalidateResources}) can match them:
 *
 * ```ts
 * const key = resourceKey("todos", "byDueDate", "2026-01-01", "2026-01-08");
 * resource(fetcher, { key });
 * invalidateResources(["todos", "byDueDate"]);
 * ```
 *
 * Segments are stringified with String(), so numbers and strings both work;
 * segments must not contain U+001F.
 */
export function resourceKey(...segments: ReadonlyArray<string | number>): string {
  return segments.map((segment) => String(segment)).join(KEY_SEPARATOR);
}

/** Serialize a prefix argument to its canonical string form. */
function serializePrefix(prefix: ResourceKeyPrefix): string {
  return typeof prefix === "string" ? prefix : resourceKey(...prefix);
}

/** A key matches a prefix when it equals it or its next segment starts with the separator. */
function matchesKeyPrefix(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(prefix + KEY_SEPARATOR);
}

/**
 * Enumerate the cache registry's keys, in insertion order. With a `prefix`,
 * only keys equal to it — or having it as a leading segment sequence (e.g.
 * `["todos", "byDueDate"]` against `resourceKey("todos", "byDueDate", ...)`,
 * a plain string prefix likewise) — are returned. Prefix matching is purely
 * structural: it says nothing about what an entry fetches or holds.
 */
export function listResourceKeys(prefix?: ResourceKeyPrefix): string[] {
  const base = prefix === undefined ? undefined : serializePrefix(prefix);
  const keys: string[] = [];
  forEachEntry((key) => {
    if (base === undefined || matchesKeyPrefix(key, base)) keys.push(key);
  });
  return keys;
}

/**
 * Untracked snapshot read of the data cached under the exact `key`: returns
 * the entry's current data without recording a dependency and without
 * triggering a fetch. Returns `undefined` when the key is unknown or when the
 * entry holds no data yet (pending / never settled). For status, error and
 * updatedAt alongside the data, read the Resource instance (`peek()`).
 */
export function peekResource<T>(key: string): T | undefined {
  const entry = peekEntry(key);
  if (entry === undefined) return undefined;
  return (entry.stateSignal.peek() as ResourceState<T>).data;
}

/**
 * PREFIX invalidation: every cache entry whose key starts with `prefix`
 * (same matching rules as {@link listResourceKeys}) is marked stale and
 * revalidated in the background. Returns how many entries were invalidated
 * (matched entries with settled data; pending entries with no data are
 * skipped, like exact-key invalidateResource).
 *
 * Prefix-hit semantics when fetchers differ: a prefix hit asserts nothing
 * about fetchers — entries under one prefix may have been created by
 * different resource() calls with different fetchers (different date
 * ranges, filters, endpoints). Invalidation therefore revalidates each hit
 * with its own fetcher — the refresh closure of the most recent resource()
 * created for that key — and never applies one entry's fetcher to another.
 * Hits with no fetch closure (e.g. provisional entries written by
 * updateResource alone, or entries whose resource was dropped) have nothing
 * to revalidate with and are only marked stale.
 */
export function invalidateResources(prefix: ResourceKeyPrefix): number {
  const base = serializePrefix(prefix);
  let invalidated = 0;
  forEachEntry((key, entry) => {
    if (matchesKeyPrefix(key, base) && invalidateEntry(entry)) invalidated += 1;
  });
  return invalidated;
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
  invalidateEntry(entry);
}