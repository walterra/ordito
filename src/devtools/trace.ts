/**
 * ordito devtools — graph tracing (the FCTS primitive).
 *
 * {@link startTracing} records every effect body execution and every
 * observed DOM mutation, turning "changing X wakes exactly {Y}" and
 * wasted-update budgets into testable assertions. Effect runs come from the
 * kernel trace hook — effects are never wrapped or monkey-patched — and DOM
 * writes are counted from a `MutationObserver` over the document, only when
 * a document exists. When no trace is active the kernel pays nothing.
 *
 * Not exported from the package root yet; the maintainer wires public
 * exports after review.
 */

import { onEffectRun } from "../kernel/trace.ts";

/** A live recording of effect-run and DOM-write counts. */
export interface Trace {
  /** Total effect body executions since tracing started (or last reset). */
  effectRuns(): number;
  /** Effect executions grouped by effect id, ordered by first-seen id. */
  runsPerEffect(): number[];
  /**
   * DOM mutation records observed (types `childList`, `attributes`,
   * `characterData`) via `MutationObserver`; `0` when there is no document
   * (pure-Node contexts).
   *
   * NOTE: the counting rule is mutation RECORDS, not affected target nodes:
   * one record can cover many changed nodes (e.g. a subtree insertion).
   * Delivery is asynchronous (microtask), so read this after the task that
   * caused the mutations has settled.
   */
  domWrites(): number;
  /** Zero all counters. */
  reset(): void;
  /** Unsubscribe listeners and disconnect the observer. Idempotent. */
  stop(): void;
}

/**
 * Start recording. Multiple traces may coexist; each owns its listeners and
 * observer.
 */
export function startTracing(): Trace {
  /** Effect id -> executions since start/last reset. Map keeps first-seen order. */
  const runsById = new Map<number, number>();
  let effectRunCount = 0;
  let domWriteCount = 0;
  let stopped = false;

  const off = onEffectRun(({ id }) => {
    effectRunCount += 1;
    runsById.set(id, (runsById.get(id) ?? 0) + 1);
  });

  // The observer must come from the document's own window: a test/host
  // context may set `document` without installing MutationObserver globally,
  // and pure-Node contexts have neither.
  let observer: MutationObserver | null = null;
  const view = typeof document !== "undefined" ? document.defaultView : null;
  if (view !== null && typeof view.MutationObserver === "function") {
    observer = new view.MutationObserver((records) => {
      domWriteCount += records.length;
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
  }

  return {
    effectRuns(): number {
      return effectRunCount;
    },
    runsPerEffect(): number[] {
      // Map iteration order is first-seen insertion order.
      return [...runsById.values()];
    },
    domWrites(): number {
      return domWriteCount;
    },
    reset(): void {
      effectRunCount = 0;
      domWriteCount = 0;
      runsById.clear();
      // Drop mutations that happened but were not delivered yet, so a reset
      // really starts from zero.
      observer?.takeRecords();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      off();
      observer?.disconnect();
    },
  };
}