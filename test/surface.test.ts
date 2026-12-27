import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed, type Signal, type Computed } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { surface, type Surface } from "../src/dom/surface.ts";

// jsdom ships no canvas and no types of its own; require it for the DOM the
// surface module needs (document.createElement("canvas")).
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: Window };
};

function setup(): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
}

/**
 * A stub 2d context recording every call. Only the members the surface
 * runtime and these tests' render functions touch are implemented.
 */
interface StubCall {
  method: string;
  args: unknown[];
}

interface StubCtx {
  calls: StubCall[];
  /** Calls to a given method, in order. */
  callsTo(method: string): unknown[][];
  /** A few draw calls render functions (and these tests) can record with. */
  fillRect(...args: number[]): void;
  fillText(text: string, x: number, y: number): void;
}

function stubCtx(): StubCtx {
  const calls: StubCall[] = [];
  const ctx = {
    calls,
    callsTo(method: string): unknown[][] {
      return calls.filter((c) => c.method === method).map((c) => c.args);
    },
  } as StubCtx;
  const record =
    (method: string) =>
    (...args: unknown[]): void => {
      ctx.calls.push({ method, args });
    };
  // The subset the runtime relies on plus whatever renders record into.
  for (const method of [
    "clearRect",
    "fillRect",
    "fillText",
    "strokeRect",
    "beginPath",
    "arc",
    "stroke",
    "fill",
  ]) {
    (ctx as unknown as Record<string, unknown>)[method] = record(method);
  }  return ctx;
}

/** Mount helpers shared by the tests. */
function create<T>(
  source: Signal<T> | Computed<T> | T,
  render: (ctx: StubCtx, value: T) => void,
  opts?: { width?: number; height?: number },
): { view: Surface; ctx: StubCtx } {
  const ctx = stubCtx();
  const view = surface<T>(
    source,
    (c, value) => render(c as unknown as StubCtx, value),
    { ...opts, ctxFactory: () => ctx },
  );
  return { view, ctx };
}

test("initial draw runs synchronously with the source value", () => {
  setup();
  const source = signal("hello");
  const drawn: string[] = [];
  const { ctx } = create(source, (_c, value) => {
    drawn.push(value);
  });
  assert.deepEqual(drawn, ["hello"]);
  assert.equal(ctx.callsTo("clearRect").length, 1);
});

test("redraws on signal change with the new value", () => {
  setup();
  const source = signal(1);
  const drawn: number[] = [];
  const { ctx } = create(source, (_c, value) => {
    drawn.push(value);
  });
  batch(() => source.set(2));
  assert.deepEqual(drawn, [1, 2]);
  batch(() => source.set(3));
  assert.deepEqual(drawn, [1, 2, 3]);
  assert.equal(ctx.callsTo("clearRect").length, 3);
});

test("redraws when a computed changes", () => {
  setup();
  const n = signal(2);
  const doubled = computed(() => n() * 2);
  const drawn: number[] = [];
  create(doubled, (_c, value) => {
    drawn.push(value);
  });
  assert.deepEqual(drawn, [4]);
  batch(() => n.set(5));
  assert.deepEqual(drawn, [4, 10]);
});

test("batch() with two writes redraws once", () => {
  setup();
  const source = signal(0);
  const drawn: number[] = [];
  const { ctx } = create(source, (_c, value) => {
    drawn.push(value);
  });
  batch(() => {
    source.set(1);
    source.set(2);
  });
  assert.deepEqual(drawn, [0, 2]);
  assert.equal(ctx.callsTo("clearRect").length, 2);
});

test("clearRect covers the full surface before each render", () => {
  setup();
  const source = signal("a");
  const { ctx } = create(source, () => {}, { width: 64, height: 32 });
  assert.deepEqual(ctx.callsTo("clearRect"), [[0, 0, 64, 32]]);
  batch(() => source.set("b"));
  assert.deepEqual(ctx.callsTo("clearRect"), [
    [0, 0, 64, 32],
    [0, 0, 64, 32],
  ]);
});

test("clear happens before render", () => {
  setup();
  const source = signal(0);
  const { ctx } = create(source, (c) => {
    c.fillRect(0, 0, 1, 1);
  });
  // The stub records every call in order: clear first, then the draw.
  const methods = ctx.calls.map((c) => c.method);
  assert.deepEqual(methods, ["clearRect", "fillRect"]);
});

test("dispose stops redraws and is idempotent", () => {
  setup();
  const source = signal(0);
  const drawn: number[] = [];
  const { view, ctx } = create(source, (_c, value) => {
    drawn.push(value);
  });
  view.dispose();
  view.dispose(); // idempotent
  batch(() => source.set(1));
  assert.deepEqual(drawn, [0]);
  assert.equal(ctx.callsTo("clearRect").length, 1);
});

test("width and height are set on the element", () => {
  setup();
  const { view } = create(0, () => {}, { width: 800, height: 600 });
  assert.equal(view.element.width, 800);
  assert.equal(view.element.height, 600);
});

test("defaults to 300x150", () => {
  setup();
  const ctx = stubCtx();
  const view = surface(0, () => {}, { ctxFactory: () => ctx });
  assert.equal(view.element.width, 300);
  assert.equal(view.element.height, 150);
});

test("plain-value source draws once and never redraws", () => {
  setup();
  const drawn: string[] = [];
  const { ctx } = create("once", (_c, value) => {
    drawn.push(value);
  });
  // No effect was created, so nothing to flush: extra microtasks change nothing.
  return new Promise<void>((resolve) => {
    queueMicrotask(() => {
      batch(() => {});
      assert.deepEqual(drawn, ["once"]);
      assert.equal(ctx.callsTo("clearRect").length, 1);
      resolve();
    });
  });
});

test("throws a helpful error when no 2d context is available", () => {
  setup();
  // jsdom has no canvas: getContext("2d") returns null without a factory.
  assert.throws(
    () => surface(0, () => {}),
    /requires a 2d canvas context/,
  );
});

test("render errors during creation tear down the scope", () => {
  setup();
  const source = signal(0);
  assert.throws(
    () =>
      surface(source, () => {
        throw new Error("bad frame");
      }, { ctxFactory: () => stubCtx() }),
    /bad frame/,
  );
});