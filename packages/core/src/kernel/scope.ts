/**
 * Scopes: a lifetime for the nodes and effects created inside them.
 * Disposing a scope stops everything it owns — no leaks across routes,
 * components, or tests.
 */

export interface Scope {
  /** Run `fn` with this scope as the current one. */
  run<T>(fn: () => T): T;
  /** Register teardown; runs immediately if the scope is already disposed. */
  onDispose(cb: () => void): void;
  /** Dispose everything owned by this scope. Idempotent. */
  dispose(): void;
  readonly disposed: boolean;
}

let currentScope: Scope | null = null;

/** The scope effects/resources register with, or null. */
export function getCurrentScope(): Scope | null {
  return currentScope;
}

/** Create a new scope. */
export function effectScope(): Scope {
  let isDisposed = false;
  const disposals: Array<() => void> = [];

  const scope: Scope = {
    run<T>(fn: () => T): T {
      const previous = currentScope;
      currentScope = scope;
      try {
        return fn();
      } finally {
        currentScope = previous;
      }
    },
    onDispose(cb: () => void): void {
      if (isDisposed) cb();
      else disposals.push(cb);
    },
    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      for (const cb of disposals.splice(0)) cb();
    },
    get disposed(): boolean {
      return isDisposed;
    },
  };
  return scope;
}