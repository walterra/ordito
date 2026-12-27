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
 */
export function effect(fn: (onCleanup: (cb: () => void) => void) => void): Effect {
  let disposed = false;
  let paused = false;
  let deps: Array<() => void> = [];
  let userCleanup: (() => void) | undefined;
  const id = nextEffectId();
  let runs = 0;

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
    withCollector(collector, () => {
      fn((cb) => {
        userCleanup = cb;
      });
    });
    runs += 1;
    notifyEffectRun(id, runs);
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