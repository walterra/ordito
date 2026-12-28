/**
 * ordito mutation — an imperative async action wired into the reactive
 * graph: a tracked `pending` read, and SWR revalidation of resources on
 * success.
 */

import { signal, type Versioned } from "../kernel/signal.ts";
import {
  acquireOptimisticHold,
  applyOptimisticWrite,
  peekEntry,
  releaseOptimisticHold,
  rollbackOptimisticWrite,
} from "./cache.ts";
import type { Resource, ResourceState } from "./resource.ts";

let nextId = 0;

/**
 * The optimistic write API handed to a mutation()'s `optimistic` hook.
 */
export interface OptimisticContext {
  /**
   * Write `patcher(previous)` into the cache entry under the exact `key`,
   * waking readers immediately — dependent UI sees the new value before the
   * server responds. The state under `key` is snapshotted on the run's first
   * write to it and restored (rolled back) if the mutation fails.
   *
   * When no entry exists for `key`, a provisional entry is created (status
   * "pending", patched data visible immediately); see updateResource().
   */
  update<T>(key: string, patcher: (previous: T | undefined) => T | undefined): void;
}

/** Options for mutation(). */
export interface MutationOptions<I> {
  /** Resources to revalidate (SWR) after a successful run. */
  invalidates?: Array<Resource<unknown>>;
  /** Called with true when the mutation starts, false when the last concurrent run ends. */
  onPending?: (pending: boolean) => void;
  /** Stable identity (auto-generated when omitted). */
  key?: string;
  /**
   * While this run's optimistic writes are live, hold background
   * revalidation of the written keys: swr-window reads and invalidations
   * mark those entries stale WITHOUT refetching (a concurrent refetch that
   * resolves over a live optimistic write would clobber it), and the first
   * write aborts any fetch already in flight for the key. The entry
   * revalidates when the run settles: on success the normal invalidation
   * flow proceeds (server truth settles over the committed optimistic
   * value); on failure the rollback's revalidation restores the truth.
   * Default true. Set false to opt out and keep the immediate behavior:
   * reads and invalidations refetch at once, a late refetch settle can
   * clobber a live optimistic value, and rollbacks do not revalidate.
   */
  holdRevalidation?: boolean;
  /**
   * Called synchronously when the run starts, before `fn`, with the
   * optimistic write context. Writes made through `ctx.update` land in the
   * cache immediately (UI toggles flip before the server answers) and are
   * snapshotted for rollback.
   *
   * On success the normal invalidation flow reconciles: resources in
   * `invalidates` revalidate and their fetches settle over the optimistic
   * values with server truth — the optimistic value stays visible until the
   * fresh data settles, so nothing flickers, and no optimistic field is
   * clobbered before the server has spoken. On failure, every write of the
   * run is rolled back to the snapshot taken at the run's start, and the
   * rolled-back keys revalidate to restore the truth.
   *
   * While a write is live (from the first `ctx.update` until the run
   * settles), the written keys are held against background revalidation —
   * see `holdRevalidation` — so a slow refetch cannot settle over the
   * optimistic value mid-run.
   *
   * Concurrent runs compose independently: each run snapshots a key on its
   * first write to it, so a rollback restores the state as of the failing
   * run's start — including optimistic values written by concurrent runs
   * that started later. Last-writer semantics apply to the same key: the
   * latest write wins, and a rollback is itself a write — when an earlier
   * run fails after a later run has written the key, the earlier run's
   * rollback overwrites the later run's value. Revalidation held for a key
   * stays held until the LAST live write to it settles.
   *
   * Note: on success only resources listed in `invalidates` revalidate;
   * optimistically written keys that are not invalidated keep their
   * optimistic value until something else revalidates them (unless a
   * revalidation was deferred for the key during the run).
   */
  optimistic?: (input: I, ctx: OptimisticContext) => void;
}

/** A mutation with a tracked pending read. */
export interface Mutation<I, O> {
  /**
   * Await `fn(input)`; on success fire `invalidates` and resolve with the
   * output. On failure the error rethrows and nothing is invalidated; if an
   * `optimistic` hook wrote anything during this run, all of its writes are
   * rolled back to their pre-run snapshots. Concurrent runs are allowed.
   */
  run(input: I): Promise<O>;
  /**
   * Tracked read of the pending flag, plus a subscription surface for
   * external adapters: {@link Versioned} (`subscribe` + monotonic
   * `version`) on top of the existing `()`/`peek()` reads.
   *
   * The writers (`set`, `update`) are deliberately excluded: the mutation
   * owns the pending flag's transitions (true when a run starts, false
   * when the last concurrent run ends), and a consumer writing it would
   * corrupt that bookkeeping. An external store subscribes with
   * `pending.subscribe` and reads with `pending.peek()`.
   */
  readonly pending: Versioned & { (): boolean; peek(): boolean };
  /** Stable identity of this mutation. */
  readonly key: string;
}

/**
 * Create a mutation around `fn`.
 */
export function mutation<I, O = void>(
  fn: (input: I) => Promise<O> | O,
  opts?: MutationOptions<I>,
): Mutation<I, O> {
  const options = opts ?? {};
  const key = options.key ?? `mutation:${++nextId}`;
  const pending = signal(false);
  let active = 0;

  async function run(input: I): Promise<O> {
    if (active === 0) {
      pending.set(true);
      options.onPending?.(true);
    }
    active += 1;
    const hold = options.holdRevalidation ?? true;
    // Pre-write snapshot of each key this run writes, taken on the run's
    // first write to that key, so concurrent runs compose: rollback restores
    // the state as of this run's start, not the original baseline.
    const snapshots = new Map<string, ResourceState<unknown> | undefined>();
    const ctx: OptimisticContext = {
      update<T>(key: string, patcher: (previous: T | undefined) => T | undefined): void {
        if (!snapshots.has(key)) {
          snapshots.set(key, peekEntry(key)?.stateSignal.peek() as ResourceState<unknown> | undefined);
          // Hold the key against background revalidation while this run's
          // write is live (first hold aborts an inflight fetch for the key).
          if (hold) acquireOptimisticHold(key);
        }
        applyOptimisticWrite(key, patcher);
      },
    };
    try {
      options.optimistic?.(input, ctx);
      const output = await fn(input);
      // The run settles: release the holds first. Entries whose
      // revalidation was deferred while held revalidate now; the
      // invalidation list then fires as usual, its fetches settling over
      // the committed optimistic values with server truth.
      if (hold) {
        for (const key of snapshots.keys()) releaseOptimisticHold(key, false);
      }
      // SWR revalidation; refresh() resolves (never rejects) with the settled state.
      for (const res of options.invalidates ?? []) void res.refresh();
      return output;
    } catch (error) {
      // Roll back every optimistic write of this run (last-writer semantics
      // apply to rollbacks too — see the `optimistic` option docs), then
      // revalidate the rolled-back keys so the server truth takes over.
      // While another run still holds a key, its revalidation stays held.
      for (const [key, snapshot] of snapshots) {
        rollbackOptimisticWrite(key, snapshot);
        if (hold) releaseOptimisticHold(key, true);
      }
      throw error;
    } finally {
      active -= 1;
      if (active === 0) {
        pending.set(false);
        options.onPending?.(false);
      }
    }
  }

  return { run, pending, key };
}