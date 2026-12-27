import { test } from "node:test";
import assert from "node:assert/strict";
import { signal, computed, untrack } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { effectScope } from "../src/kernel/scope.ts";

test("signal: tracked reads, writes, versions", () => {
  const count = signal(0);
  assert.equal(count(), 0);
  assert.equal(count.version, 0);
  count.set(1);
  assert.equal(count(), 1);
  assert.equal(count.version, 1);
  count.update((n) => n + 1);
  assert.equal(count(), 2);
});

test("signal: no-op on Object.is-equal write; version unchanged", () => {
  const s = signal({ a: 1 });
  const before = s.version;
  s.set(s.peek()); // same reference
  assert.equal(s.version, before);
  const n = signal(5);
  n.set(5);
  assert.equal(n.version, 0);
});

test("signal: peek is untracked", () => {
  const s = signal(1);
  let runs = 0;
  effect(() => {
    runs += 1;
    s.peek();
  });
  assert.equal(runs, 1);
  s.set(2);
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.equal(runs, 1); // peek must not subscribe
      resolve();
    }),
  );
});

test("untrack: reads inside are not recorded", () => {
  const s = signal(1);
  let runs = 0;
  effect(() => {
    runs += 1;
    untrack(() => s());
  });
  s.set(2);
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.equal(runs, 1);
      resolve();
    }),
  );
});

test("computed: pull-based — runs only when observed", () => {
  const s = signal(2);
  let runs = 0;
  const double = computed(() => {
    runs += 1;
    return s() * 2;
  });
  assert.equal(runs, 0); // not observed yet
  assert.equal(double(), 4);
  assert.equal(runs, 1);
  assert.equal(double(), 4); // cached
  assert.equal(runs, 1);
});

test("computed: recomputes lazily and only when a dependency changed", () => {
  const s = signal(2);
  let runs = 0;
  const double = computed(() => {
    runs += 1;
    return s() * 2;
  });
  assert.equal(double(), 4);
  s.set(3);
  assert.equal(double(), 6);
  assert.equal(runs, 2);
  s.set(3); // equal write: no version bump
  assert.equal(double(), 6);
  assert.equal(runs, 2);
});

test("computed: nests; equal results do not re-trigger dependents", () => {
  const base = signal(2);
  let outer = 0;
  const parity = computed(() => {
    outer += 1;
    return base() % 2 === 0;
  });
  let effectRuns = 0;
  effect(() => {
    effectRuns += 1;
    parity();
  });
  assert.equal(effectRuns, 1);
  base.set(4); // parity stays true
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.equal(effectRuns, 1);
      base.set(5); // parity flips
      queueMicrotask(() => {
        assert.equal(effectRuns, 2);
        resolve();
      });
    }),
  );
});

test("computed: circular dependency throws", () => {
  // a -> b -> a
  const a = computed((): number => (b() as number) + 1);
  const b = computed((): number => (a() as number) + 1);
  assert.throws(() => a(), /circular/);
});

test("effect: runs immediately, re-runs on change, cleanup between runs", () => {
  const s = signal(0);
  const seen: number[] = [];
  let cleanups = 0;
  effect((onCleanup) => {
    const value = s();
    seen.push(value);
    onCleanup(() => {
      cleanups += 1;
    });
  });
  s.set(1);
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.deepEqual(seen, [0, 1]);
      assert.equal(cleanups, 1);
      resolve();
    }),
  );
});

test("effect: batch collapses multiple writes into one run", () => {
  const a = signal(0);
  const b = signal(0);
  let runs = 0;
  effect(() => {
    runs += 1;
    a();
    b();
  });
  assert.equal(runs, 1);
  batch(() => {
    a.set(1);
    b.set(1);
    a.set(2);
  });
  assert.equal(runs, 2); // exactly one re-run for the whole batch
});

test("effect: dispose stops updates and runs cleanup", () => {
  const s = signal(0);
  let runs = 0;
  let cleaned = false;
  const e = effect((onCleanup) => {
    runs += 1;
    s();
    onCleanup(() => {
      cleaned = true;
    });
  });
  e.dispose();
  e.dispose(); // idempotent
  s.set(1);
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.equal(runs, 1);
      assert.equal(cleaned, true);
      resolve();
    }),
  );
});

test("effect: pause drops changes, resume re-runs", () => {
  const s = signal(0);
  let runs = 0;
  const e = effect(() => {
    runs += 1;
    s();
  });
  e.pause();
  batch(() => s.set(1));
  assert.equal(runs, 1);
  e.resume();
  batch(() => s.set(2));
  assert.equal(runs, 2);
});

test("scope: disposing stops effects created inside it", () => {
  const s = signal(0);
  const scope = effectScope();
  let runs = 0;
  scope.run(() => {
    effect(() => {
      runs += 1;
      s();
    });
  });
  assert.equal(runs, 1);
  scope.dispose();
  batch(() => s.set(1));
  assert.equal(runs, 1);
  assert.equal(scope.disposed, true);
  scope.dispose(); // idempotent
});

test("scope: nested runs restore the previous scope", () => {
  const outer = effectScope();
  const inner = effectScope();
  outer.run(() => {
    inner.run(() => {});
    // effects created here still belong to outer
    const s = signal(0);
    let runs = 0;
    effect(() => {
      runs += 1;
      s();
    });
    outer.dispose();
    batch(() => s.set(1));
    assert.equal(runs, 1);
  });
});

test("kernel: no runaway cascades — effect reading only one path wakes once per write", () => {
  const state = signal({ a: 1, b: 1 });
  let runs = 0;
  effect(() => {
    runs += 1;
    state().a;
  });
  assert.equal(runs, 1);
  batch(() => {
    state.set({ a: 2, b: 1 });
    state.set({ a: 3, b: 1 });
    state.set({ a: 4, b: 1 });
  });
  assert.equal(runs, 2);
});