import { getAsyncContext, runWithContext } from "./async-context.ts";
import { getCurrentErrorBoundary } from "./boundary.ts";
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
 *
 * Error containment: an effect created inside an error boundary (see
 * `boundary.ts` / `src/dom/error-boundary.ts`) reports body errors — from
 * its first run or any later run — to that boundary instead of rethrowing;
 * the rest of the flush continues. Outside any boundary the error surfaces
 * to the caller exactly as before.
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
  // The error boundary active when this effect was created, if any; body
  // errors are offered to it instead of rethrowing (containment seam).
  const boundary = getCurrentErrorBoundary();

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
    try {
      // Restore the creation-time context around the body when one was
      // captured; when none was, run unwrapped (early-out, no wrapping).
      if (capturedContext !== undefined) runWithContext(capturedContext, body);
      else body();
    } catch (error) {
      // Containment: a boundary active at creation may contain the error;
      // when it does, the flush continues with the next job. With no
      // boundary (or a boundary that declines) the error rethrows.
      if (boundary !== null && boundary.catch(error)) return;
      throw error;
    }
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