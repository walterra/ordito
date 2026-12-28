/**
 * resource.test.ts: useOrditoResource — snapshot identity (renders NEVER
 * call the fetcher), settle/refresh, errored state, isFetching (INTERNAL
 * #122 workaround), unmount cleanup.
 */
import "./env.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { resource, clearResourceCache } from "@orditojs/core";
import { useOrditoResource } from "../src/index.ts";
import { renderHook, actAsync } from "./utils.ts";

function counting<T>(value: T | (() => T)) {
  let calls = 0;
  const fetcher = async (): Promise<T> => {
    calls += 1;
    return typeof value === "function" ? (value as () => T)() : value;
  };
  return { fetcher, calls: () => calls };
}

test("renders never fetch: seeded resource renders with zero fetcher calls", () => {
  const { fetcher, calls } = counting("hello");
  const res = resource(fetcher, { key: "seeded", initialData: "seed" });
  const h = renderHook(useOrditoResource, [res]);

  assert.equal(h.result.current.data, "seed");
  assert.equal(h.result.current.status, "fresh");
  assert.equal(calls(), 0, "rendering must not call the fetcher (peek is untracked)");
  for (let i = 0; i < 3; i++) h.rerender();
  assert.equal(calls(), 0, "re-renders still never fetch");
  assert.equal(h.result.current.isFetching, false);
  h.unmount();
  clearResourceCache();
});

test("refresh() loads: pending -> fresh, isFetching tracks the inflight refresh", async () => {
  const { fetcher, calls } = counting("loaded");
  const res = resource(fetcher, { key: "refresh" });
  const h = renderHook(useOrditoResource, [res]);

  assert.equal(h.result.current.status, "pending");
  assert.equal(calls(), 0, "rendering a pending resource still never fetches");
  assert.equal(h.result.current.isFetching, true);

  const renders = h.renderCount();
  await actAsync(async () => {
    await h.result.current.refresh();
  });

  assert.equal(calls(), 1, "the explicit refresh fetched exactly once");
  assert.equal(h.result.current.data, "loaded");
  assert.equal(h.result.current.status, "fresh");
  assert.equal(h.result.current.isFetching, false);
  assert.ok(h.renderCount() > renders, "settle re-rendered the component");

  // Snapshot identity: further renders reuse the settled snapshot and never
  // fetch again (swr: 0 background refetches only fire on tracked reads).
  const dataBefore = h.result.current.data;
  h.rerender();
  h.rerender();
  assert.equal(calls(), 1);
  assert.equal(h.result.current.data, dataBefore);
  h.unmount();
  clearResourceCache();
});

test("errored resource keeps data and exposes the error", async () => {
  const boom = new Error("boom");
  let fail = false;
  const { fetcher, calls } = counting<string>(() => {
    if (fail) throw boom;
    return "ok";
  });
  const res = resource(fetcher, { key: "errored" });
  const h = renderHook(useOrditoResource, [res]);

  await actAsync(async () => {
    await h.result.current.refresh();
  });
  assert.equal(h.result.current.data, "ok");
  assert.equal(h.result.current.status, "fresh");

  fail = true;
  await actAsync(async () => {
    await h.result.current.refresh();
  });
  assert.equal(calls(), 2);
  assert.equal(h.result.current.status, "errored");
  assert.equal(h.result.current.error, boom);
  assert.equal(h.result.current.data, "ok", "stale-while-revalidate: data survives the error");
  h.unmount();
  clearResourceCache();
});

test("unmount during an inflight refresh: no crash, no renders after unmount", async () => {
  let resolveFetch!: (v: string) => void;
  const fetcher = (): Promise<string> =>
    new Promise((resolve) => {
      resolveFetch = resolve;
    });
  const res = resource(fetcher, { key: "unmount-race" });
  const h = renderHook(useOrditoResource, [res]);

  let pending!: Promise<unknown>;
  await actAsync(() => {
    pending = h.result.current.refresh();
  });
  h.unmount();
  const renders = h.renderCount();

  resolveFetch!("late");
  await actAsync(async () => {
    await pending;
  });
  assert.equal(h.renderCount(), renders, "unmounted component never re-renders");
  clearResourceCache();
});