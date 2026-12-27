import { getAsyncContext, runWithContext } from "./async-context.ts";
import { schedule } from "./scheduler.ts";
import { withCollector, type Collector, type Versioned } from "./signal.ts";
import { getCurrentScope } from "./scope.ts";
import { nextEffectId, notifyEffectRun } from "./trace.ts";

/** A running reactive computation with a lifecycle. */
export interface Effect {
  /** Stop tracking and run cleanup. Idempotent. */
  dispose(): void;
  /** Stop re-running on changes (changes during pause are dropped). */
  pause(): void;
  /** Resume re-running on changes. */
  resume(): void;
}

/**
 * Run `fn` now, tracking its reads; re-run it (batched) whenever a
 * dependency changes. `onCleanup(cb)` registers teardown that runs before
 * each re-run and on dispose. Effects created inside a scope are disposed
 * with it.
 *
 * Async context: the effect captures the context active at CREATION time
 * (see `async-context.ts`) and every later body run — including scheduled
 * re-runs from a signal write — executes inside that context, so OTEL
 * correlation established around creation survives scheduling. With no
 * context active the capture is `undefined` and runs are unwrapped.
 */
export function effect(fn: (onCleanup: (cb: () => void) => void) => void): Effect {
  let disposed = false;
  let paused = false;
  let deps: Array<() => void> = [];
  let userCleanup: (() => void) | undefined;
  const id = nextEffectId();
  let runs = 0;
  // The context carrier active when this effect was created (undefined when
  // none is active — the zero-overhead path below stays unwrapped).
  const capturedContext = getAsyncContext() ?? undefined;

  const collector: Collector = {
    track(node: Versioned): void {
      deps.push(node.subscribe(() => schedule(run)));
    },
  };

  function run(): void {
    if (disposed || paused) return;
    for (const off of deps) off();
    deps = [];
    if (userCleanup) {
      const cleanup = userCleanup;
      userCleanup = undefined;
      cleanup();
    }
    const body = (): void => {
      withCollector(collector, () => {
        fn((cb) => {
          userCleanup = cb;
        });
      });
    };
    // Restore the creation-time context around the body when one was
    // captured; when none was, run unwrapped (early-out, no wrapping cost).
    if (capturedContext !== undefined) runWithContext(capturedContext, body);
    else body();
    runs += 1;
    notifyEffectRun(id, runs, capturedContext ?? null);
  }

  const api: Effect = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const off of deps) off();
      deps = [];
      if (userCleanup) {
        const cleanup = userCleanup;
        userCleanup = undefined;
        cleanup();
      }
    },
    pause(): void {
      paused = true;
    },
    resume(): void {
      paused = false;
    },
  };

  run();
  getCurrentScope()?.onDispose(() => api.dispose());
  return api;
}