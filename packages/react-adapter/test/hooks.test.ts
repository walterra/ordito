/**
 * hooks.test.ts: useOrditoSignal + subscribeViaEffect over the kernel —
 * current value, re-render on change, cleanup on unmount, and batch
 * coalescing (one onChange per kernel flush).
 */
import "./env.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { signal, batch } from "@orditojs/core";
import { useOrditoSignal, subscribeViaEffect } from "../src/index.ts";
import { renderHook, actAsync } from "./utils.ts";

test("useOrditoSignal returns the current value and re-renders on change", async () => {
  const count = signal(0);
  const h = renderHook(useOrditoSignal, [count]);
  assert.equal(h.result.current, 0);
  const before = h.renderCount();

  await actAsync(() => {
    count.set(7);
  });
  assert.equal(h.result.current, 7);
  assert.ok(h.renderCount() > before, "component re-rendered on the signal change");
  h.unmount();
});

test("useOrditoSignal unsubscribes on unmount (no renders after)", async () => {
  const count = signal(0);
  const h = renderHook(useOrditoSignal, [count]);
  h.unmount();
  const after = h.renderCount();
  await actAsync(() => {
    count.set(1);
    count.set(2);
  });
  assert.equal(h.renderCount(), after, "no render after unmount");
});

test("useOrditoSignal snapshot identity: peek() is stable between writes", () => {
  const obj = signal({ a: 1 });
  const first = obj.peek();
  assert.equal(obj.peek(), first, "untracked peek returns the same object identity");
  obj.set({ a: 2 });
  assert.notEqual(obj.peek(), first, "a write commits a fresh value");
});

test("subscribeViaEffect: no onChange for the initial value, one per change", async () => {
  const count = signal(0);
  let calls = 0;
  const stop = subscribeViaEffect(() => count(), () => {
    calls += 1;
  });
  assert.equal(calls, 0, "the first (tracking) run does not fire onChange");

  batch(() => count.set(1));
  assert.equal(calls, 1);
  batch(() => count.set(2));
  assert.equal(calls, 2);
  stop();
  batch(() => count.set(3));
  assert.equal(calls, 2, "disposed subscription never fires again");
});

test("subscribeViaEffect: coalescing — one onChange per kernel flush", () => {
  const count = signal(0);
  let calls = 0;
  const stop = subscribeViaEffect(() => count(), () => {
    calls += 1;
  });

  // Several writes inside one batch = one flush = one onChange.
  batch(() => {
    count.set(1);
    count.set(2);
    count.set(3);
  });
  assert.equal(calls, 1, "batched writes coalesce into a single onChange");

  // Writes outside a batch: the scheduler dedupes the effect's re-run job
  // in its per-flush queue, so two synchronous writes are still one flush.
  count.set(4);
  count.set(5);
  return actAsync(() => {}).then(() => {
    assert.equal(calls, 2, "synchronous writes before a flush coalesce too");
    stop();
  });
});

test("subscribeViaEffect: cleanup stops tracking and onChange", async () => {
  const count = signal(0);
  let calls = 0;
  const stop = subscribeViaEffect(() => count(), () => {
    calls += 1;
  });
  batch(() => count.set(1));
  assert.equal(calls, 1);
  stop();
  // Idempotent.
  stop();
  batch(() => count.set(2));
  assert.equal(calls, 1, "disposed subscription never fires again");
});