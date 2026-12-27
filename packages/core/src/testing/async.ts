/**
 * ordito testing — deterministic settling: no sleeps, no flaky timers.
 *
 * ordito schedules effect re-runs on the microtask queue (or drains them
 * synchronously at the end of a `batch`). {@link settle} drives that queue
 * to quiescence deterministically:
 *
 * - Each turn awaits one microtask (letting already-scheduled kernel flushes
 *   and promise continuations run), then drains whatever the kernel scheduler
 *   still holds via an empty `batch()` — `drain()` inside the kernel loops
 *   until synchronous cascades are exhausted too.
 * - Activity is observed through the kernel's effect-run trace hook (the
 *   same one devtools uses — no monkey-patching), so a turn counts as busy
 *   when an effect body ran during it.
 * - `settle` returns after {@link IDLE_TURNS} consecutive quiet turns
 *   (quiescence) — it never waits a fixed number of ms, and it never
 *   returns while the graph is still settling. If the graph keeps scheduling
 *   work beyond {@link MAX_TURNS} turns (a cascading cycle), `settle` throws
 *   instead of hanging, so a broken test fails loudly.
 *
 * {@link waitFor} is built on `settle`: poll the predicate only after the
 * graph has fully settled, so an assertion that lands observes a complete
 * state. The optional `timeout` is a wall-clock WATCHDOG (checked after each
 * settled poll, never slept on) — it exists to fail a stuck test, not to
 * pace the loop.
 */

import { batch } from "../kernel/scheduler.ts";
import { onEffectRun } from "../kernel/trace.ts";

/** Hard cap on settle turns: beyond it the graph is treated as non-quiescent. */
const MAX_TURNS = 1000;

/** Consecutive effect-quiet turns after which the graph counts as settled. */
const IDLE_TURNS = 2;

/**
 * Await the kernel scheduler and the microtask queue until the reactive
 * graph is quiescent: every scheduled effect re-run (including cascades and
 * effects woken by promises that resolved meanwhile) has completed. Pure
 * async — no timers. Throws when the graph never settles (a runaway
 * cascading effect), rather than hanging the test.
 */
export async function settle(): Promise<void> {
  // Activity is observed through the kernel's effect-run hook — the same
  // observation devtools uses; with no effect running, nothing is scheduled.
  let runs = 0;
  const off = onEffectRun(() => {
    runs += 1;
  });
  try {
    let idle = 0;
    for (let turn = 0; turn < MAX_TURNS; turn += 1) {
      await Promise.resolve();
      const before = runs;
      // Drain whatever the scheduler holds; an empty queue is a no-op.
      batch(() => {});
      if (runs === before) {
        idle += 1;
        if (idle >= IDLE_TURNS) return;
      } else {
        idle = 0;
      }
    }
    throw new Error(
      `ordito testing: settle() did not reach quiescence after ${String(MAX_TURNS)} turns — the graph keeps scheduling effect runs (a cascading effect?). Fix the cycle or raise the turn budget; tests must stay deterministic.`,
    );
  } finally {
    off();
  }
}

/** Options for {@link waitFor}. */
export interface WaitForOptions {
  /**
   * Wall-clock budget in ms for the whole wait (default 1000). A watchdog
   * checked after each settled poll — never a sleep — so a healthy wait
   * ends the instant its predicate lands, and a stuck one fails the test
   * instead of hanging CI.
   */
  readonly timeout?: number;
}

/**
 * Poll `predicate` after every {@link settle} until it returns a truthy
 * value, which `waitFor` resolves with. Built for async state that lands on
 * its own — an injectable deferred fetcher, a `resource()` settling, a
 * mutation flipping `pending` — so the assertion reads like
 * `@testing-library`'s `waitFor` but polls a settled graph instead of
 * sleeping:
 *
 * ```ts
 * resolveFetch("hello");
 * await waitFor(() => container.textContent?.includes("hello"));
 * ```
 *
 * A predicate that throws is retried like a false one; when the timeout
 * expires the thrown error (if any) is reported in the failure message.
 */
export async function waitFor<T>(
  predicate: () => T | Promise<T>,
  options: WaitForOptions = {},
): Promise<T> {
  const timeout = options.timeout ?? 1000;
  const deadline = Date.now() + timeout;
  let lastError: { readonly error: unknown } | undefined;
  for (;;) {
    await settle();
    try {
      const value = await predicate();
      if (value) return value;
      lastError = undefined;
    } catch (error) {
      lastError = { error };
    }
    if (Date.now() >= deadline) {
      const detail =
        lastError === undefined
          ? ""
          : ` (last predicate error: ${String(lastError.error)})`;
      throw new Error(
        `ordito testing: waitFor timed out after ${String(timeout)}ms${detail}`,
      );
    }
  }
}