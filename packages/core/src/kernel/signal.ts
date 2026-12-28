/**
 * ordito kernel — the reactive graph.
 *
 * Nodes carry a monotonic `version` stamp. Reads are tracked by the active
 * {@link Collector}; derivations are pull-based (memoized, recomputed only
 * when observed and only when a dependency changed). Writes notify
 * subscribers; effects re-run on the scheduler, batched.
 */

// Instance identity guard (#103): pulls the dual-copy detection in at the
// kernel's base module, so every entry point of the package evaluates it.
import "./identity.ts";

/** A node that notifies subscribers when its value may have changed. */
export interface Versioned {
  /** Monotonic counter, bumped on every committed change. */
  readonly version: number;
  /** Register an untracked listener. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** A reactive value with tracked and untracked reads. */
export interface Signal<T> extends Versioned {
  /** Tracked read: records a dependency on the active collector. */
  (): T;
  /** Untracked read. */
  peek(): T;
  /** Write. A no-op when `Object.is(next, current)`. */
  set(value: T): void;
  /** Write derived from the previous value. */
  update(fn: (previous: T) => T): void;
}

/** A memoized, pull-based derivation. */
export interface Computed<T> extends Versioned {
  /** Tracked read; recomputes only when dirty. */
  (): T;
  /** Untracked read. */
  peek(): T;
}

/** Receives the reads made while a computation is active. */
export interface Collector {
  /** Record a dependency on `node`. */
  track(node: Versioned): void;
}

let collector: Collector | null = null;

/** Swap the active collector for the duration of `fn`. Internal. */
export function withCollector<T>(next: Collector | null, fn: () => T): T {
  const previous = collector;
  collector = next;
  try {
    return fn();
  } finally {
    collector = previous;
  }
}

/** Run `fn` without recording any reads. */
export function untrack<T>(fn: () => T): T {
  return withCollector(null, fn);
}

/** Create a writable signal node. */
export function signal<T>(initial: T): Signal<T> {
  let value = initial;
  let version = 0;
  const listeners = new Set<() => void>();

  const read = (): T => {
    collector?.track(read as unknown as Versioned);
    return value;
  };

  const node = read as unknown as Signal<T>;
  node.peek = () => value;
  node.set = (next: T): void => {
    if (Object.is(next, value)) return;
    value = next;
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  node.update = (fn: (previous: T) => T): void => {
    node.set(fn(value));
  };
  Object.defineProperty(node, "version", {
    get: () => version,
    enumerable: true,
  });
  node.subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return node;
}

/** Create a pull-based derivation: runs only when observed, and only when a dependency changed. */
export function computed<T>(fn: () => T): Computed<T> {
  let value: T;
  let hasValue = false;
  let version = -1;
  let dirty = true;
  let computing = false;
  const listeners = new Set<() => void>();
  let deps: Array<() => void> = [];

  const releaseDeps = (): void => {
    for (const off of deps) off();
    deps = [];
  };

  const propagate = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const refresh = (): T => {
    if (computing) {
      throw new Error("ordito: circular dependency detected in computed()");
    }
    if (dirty || !hasValue) {
      const self: Collector = {
        track: (node: Versioned): void => {
          deps.push(node.subscribe(onDependency));
        },
      };
      computing = true;
      releaseDeps();
      let next: T;
      try {
        next = withCollector(self, fn);
      } finally {
        computing = false;
      }
      dirty = false;
      if (!hasValue || !Object.is(next, value)) {
        value = next;
        hasValue = true;
        version += 1;
      }
    }
    return value;
  };

  /**
   * Dependency changed. If a value is already computed, recompute eagerly
   * so dependents only wake when the result actually changed; otherwise
   * stay dirty and let the next read pull.
   */
  const onDependency = (): void => {
    if (!hasValue || dirty || computing) {
      dirty = true;
      return;
    }
    const versionBefore = version;
    dirty = true;
    try {
      refresh();
    } catch {
      dirty = true; // readers rethrow on next pull
      return;
    }
    if (version !== versionBefore) propagate();
  };

  const read = (): T => {
    collector?.track(read as unknown as Versioned);
    return refresh();
  };

  const node = read as unknown as Computed<T>;
  node.peek = () => untrack(refresh);
  Object.defineProperty(node, "version", {
    get: () => {
      refresh();
      return version;
    },
    enumerable: true,
  });
  node.subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return node;
}