/**
 * ordito kernel — the effect-run trace hook.
 *
 * Internal: devtools subscribes here to observe effect body executions
 * ("changing X wakes exactly {Y}"). Every effect gets a monotonic id when
 * it is created; listeners are notified whenever an effect body runs.
 * With no listener registered, notification is an empty call — tracing
 * costs nothing unless a trace is active. Nothing here wraps or
 * monkey-patches {@link effect}; the kernel calls this hook directly.
 */

/** What happened at one effect body execution. */
export interface EffectRunInfo {
  /** Monotonic id assigned to the effect when it was created. */
  readonly id: number;
  /** Which execution of this effect this is, counting from its first run. */
  readonly run: number;
  /**
   * The async-context carrier active during the body (see
   * `src/kernel/async-context.ts`), or `null` when none was active.
   * Devtools use it to attribute effect runs to interactions/traces.
   */
  readonly context: unknown;
}

/** Receives one effect body execution. */
export type EffectRunListener = (info: EffectRunInfo) => void;

const listeners = new Set<EffectRunListener>();

let nextId = 1;

/** Claim the next monotonic effect id. Internal — called by `effect()`. */
export function nextEffectId(): number {
  return nextId++;
}

/**
 * Register a listener notified whenever an effect body runs. Returns an
 * unsubscribe function. Internal — used by devtools.
 */
export function onEffectRun(listener: EffectRunListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Announce an effect body run. Internal — called by `effect()`. Early-outs
 * when no listener is registered, so an app without tracing pays nothing.
 */
export function notifyEffectRun(id: number, run: number, context: unknown): void {
  if (listeners.size === 0) return;
  for (const listener of [...listeners]) listener({ id, run, context });
}