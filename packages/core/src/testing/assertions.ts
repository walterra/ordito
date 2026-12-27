/**
 * ordito testing — tracing-flavored assertions.
 *
 * Re-exports of the devtools tracing surface, so a test can state
 * "this interaction woke exactly these effects" through the testing API
 * without importing devtools paths:
 *
 * - {@link startTracing} records every effect body execution and DOM
 *   mutation record; pair it with {@link settle} to count what one
 *   interaction cost:
 *
 * ```ts
 * const trace = startTracing();
 * userEvent.click(button);
 * await settle();
 * assert.equal(trace.effectRuns(), 1); // the interaction woke exactly one effect
 * trace.stop();
 * ```
 *
 * - {@link assertSelectiveWake} asserts that waking one input ran exactly
 *   the named effects (and nothing else), with precise failure messages.
 * - {@link assertDomWriteBudget} asserts one update costs at most N DOM
 *   mutation records.
 *
 * Full semantics (positional effect mapping, batching, trace ownership) live
 * in `src/devtools/conformance.ts` and `src/devtools/trace.ts`; these
 * re-exports are the same functions, unmodified.
 */

export { startTracing, type Trace } from "../devtools/trace.ts";
export {
  assertSelectiveWake,
  assertDomWriteBudget,
  type WakeCase,
} from "../devtools/conformance.ts";