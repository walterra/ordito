/**
 * mutation.test.ts: useOrditoMutation — tracked isPending, compat layer
 * (settled-result exposure, error, reset()), unmount cleanup.
 */
import "./env.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mutation, type Mutation } from "@orditojs/core";
import { useOrditoMutation } from "../src/index.ts";
import { renderHook, actAsync } from "./utils.ts";

type StringMutation = Mutation<string, string>;
/** Fixed-signature wrapper so renderHook's generics stay readable. */
const useStringMutation = (m: StringMutation) => useOrditoMutation<string, string>(m);

test("isPending toggles with the kernel flag; success exposes the result", async () => {
  let release!: (v: string) => void;
  const mut: StringMutation = mutation(async (input: string): Promise<string> => {
    void input;
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const h = renderHook(useStringMutation, [mut]);
  assert.equal(h.result.current.isPending, false);
  assert.equal(h.result.current.status, "idle");
  assert.equal(h.result.current.data, undefined);

  let run!: Promise<string>;
  await actAsync(async () => {
    run = h.result.current.invoke("a");
  });
  assert.equal(h.result.current.isPending, true, "pending tracks the run");
  assert.equal(h.result.current.status, "pending");

  await actAsync(async () => {
    release!("out");
    await run;
  });
  assert.equal(h.result.current.isPending, false);
  assert.equal(h.result.current.status, "success");
  assert.equal(h.result.current.data, "out");
  assert.equal(h.result.current.error, undefined);
  h.unmount();
});

test("failure: invoke rejects, error/status record it, reset() clears", async () => {
  const boom = new Error("nope");
  const mut: StringMutation = mutation(async (_input: string): Promise<string> => {
    throw boom;
  });
  const h = renderHook(useStringMutation, [mut]);

  let rejection: Promise<unknown> | undefined;
  await actAsync(async () => {
    rejection = h
      .result.current.invoke("a")
      .then(
        () => undefined,
        (err: unknown) => err,
      );
  });
  assert.equal(await rejection, boom, "invoke rejects with the run error (mutateAsync shape)");
  assert.equal(h.result.current.status, "error");
  assert.equal(h.result.current.error, boom);

  await actAsync(() => {
    h.result.current.reset();
  });
  assert.equal(h.result.current.status, "idle", "reset clears the settled outcome");
  assert.equal(h.result.current.error, undefined);
  assert.equal(h.result.current.data, undefined);
  h.unmount();
});

test("success then failure: last settled outcome wins; reset clears both", async () => {
  let mode: "ok" | "fail" = "ok";
  const boom = new Error("late failure");
  const mut: StringMutation = mutation(async (_input: string): Promise<string> => {
    if (mode === "fail") throw boom;
    return "first";
  });
  const h = renderHook(useStringMutation, [mut]);

  await actAsync(async () => {
    await h.result.current.invoke("a");
  });
  assert.equal(h.result.current.data, "first");
  assert.equal(h.result.current.status, "success");

  mode = "fail";
  await actAsync(async () => {
    try {
      await h.result.current.invoke("b");
    } catch {
      // recorded in hook state
    }
  });
  assert.equal(h.result.current.status, "error");
  assert.equal(h.result.current.data, undefined, "the failed run clears the previous result");

  await actAsync(() => {
    h.result.current.reset();
  });
  assert.equal(h.result.current.status, "idle");
  h.unmount();
});

test("unmount while pending: late settle never re-renders the hook", async () => {
  let release!: (v: string) => void;
  const mut: StringMutation = mutation(async (): Promise<string> => {
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const h = renderHook(useStringMutation, [mut]);

  let run!: Promise<string>;
  await actAsync(async () => {
    run = h.result.current.invoke("x");
  });
  h.unmount();
  const rendersAtUnmount = h.renderCount();

  release!("late");
  await actAsync(async () => {
    await run;
  });
  assert.equal(h.renderCount(), rendersAtUnmount, "unmounted component never re-renders");
});