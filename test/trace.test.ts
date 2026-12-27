import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { startTracing } from "../src/devtools/trace.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as test/dom.test.ts). The DOM types come
// from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

/** Wait for queued microtasks (effect flushes, MutationObserver delivery). */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

// --- kernel part: pure Node, no document ---

test("changing X wakes exactly {Y}", () => {
  const trace = startTracing();
  const a = signal(0);
  const b = signal(0);
  effect(() => {
    a(); // E1
  });
  effect(() => {
    b(); // E2
  });
  assert.deepEqual(trace.runsPerEffect(), [1, 1]); // one run each at creation
  trace.reset();
  batch(() => a.set(1));
  // Exactly one effect woke: E1 (the first effect created), not E2.
  assert.deepEqual(trace.runsPerEffect(), [1]);
  assert.equal(trace.effectRuns(), 1);
  trace.stop();
});

test("a batch of 3 writes to one signal is exactly 1 extra run", () => {
  const trace = startTracing();
  const s = signal(0);
  effect(() => {
    s();
  });
  trace.reset();
  batch(() => {
    s.set(1);
    s.set(2);
    s.set(3);
  });
  assert.equal(trace.effectRuns(), 1);
  assert.deepEqual(trace.runsPerEffect(), [1]);
  trace.stop();
});

test("computed recomputation is not an effect run", () => {
  // Semantics: tracing counts effect BODY executions only. A computed
  // recomputes eagerly inside the kernel when its dependencies change; a
  // derivation recomputation is not a wake, so it never appears here. The
  // effect that reads the computed still runs exactly once per change.
  const trace = startTracing();
  const source = signal(1);
  let derivations = 0;
  const doubled = computed(() => {
    derivations += 1;
    return source() * 2;
  });
  effect(() => {
    doubled();
  });
  assert.equal(derivations, 1);
  assert.equal(trace.effectRuns(), 1); // the derivation was not counted
  trace.reset();
  batch(() => source.set(2));
  assert.equal(derivations, 2); // the computed did recompute...
  assert.equal(trace.effectRuns(), 1); // ...but only one effect wake was recorded
  trace.stop();
});

test("reset zeroes every counter", () => {
  const trace = startTracing();
  const s = signal(0);
  effect(() => {
    s();
  });
  batch(() => s.set(1));
  batch(() => s.set(2));
  assert.ok(trace.effectRuns() >= 3);
  trace.reset();
  assert.equal(trace.effectRuns(), 0);
  assert.deepEqual(trace.runsPerEffect(), []);
  assert.equal(trace.domWrites(), 0);
  trace.stop();
});

test("stop() unsubscribes; double-stop is safe", () => {
  const trace = startTracing();
  const s = signal(0);
  effect(() => {
    s();
  });
  batch(() => s.set(1));
  const runsBefore = trace.effectRuns();
  const snapshot = trace.runsPerEffect();
  assert.ok(runsBefore >= 2);
  trace.stop();
  batch(() => s.set(2));
  batch(() => s.set(3));
  assert.equal(trace.effectRuns(), runsBefore);
  assert.deepEqual(trace.runsPerEffect(), snapshot);
  trace.stop(); // idempotent
  assert.equal(trace.effectRuns(), runsBefore);
});

test("multiple traces coexist, each counting independently", () => {
  const first = startTracing();
  const second = startTracing();
  const s = signal(0);
  effect(() => {
    s();
  });
  batch(() => s.set(1));
  assert.deepEqual(first.runsPerEffect(), second.runsPerEffect());
  first.stop();
  batch(() => s.set(2));
  assert.equal(first.effectRuns(), 2); // frozen at stop
  assert.ok(second.effectRuns() > 2); // still recording
  second.stop();
});

test("zero-cost sanity: 10k sets with no active trace", () => {
  // No trace is started anywhere in this test: with an empty listener set
  // the kernel hook is an early-out. Correctness of counts is asserted, no
  // timing.
  const s = signal(0);
  let runs = 0;
  effect(() => {
    runs += 1;
    s();
  });
  assert.equal(runs, 1);
  batch(() => {
    for (let i = 1; i <= 10_000; i += 1) s.set(i);
  });
  assert.equal(runs, 2); // the batch collapsed 10k writes into one re-run
  assert.equal(s.peek(), 10_000);
});

// --- DOM part: jsdom ---

test("domWrites() counts the mutation records a mounted view produces", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);

  const trace = startTracing();
  const text = signal("hello");
  const view = html`<p>${text}</p>`;
  mount(view, host);
  await settle();

  // Mounting adopted nodes into the document; start the budget from zero.
  trace.reset();
  batch(() => text.set("world"));
  await settle();
  assert.equal(host.textContent, "world");
  // Exactly one effect woke, and its write produced exactly one mutation
  // record: a characterData record on the bound text node (one record per
  // write, not per affected node).
  assert.equal(trace.effectRuns(), 1);
  assert.equal(trace.domWrites(), 1);
  trace.stop();
  view.dispose();
});

test("domWrites() is 0 in a pure-Node context (no document)", async () => {
  const saved = globalThis.document;
  Reflect.deleteProperty(globalThis, "document");
  try {
    const trace = startTracing();
    const s = signal(0);
    effect(() => {
      s();
    });
    trace.reset();
    batch(() => s.set(1));
    await settle();
    assert.equal(trace.effectRuns(), 1); // kernel counting still works
    assert.equal(trace.domWrites(), 0); // no document -> no observer
    trace.stop();
  } finally {
    globalThis.document = saved;
  }
});