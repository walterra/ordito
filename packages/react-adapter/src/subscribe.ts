/**
 * subscribeViaEffect — the generic building block for framework reactivity:
 * subscribe to any ordito tracked read and get an onChange per kernel flush.
 *
 * The kernel scheduler dedupes effect re-runs per flush (one job reference
 * in the scheduler queue), so coalescing — one onChange per kernel flush —
 * comes for free: N writes in one batch produce ONE onChange, not N.
 *
 * Prefer the Versioned subscription surface (subscribe + peek) for ordito
 * nodes that expose it (Signal, Resource, Mutation.pending): the hooks in
 * this package do, because an untracked peek() can never revalidate. A
 * tracked read passed here CAN fire a background refetch once the swr
 * window has passed (see the README's swr-window section) — that is the
 * intended behavior for graph-style reactivity, but not for store-shaped
 * adapters.
 */

import { effect } from "@orditojs/core";

/**
 * Track `read` and call `onChange` whenever it re-runs (at most once per
 * kernel flush). The first run establishes tracking only — `onChange` fires
 * on subsequent changes, never for the initial value. Call the returned
 * function to stop: tracking is disposed and `onChange` stops firing.
 */
export function subscribeViaEffect(read: () => unknown, onChange: () => void): () => void {
  let disposed = false;
  let settled = false;
  const handle = effect(() => {
    read();
    if (!settled) {
      settled = true;
      return;
    }
    if (!disposed) onChange();
  });
  return () => {
    if (disposed) return;
    disposed = true;
    handle.dispose();
  };
}