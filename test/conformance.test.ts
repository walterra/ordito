import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { startTracing } from "../src/devtools/trace.ts";
import {
  assertSelectiveWake,
  assertDomWriteBudget,
} from "../src/devtools/conformance.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as test/trace.test.ts). The DOM types come
// from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

/** A fresh jsdom document plus a host element, installed as globals. */
function setupDom(): Element {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  return host;
}

// --- assertSelectiveWake: pure Node, no document ---

test("passing wake case: waking a runs exactly the a-effect", async () => {
  const a = signal(0);
  const b = signal(0);
  const trace = await assertSelectiveWake({
    name: "wake a",
    setup: () => {
      effect(() => {
        a(); // E1, created first -> key "a"
      });
      effect(() => {
        b(); // E2, created second -> key "b"
      });
      return {
        a: () => a.peek(),
        b: () => b.peek(),
      };
    },
    wake: () => {
      a.set(1);
    },
    expectWoken: ["a"],
  });
  // One run each at creation, then exactly E1 woke during the wake window.
  assert.deepEqual(trace.runsPerEffect(), [2, 1]);
  assert.equal(trace.effectRuns(), 3);
  trace.stop();
});

test("failing wake case throws with the case name and both sets", async () => {
  const a = signal(0);
  const b = signal(0);
  await assert.rejects(
    assertSelectiveWake({
      name: "wrong expectation",
      setup: () => {
        effect(() => {
          a();
        });
        effect(() => {
          b();
        });
        return {
          a: () => a.peek(),
          b: () => b.peek(),
        };
      },
      wake: () => {
        a.set(1);
      },
      expectWoken: ["b"],
    }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.ok(message.includes("wrong expectation"), message);
      assert.ok(message.includes("expected woken: {b}"), message);
      assert.ok(message.includes("actual woken: {a}"), message);
      assert.ok(message.includes("woken but not expected: {a}"), message);
      assert.ok(message.includes("expected but silent: {b}"), message);
      assert.ok(message.includes("a=+1"), message);
      assert.ok(message.includes("b=+0"), message);
      return true;
    },
  );
});

test("a failing case leaves the harness-owned trace stopped", async () => {
  const s = signal(0);
  let first: ReturnType<typeof effect> | undefined;
  await assert.rejects(
    assertSelectiveWake({
      name: "stop-on-fail",
      setup: () => {
        first = effect(() => {
          s();
        });
        return { s: () => s.peek() };
      },
      wake: () => {
        s.set(1);
      },
      expectWoken: [],
    }),
  );
  // The harness stopped its own trace on failure; a later wake case on a
  // fresh trace works normally.
  first?.dispose();
  await assertSelectiveWake({
    name: "fresh trace after failure",
    setup: () => {
      effect(() => {
        s();
      });
      return { s: () => s.peek() };
    },
    wake: () => {
      s.set(2);
    },
    expectWoken: ["s"],
  });
});

test("batch coalescing is counted correctly: 3 sets in a batch = 1 run", async () => {
  const s = signal(0);
  const trace = await assertSelectiveWake({
    name: "batched writes",
    setup: () => {
      effect(() => {
        s();
      });
      return { s: () => s.peek() };
    },
    wake: () => {
      batch(() => {
        s.set(1);
        s.set(2);
        s.set(3);
      });
    },
    expectWoken: ["s"],
  });
  // Creation run + exactly one coalesced wake run.
  assert.deepEqual(trace.runsPerEffect(), [2]);
  assert.equal(trace.effectRuns(), 2);
  trace.stop();
});

test("waking two inputs wakes only the two named effects", async () => {
  const a = signal(0);
  const b = signal(0);
  const c = signal(0);
  const trace = await assertSelectiveWake({
    name: "wake a and b",
    setup: () => {
      effect(() => {
        a();
      });
      effect(() => {
        b();
      });
      effect(() => {
        c();
      });
      return {
        a: () => a.peek(),
        b: () => b.peek(),
        c: () => c.peek(),
      };
    },
    wake: () => {
      batch(() => {
        a.set(1);
        b.set(2);
      });
    },
    expectWoken: ["a", "b"],
  });
  assert.deepEqual(trace.runsPerEffect(), [2, 2, 1]);
  trace.stop();
});

