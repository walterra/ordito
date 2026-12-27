/**
 * ordito devtools — the FCTS conformance harness.
 *
 * Design plan §8: conformance is a set of RUNNABLE assertions users apply to
 * their own apps — "changing X wakes exactly {Y}", "this update costs at most
 * N DOM writes". This module is the assertion layer on top of the tracing
 * primitive ({@link startTracing}, v0.4): no monkey-patching, no kernel
 * hooks of its own — every observation comes from a `Trace`.
 *
 * {@link assertSelectiveWake} asserts that waking one input runs exactly the
 * named effects. {@link assertDomWriteBudget} asserts that one update costs
 * at most N DOM mutation records.
 *
 * Both helpers are ASYNC and return `Promise<Trace>`: effects triggered by a
 * wake are scheduled (microtask-flushed by the scheduler unless the caller
 * batches), and MutationObserver records are delivered asynchronously, so
 * the harness awaits the microtask queue around the wake window and reads
 * every counter only after that flush. Failure messages are precise even so:
 * they name the case, the expected and actual woken sets, and per-effect run
 * counts.
 *
 * Run-detection rule (assertSelectiveWake):
 * - The keys of the readers object identify effects by POSITION: the i-th
 *   key corresponds to the i-th effect created during `setup` (effects run
 *   their body once at creation, so setup produces exactly one run
 *   signature per effect, in creation order). `setup` must create exactly as
 *   many effects as there are keys — a mismatch throws immediately.
 * - The harness resets the trace before `setup` so every run signature in it
 *   belongs to this case, snapshots the cumulative per-effect counts, runs
 *   `wake`, flushes, and snapshots again. An effect "ran" during the wake
 *   window iff its cumulative count increased (batch-coalesced re-runs count
 *   once, no matter how many writes the batch contained). Effects that never
 *   run at all (e.g. created `pause()`d, so they never appear in the trace)
 *   are simply not counted as woken — but if their absence shifts the
 *   positional mapping, the setup/key-count check throws.
 * - Effects that appear DURING the wake window but were not created in
 *   setup are reported as unnamed (`effect#n`) and fail the assertion, since
 *   only the named expectations are allowed.
 *
 * Trace ownership: when the harness creates the trace itself it stops it on
 * failure and hands it back to the caller on success (the caller may inspect
 * or `stop()` it). A caller-owned (shared) trace is never stopped or reset
 * outside the case's own window — but note the harness DOES reset the trace
 * it was given at the start of a case, so do not share one trace between
 * concurrently running cases.
 */

import { startTracing, type Trace } from "./trace.ts";

/**
 * A selective-wakeup case: name the effects of interest, wake one input, and
 * assert exactly the named effects ran.
 */
export interface WakeCase {
  /** Human-readable case name (used in failure messages). */
  readonly name: string;
  /**
   * Build the graph and return one reader-thunk per effect of interest, keyed
   * by name. The harness traces, runs `wake`, then checks which effects ran.
   * Effects are identified by their POSITION in the returned object
   * (insertion order): the i-th key must correspond to the i-th effect
   * created during `setup` — effects run once at creation, so creation order
   * IS the mapping, and `setup` must create exactly as many effects as there
   * are keys. The thunks themselves are ordered markers (callers may use
   * them to read the bound signals; the harness never calls them).
   */
  readonly setup: () => Record<string, () => unknown>;
  /** Trigger the change under test (after setup has settled). */
  readonly wake: () => void;
  /** Exactly these keys must have run; all other setup effects must NOT have run. */
  readonly expectWoken: readonly string[];
}

/** Await the microtask queue twice: scheduler flush, then observer delivery. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

/**
 * Assert selective wakeup. Throws an Error (message includes the case name,
 * the expected and actual woken sets, and per-effect run counts) when the
 * wake set is wrong. Returns the Trace it used (callers may `stop()` it, or
 * pass a shared trace — which is never stopped by the harness).
 */
