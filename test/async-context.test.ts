import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { runWithContext, getAsyncContext } from "../src/kernel/async-context.ts";
import { onEffectRun } from "../src/kernel/trace.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as dom.test.ts).
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      Event: typeof Event;
    };
  };
};

function setupDom(): { host: Element; fire(el: Element, type: string): void } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  return {
    host,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

const tick = (): Promise<void> =>
  new Promise((resolve) => queueMicrotask(resolve));

test("async-context: no context is null outside runWithContext; nesting restores", () => {
  assert.equal(getAsyncContext(), null);
  const outer = { traceId: "outer" };
  const inner = { traceId: "inner" };
  let inside: unknown;
  runWithContext(outer, () => {
    assert.equal(getAsyncContext(), outer);
    runWithContext(inner, () => {
      assert.equal(getAsyncContext(), inner);
      inside = getAsyncContext();
    });
    assert.equal(getAsyncContext(), outer);
  });
  assert.equal(inside, inner);
  assert.equal(getAsyncContext(), null);
});

test("async-context: restoring happens even when fn throws", () => {
  const ctx = { traceId: "throws" };
  assert.throws(() =>
    runWithContext(ctx, () => {
      throw new Error("boom");
    }),
  );
  assert.equal(getAsyncContext(), null);
});

test("async-context: context captured at creation runs with it after scheduling", () => {
  const ctx = { traceId: "created-here" };
  const s = signal(0);
  const seen: unknown[] = [];
  runWithContext(ctx, () => {
    effect(() => {
      seen.push(getAsyncContext());
      s();
    });
    // Writes inside the context schedule re-runs that execute after the
    // context popped — the creation-time capture must still restore it.
    batch(() => {
      s.set(1);
      s.set(2);
    });
  });
  // The synchronous batch already drained; both runs saw the context.
  assert.equal(seen.length, 2);
  assert.equal(seen[0], ctx);
  assert.equal(seen[1], ctx);
  assert.equal(getAsyncContext(), null);
});

test("async-context: scheduled microtask re-run keeps the creation-time context", () => {
  const ctx = { traceId: "microtask" };
  const s = signal(0);
  const seen: unknown[] = [];
  runWithContext(ctx, () => {
    effect(() => {
      seen.push(getAsyncContext());
      s();
    });
    s.set(1); // schedules a microtask flush outside the context
  });
  return tick().then(() => {
    assert.equal(seen.length, 2);
    assert.equal(seen[0], ctx);
    assert.equal(seen[1], ctx);
  });
});

test("async-context: trace observes the active context identity per effect run", () => {
  const ctx = { traceId: "traced" };
  const runs: Array<{ id: number; context: unknown }> = [];
  const off = onEffectRun((info) => {
    runs.push({ id: info.id, context: info.context });
  });
  const s = signal(0);
  effect(() => s()); // created with no context: every run reports null
  s.set(1);
  return tick().then(() => {
    // Created inside a context: even runs triggered later report it.
    runWithContext(ctx, () => {
      effect(() => s());
      s.set(2);
    });
    return tick();
  }).then(() => {
    off();
    // runs: null(initial), null(after set(1)), ctx(initial), null + ctx
    // (both woken by set(2), each with its own creation-time context).
    assert.equal(runs.length, 5);
    assert.equal(runs[0]!.context, null);
    assert.equal(runs[1]!.context, null);
    assert.equal(runs[2]!.context, ctx);
    assert.equal(runs[3]!.context, null);
    assert.equal(runs[4]!.context, ctx);
    assert.equal(getAsyncContext(), null);
  });
});

test("async-context: handler -> effect -> (fake) fetch correlation chain", () => {
  const { host, fire } = setupDom();
  const interaction = { traceId: "click-42" };
  const bump = signal(0);
  // Fake fetch: records the context active at each call.
  const fetched: unknown[] = [];
  const fakeFetch = (): void => {
    fetched.push(getAsyncContext());
  };

  runWithContext(interaction, () => {
    // Everything an interaction would set up: the binding and the effect
    // that fetches on every change are created inside the context.
    const button = html`<button onclick=${() => bump.update((n) => n + 1)}>go</button>`;
    effect(() => {
      bump(); // trigger the fake fetch on every run
      fakeFetch();
    });
    mount(button, host);
  });

  // The click is dispatched with NO ambient context: ordito's listener
  // binding itself must restore the captured carrier.
  const button = host.querySelector("button");
  assert.ok(button !== null);
  fire(button, "click");
  assert.equal(getAsyncContext(), null);

  return tick().then(() => {
    // First run at creation + one re-run from the click, both correlated.
    assert.equal(fetched.length, 2);
    assert.equal(fetched[0], interaction);
    assert.equal(fetched[1], interaction);
    assert.equal(getAsyncContext(), null);
  });
});

test("async-context: zero overhead when no context is active", async () => {
  const s = signal(0);
  let runs = 0;
  effect(() => {
    runs += 1;
    // No context ever opened: the carrier stays null inside and outside.
    assert.equal(getAsyncContext(), null);
    s();
  });
  s.set(1);
  await tick();
  s.set(2);
  await tick();
  assert.equal(runs, 3);
  assert.equal(getAsyncContext(), null);
});

test("async-context: nested contexts — innermost wins inside, capture stays outer", () => {
  const outer = { traceId: "outer" };
  const inner = { traceId: "inner" };
  const s = signal(0);
  const seen: unknown[] = [];
  runWithContext(outer, () => {
    effect(() => {
      seen.push(getAsyncContext());
      s();
    });
    // A re-run triggered inside a DIFFERENT context still runs with the
    // creation-time one — effects never adopt the ambient context.
    runWithContext(inner, () => batch(() => s.set(1)));
  });
  assert.equal(seen.length, 2);
  assert.equal(seen[0], outer);
  assert.equal(seen[1], outer);
});