// --- assertDomWriteBudget: jsdom ---

test("a single text write passes a DOM budget of 1", async () => {
  const host = setupDom();
  const text = signal("a");
  let view: TemplateResult | undefined;
  const trace = await assertDomWriteBudget(
    "single write",
    () => {
      view = html`<p>${text}</p>`;
      mount(view, host);
    },
    () => {
      batch(() => text.set("b"));
    },
    1,
  );
  assert.equal(host.textContent, "b");
  // Only the mutate window is charged: the characterData record of the
  // single binding write. Mounting happened during render, before reset.
  assert.equal(trace.domWrites(), 1);
  trace.stop();
  view?.dispose();
});

test("rewriting N text nodes fails a budget below N, with the count", async () => {
  const host = setupDom();
  const x = signal("x1");
  const y = signal("y1");
  const z = signal("z1");
  let view: TemplateResult | undefined;
  await assert.rejects(
    assertDomWriteBudget(
      "three text nodes",
      () => {
        view = html`<p>${x} ${y} ${z}</p>`;
        mount(view, host);
      },
      () => {
        batch(() => {
          x.set("x2");
          y.set("y2");
          z.set("z2");
        });
      },
      2,
    ),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.ok(message.includes("three text nodes"), message);
      assert.ok(message.includes("3 mutation record(s)"), message);
      assert.ok(message.includes("budget 2"), message);
      return true;
    },
  );
  view?.dispose();
});

test("pure-Node: assertDomWriteBudget skips the DOM assertion", async () => {
  const saved = globalThis.document;
  Reflect.deleteProperty(globalThis, "document");
  try {
    const s = signal(0);
    // A budget of 0 would fail if the DOM assertion ran; in a pure-Node
    // context domWrites() is 0 and the assertion is skipped, so this
    // resolves without throwing.
    const trace = await assertDomWriteBudget(
      "no document",
      () => {
        effect(() => {
          s();
        });
      },
      () => {
        batch(() => s.set(1));
      },
      0,
    );
    assert.equal(trace.domWrites(), 0);
    trace.stop();
  } finally {
    globalThis.document = saved;
  }
});

// --- shared trace ---

test("a shared trace works and is not stopped by the harness", async () => {
  // Install the document BEFORE starting the trace: the tracing observer
  // attaches to the document that exists when tracing starts.
  const host = setupDom();
  const trace = startTracing();
  try {
    const a = signal(0);
    const b = signal(0);
    await assertSelectiveWake(
      {
        name: "shared wake",
        setup: () => {
          effect(() => {
            a();
          });
          effect(() => {
            b();
          });
          return {
            a: () => a.peek(),
            b: () => b.peek(),
          };
        },
        wake: () => {
          a.set(1);
        },
        expectWoken: ["a"],
      },
      trace,
    );
    // 2 creation runs + 1 wake run, all recorded on the caller's trace.
    assert.equal(trace.effectRuns(), 3);

    // The trace is still live: new effects keep being recorded on it.
    const s = signal(0);
    effect(() => {
      s();
    });
    batch(() => s.set(1));
    assert.equal(trace.effectRuns(), 5);

    // The DOM budget helper accepts it too and leaves it observing.
    const text = signal("a");
    const view = html`<p>${text}</p>`;
    mount(view, host);
    await assertDomWriteBudget(
      "shared budget",
      () => {},
      () => {
        batch(() => text.set("b"));
      },
      1,
      trace,
    );
    assert.equal(trace.domWrites(), 1); // the observer was never disconnected
    view.dispose();
  } finally {
    trace.stop();
    // Stopping still works afterwards.
    trace.stop();
  }
});