export async function assertSelectiveWake(
  c: WakeCase,
  trace?: Trace,
): Promise<Trace> {
  const owned = trace === undefined;
  const t = trace ?? startTracing();
  const fail = (message: string): never => {
    if (owned) t.stop();
    throw new Error(message);
  };

  // Isolation: run signatures must come only from this case. Resetting a
  // shared trace here also pins the positional mapping to this case's
  // effects (first-seen order within the trace).
  t.reset();

  const readers = c.setup();
  const keys = Object.keys(readers);

  // Let any effect re-runs scheduled during setup land before snapshotting.
  await settle();

  const before = t.runsPerEffect();
  if (before.length !== keys.length) {
    fail(
      `ordito: selective-wake case "${c.name}" cannot be checked: setup produced ${String(before.length)} effect run signature(s), but the readers object has ${String(keys.length)} key(s). Each key must correspond, in insertion order, to exactly one effect created during setup.`,
    );
  }

  const unknownExpectations = c.expectWoken.filter((name) => !keys.includes(name));
  if (unknownExpectations.length > 0) {
    fail(
      `ordito: selective-wake case "${c.name}" expects unknown effect name(s): {${unknownExpectations.join(", ")}}; the readers object knows {${keys.join(", ")}}`,
    );
  }

  try {
    c.wake();
  } catch (error) {
    if (owned) t.stop();
    throw error;
  }
  await settle();

  const after = t.runsPerEffect();

  const woken: string[] = [];
  const silent: string[] = [];
  const deltas: string[] = [];
  keys.forEach((name, i) => {
    const baseline = before[i] ?? 0;
    const current = after[i] ?? baseline;
    const delta = current - baseline;
    deltas.push(`${name}=+${String(delta)}`);
    if (delta > 0) woken.push(name);
    else silent.push(name);
  });
  // Effects first seen DURING the wake window: created outside setup (or
  // paused during it). Report by trace position; they always fail the case.
  const extras: string[] = [];
  for (let i = before.length; i < after.length; i += 1) {
    extras.push(`effect#${String(i)}=+${String(after[i] ?? 0)}`);
  }

  const wokenUnexpected = woken.filter((name) => !c.expectWoken.includes(name));
  const wokenMissing = c.expectWoken.filter((name) => !woken.includes(name));

  if (wokenUnexpected.length > 0 || wokenMissing.length > 0 || extras.length > 0) {
    const lines = [
      `ordito: selective-wake assertion failed for case "${c.name}"`,
      `  expected woken: {${c.expectWoken.join(", ")}}`,
      `  actual woken: {${woken.join(", ")}}`,
    ];
    if (wokenUnexpected.length > 0) {
      lines.push(`  woken but not expected: {${wokenUnexpected.join(", ")}}`);
    }
    if (wokenMissing.length > 0) {
      lines.push(`  expected but silent: {${wokenMissing.join(", ")}}`);
    }
    if (extras.length > 0) {
      lines.push(
        `  unexpected effects (not created during setup): {${extras.join(", ")}}`,
      );
    }
    lines.push(`  runs during the wake window: {${deltas.join(", ")}}`);
    lines.push(`  silent effects: {${silent.join(", ")}}`);
    fail(lines.join("\n"));
  }

  return t;
}

/**
 * Assert an update costs at most `maxDomWrites` DOM mutation records.
 * `render` runs first (the harness awaits the microtask flush), then the
 * trace is reset so the budget window starts at zero, `mutate` runs, the
 * flush is awaited, and `domWrites()` is compared against the budget.
 * Throws an Error with the case name and the actual count when over budget.
 *
 * Pure-Node contexts (no `document`) SKIP the DOM assertion: `render` and
 * `mutate` still run, but no budget is checked, because `domWrites()` is 0
 * there (the tracing observer needs a document). Returns the Trace it used;
 * a caller-owned trace is never stopped, and a harness-owned one is stopped
 * only on failure (on success the caller may inspect or stop it).
 */
export async function assertDomWriteBudget(
  name: string,
  render: () => unknown,
  mutate: () => void,
  maxDomWrites: number,
  trace?: Trace,
): Promise<Trace> {
  const owned = trace === undefined;
  const t = trace ?? startTracing();

  try {
    render();
  } catch (error) {
    if (owned) t.stop();
    throw error;
  }
  await settle();

  // Pure-Node contexts cannot observe mutations at all: skip the DOM
  // assertion (domWrites() is 0 there, so the budget would be vacuous).
  if (typeof document === "undefined") return t;

  // Start the budget window at zero: drops counters AND undelivered
  // mutation records from render/mount, so only `mutate` is charged.
  t.reset();
  try {
    mutate();
  } catch (error) {
    if (owned) t.stop();
    throw error;
  }
  await settle();

  const actual = t.domWrites();
  if (actual > maxDomWrites) {
    if (owned) t.stop();
    throw new Error(
      `ordito: DOM write budget exceeded for "${name}": ${String(actual)} mutation record(s), budget ${String(maxDomWrites)}`,
    );
  }
  return t;
}