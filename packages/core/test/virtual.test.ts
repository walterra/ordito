/**
 * Virtualized/windowed keyed list tests (jsdom). The viewport is injectable:
 * plain signals drive scrollTop/height, so scrolling and resizing are
 * ordinary reactive writes (batched, exactly like a real scroll handler).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed, type Signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { effectScope } from "../src/kernel/scope.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { compile } from "../src/compiler/compile.ts";
import { table } from "../src/data/table.ts";
import { query } from "../src/data/query.ts";
import {
  virtualKeyed,
  windowedQuery,
  DEFAULT_ITEM_SIZE,
  type Viewport,
  type WindowedSource,
} from "../src/dom/virtual.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      Event: typeof Event;
    };
  };
};

interface Env {
  document: Document;
  /** A container element to mount into. */
  host: Element;
  /** Dispatch a bubbling event on an element, as a user interaction would. */
  fire(el: Element, type: string): void;
  /** The children of the host, as elements. */
  children(): Element[];
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    document: window.document,
    host,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
    children: () => [...host.children],
  };
}

interface Item {
  id: string;
}
const makeItems = (n: number): Item[] =>
  Array.from({ length: n }, (_, i) => ({ id: `item-${i}` }));
const keyOf = { key: (i: Item): string => i.id };

function makeViewport(height = 600): Viewport {
  return { scrollTop: signal(0), height: signal(height) };
}

/** Scroll the viewport by `px` (a batched write, like a scroll handler). */
const scrollTo = (viewport: Viewport, px: number): void => {
  batch(() => viewport.scrollTop.set(px));
};

test("a 10,000-item source renders a constant, small window of nodes", () => {
  const env = setup();
  const viewport = makeViewport(600);
  let renders = 0;
  const result = virtualKeyed(makeItems(10_000), { ...keyOf, viewport }, (i) => {
    renders += 1;
    return html`<div>${i.id}</div>`;
  });
  mount(result, env.host);

  const kids = env.children();
  assert.ok(kids.length > 0, "something rendered");
  assert.ok(kids.length < 40, `bounded DOM (got ${kids.length} nodes)`);
  assert.ok(renders < 40, `bounded renders (got ${renders})`);
  assert.equal(kids[0]?.textContent, "item-0");

  // Growing the viewport grows the window — but still a window, not the list.
  batch(() => viewport.height.set(2000));
  const grown = env.children();
  assert.ok(grown.length > kids.length, "a taller viewport shows more");
  assert.ok(grown.length < 100, `still bounded (got ${grown.length})`);
  assert.equal(grown[0], kids[0], "the first item was never recreated");
});

test("scrolling disposes evicted item bindings and re-renders on scroll back", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const pulse = signal(0);
  /** Ids whose item-level effect is currently alive. */
  const live = new Set<string>();
  const renders = new Map<string, number>();
  let disposals = 0;

  const render = (i: Item) => {
    renders.set(i.id, (renders.get(i.id) ?? 0) + 1);
    const scope = effectScope();
    const tpl = scope.run(() => {
      effect((onCleanup) => {
        pulse();
        live.add(i.id);
        onCleanup(() => live.delete(i.id));
      });
      return html`<div>${i.id}</div>`;
    });
    return {
      fragment: tpl.fragment,
      dispose: () => {
        disposals += 1;
        scope.dispose();
        tpl.dispose();
      },
    };
  };

  const items = signal<Item[]>(makeItems(200));
  const result = virtualKeyed(items, { ...keyOf, viewport }, render);
  mount(result, env.host);

  // Initial window: 600px / 32px + overscan 3 on each side.
  const initial = env.children();
  assert.ok(initial.length < 40);
  assert.equal(live.size, initial.length, "one live binding per rendered item");
  const evictedNode = initial[5]!; // item-5

  // Scroll down past item-5's band.
  scrollTo(viewport, 32 * 50);
  assert.ok(!env.host.contains(evictedNode), "the evicted item left the DOM");
  assert.ok(!live.has("item-5"), "the evicted item's binding is gone");
  assert.ok(disposals >= 1, "evicted templates were disposed");
  const windowAfterScroll = env.children();
  assert.ok(windowAfterScroll.length < 40);
  assert.ok(live.has(windowAfterScroll[0]!.textContent!));

  // A pulse reaches only the LIVE items: the evicted item's effect stopped.
  const before = live.size;
  batch(() => pulse.set(1));
  assert.equal(live.size, before, "no disposed effect ran");

  // Scroll back to the top: item-5 re-renders (fresh template), and its
  // binding is live again.
  scrollTo(viewport, 0);
  assert.equal(renders.get("item-5"), 2, "item-5 was rendered again");
  assert.ok(live.has("item-5"), "the re-rendered item's binding runs");
  assert.ok(env.host.contains(env.children()[5]!), "item-5 is back in the DOM");
  assert.notEqual(
    env.children()[5],
    evictedNode,
    "a scrolled-out item is re-rendered, not kept",
  );
});

test("a small scroll keeps node identity AND focus for items that stay in the band", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const result = virtualKeyed(makeItems(100), { ...keyOf, viewport }, (i) =>
    html`<input data-id="${i.id}">`,
  );
  mount(result, env.host);

  const before = env.children();
  const focused = before[5] as HTMLInputElement;
  focused.focus();
  assert.equal(env.document.activeElement, focused, "sanity: focus is set");

  // Scroll exactly one item's height: the window grows by one trailing item;
  // everything else stays inside the band.
  scrollTo(viewport, DEFAULT_ITEM_SIZE);
  const after = env.children();

  assert.ok(after.length > before.length, "the window grew at the trailing edge");
  for (let i = 0; i < before.length; i += 1) {
    assert.equal(after[i], before[i], `item-${i} kept its exact DOM node`);
  }
  assert.equal(
    env.document.activeElement,
    focused,
    "the focused input inside the band never lost focus",
  );
  assert.equal(focused.getAttribute("data-id"), "item-5");
});

test("a two-way binding inside a staying item survives a window shift", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const draft = signal("draft");
  const result = virtualKeyed(makeItems(20), { ...keyOf, viewport }, () =>
    html`<input value="${draft}">`,
  );
  mount(result, env.host);

  const input = env.children()[0] as HTMLInputElement;
  input.value = "typed";
  env.fire(input, "input");
  assert.equal(draft.peek(), "typed", "write-back went through");

  scrollTo(viewport, DEFAULT_ITEM_SIZE * 3);
  // The same node stayed mounted (window grew at the trailing edge).
  assert.equal(env.children()[0], input, "the very same input element stayed");
  assert.equal(input.value, "typed", "the typed value survived the window shift");

  // The binding is still live after the shift.
  batch(() => draft.set("from-signal"));
  assert.equal(input.value, "from-signal");
});

test("windowing a 5k-row table through query() only materializes the window", () => {
  const env = setup();
  const ROWS = 5000;
  const source = table({
    id: Array.from({ length: ROWS }, (_, i) => `id-${i}`),
    n: Array.from({ length: ROWS }, (_, i) => i),
  });
  const plan = query<{ id: string; n: number }>(source).select("id", "n");

  let sliceCalls = 0;
  let maxSlice = 0;
  const base = windowedQuery(plan);
  const lazy: WindowedSource<Partial<{ id: string; n: number }>> = {
    count: base.count,
    slice: (start, end) => {
      sliceCalls += 1;
      const rows = base.slice(start, end);
      maxSlice = Math.max(maxSlice, rows.length);
      return rows;
    },
  };
  assert.equal(base.count(), ROWS, "the row count is resolved once");

  const viewport = makeViewport(300);
  const result = virtualKeyed(lazy, { key: (r) => String(r.id), viewport }, (r) =>
    html`<div>${r.id}</div>`,
  );
  mount(result, env.host);

  const kids = env.children();
  assert.ok(kids.length > 0 && kids.length < 40, `bounded DOM (got ${kids.length})`);
  assert.equal(kids[0]?.textContent, "id-0");
  assert.ok(
    !env.host.textContent!.includes("id-13"),
    "rows past the window are never rendered",
  );
  assert.equal(sliceCalls, 1, "only the visible slice was requested");

  // Scroll deep into the table: one more lazy slice, still tiny.
  scrollTo(viewport, DEFAULT_ITEM_SIZE * 1000);
  const text = env.host.textContent!;
  assert.ok(text.includes("id-1000"), "the scrolled-to row is rendered");
  assert.equal(env.children()[0]?.textContent, "id-997", "window + overscan");
  assert.ok(!text.includes("id-12"), "rows above the window are gone");
  assert.equal(sliceCalls, 2);
  assert.ok(maxSlice < 40, `every slice was the window (max ${maxSlice})`);
});

test("a filtered query plan windows through where() as well", () => {
  const env = setup();
  const ROWS = 5000;
  const source = table({
    id: Array.from({ length: ROWS }, (_, i) => `id-${i}`),
    n: Array.from({ length: ROWS }, (_, i) => i),
  });
  const plan = query<{ id: string; n: number }>(source).where((r) => r.n % 2 === 0);
  const source2 = windowedQuery(plan);
  assert.equal(source2.count(), ROWS / 2, "count sees the filtered plan");

  const viewport = makeViewport(300);
  const result = virtualKeyed(source2, { key: (r) => String(r.id), viewport }, (r) =>
    html`<div>${r.id}</div>`,
  );
  mount(result, env.host);

  const kids = env.children();
  assert.ok(kids.length > 0 && kids.length < 40);
  for (const kid of kids) {
    const n = Number(kid.textContent!.slice(3));
    assert.equal(n % 2, 0, `${kid.textContent} passed the filter into the window`);
  }
});

test("the render callback works with compile() factories", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const S = "\uE000"; // the compiler's private interpolation sentinel
  const row = compile(`<li>${S}0${S}</li>`);
  const items = signal<Item[]>(makeItems(500));
  const result = virtualKeyed(items, { ...keyOf, viewport }, (i) => row([i.id]));
  mount(result, env.host);

  assert.ok(env.children().length < 40);
  assert.ok(env.host.textContent!.startsWith("item-0item-1"));

  scrollTo(viewport, DEFAULT_ITEM_SIZE * 100);
  assert.ok(env.host.textContent!.startsWith("item-97"));
  assert.ok(!env.host.textContent!.includes("item-22"));
});

test("a signal source re-windows on change (removal evicts, computed source drives)", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const items = signal<Item[]>(makeItems(200));
  const result = virtualKeyed(items, { ...keyOf, viewport }, (i) =>
    html`<div>${i.id}</div>`,
  );
  mount(result, env.host);

  scrollTo(viewport, DEFAULT_ITEM_SIZE * 50);
  const middle = env.children();
  assert.ok(middle[0]!.textContent!.startsWith("item-4"));

  // Shrink the source under the scrolled position: the window clamps and the
  // items past the new end are evicted.
  batch(() => items.set(makeItems(60)));
  const clamped = env.children();
  assert.ok(clamped.length < 40);
  assert.equal(clamped.at(-1)?.textContent, "item-59", "the list ends at 59");
  for (const kid of clamped) {
    assert.ok(
      middle.includes(kid),
      `${kid.textContent} survived the shrink without being recreated`,
    );
  }

  // A computed source drives the window too.
  const env2 = setup();
  const viewport2 = makeViewport(600);
  const items2 = signal<Item[]>([
    { id: "c" },
    { id: "a" },
    { id: "b" },
  ]);
  const sorted = computed(() =>
    [...items2()].sort((x, y) => x.id.localeCompare(y.id)),
  );
  const result2 = virtualKeyed(
    sorted,
    { key: (i) => i.id, viewport: viewport2 },
    (i) => html`<div>${i.id}</div>`,
  );
  mount(result2, env2.host);
  assert.equal(env2.host.textContent, "abc");
  batch(() => items2.set([{ id: "d" }, { id: "b" }, { id: "a" }]));
  assert.equal(env2.host.textContent, "abd");
});

test("duplicate keys within one rendered window throw", () => {
  const env = setup();
  const viewport = makeViewport(600);
  assert.throws(
    () =>
      virtualKeyed(
        [{ id: "a" }, { id: "a" }],
        { ...keyOf, viewport },
        (i) => html`<div>${i.id}</div>`,
      ),
    /ordito: duplicate key a/,
  );
  // The failed construction leaves nothing mounted.
  assert.equal(env.host.children.length, 0);
});

test("dispose() tears the window effect and every surviving item down", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const pulse = signal(0);
  const live = new Set<string>();
  let disposals = 0;

  const render = (i: Item) => {
    const scope = effectScope();
    const tpl = scope.run(() => {
      effect((onCleanup) => {
        pulse();
        live.add(i.id);
        onCleanup(() => live.delete(i.id));
      });
      return html`<div>${i.id}</div>`;
    });
    return {
      fragment: tpl.fragment,
      dispose: () => {
        disposals += 1;
        scope.dispose();
        tpl.dispose();
      },
    };
  };

  const items = signal<Item[]>(makeItems(100));
  const result = virtualKeyed(items, { ...keyOf, viewport }, render);
  mount(result, env.host);
  const alive = live.size;
  assert.ok(alive > 0);

  // Scroll once so some items were already evicted and disposed on the way.
  scrollTo(viewport, DEFAULT_ITEM_SIZE * 30);
  const liveNow = live.size;
  const disposalsBefore = disposals;
  const kids = env.children();

  result.dispose();
  assert.equal(live.size, 0, "every surviving item's binding was stopped");
  assert.equal(
    disposals - disposalsBefore,
    liveNow,
    "each still-live item was disposed exactly once",
  );

  // Later viewport and source activity updates nothing and throws nothing.
  scrollTo(viewport, DEFAULT_ITEM_SIZE * 80);
  batch(() => viewport.height.set(2000));
  batch(() => pulse.set(1));
  batch(() => items.set(makeItems(100)));
  assert.equal(live.size, 0, "no effect survived the disposal");
  assert.deepEqual(env.children(), kids, "the DOM was left untouched");
});
test("a windowed source whose indexes shift under the window re-renders moved rows instead of keeping stale nodes", () => {
  const env = setup();
  const viewport = makeViewport(300);

  // Browser repro (dashboard trips table): a windowed source keyed by a
  // stable row id, each row pinning its absolutely-positioned `top` to the
  // item's index in the filtered set. When a filter changes, ids survive but
  // indexes shift — a node kept by key alone would carry the old `top` and
  // overlap another row.
  const filtered = signal(
    Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, index: i })),
  );
  const source: WindowedSource<{ id: string; index: number }> = {
    count: () => filtered().length, // tracked: a filter change re-windows
    slice: (start: number, end: number) => filtered().slice(start, end),
  };
  const result = virtualKeyed(source, { key: (r) => r.id, viewport }, (r) =>
    html`<div class="row" style=${`top: ${r.index * 10}px`}>${r.id}</div>`,
  );
  mount(result, env.host);

  const before = env.children();
  const untouched = [before[0], before[1]] as HTMLDivElement[]; // r0, r1 — ahead of the shift point
  const shiftedNode = before[3]; // r3's node: moved from index 3 to 2 below

  batch(() => {
    // The filter drops the 3rd row and renumbers — what the demo's
    // filteredIndices + slice do after a brush.
    filtered.set(
      filtered()
        .filter((r) => r.id !== "r2")
        .map((r, i) => ({ id: r.id, index: i })),
    );
  });

  const after = env.children() as HTMLDivElement[];
  const tops = after.map((el) => el.style.top);
  assert.equal(
    new Set(tops).size,
    tops.length,
    "no two rows share a top (the overlap bug)",
  );
  for (const [pos, el] of after.entries()) {
    assert.equal(
      el!.style.top,
      `${pos * 10}px`,
      `the row at DOM position ${pos} carries its own index's top`,
    );
  }
  assert.equal(after[0], untouched[0], "rows ahead of the shift point keep their nodes");
  assert.equal(after[1], untouched[1], "rows ahead of the shift point keep their nodes");
  assert.ok(after[2] !== shiftedNode, "the shifted row was re-rendered, not kept stale");
});

test("a keyed item that moves to a new index in a plain array source is re-rendered", () => {
  const env = setup();
  const viewport = makeViewport(600);
  const rows = signal([
    { id: "a", index: 0 },
    { id: "b", index: 1 },
    { id: "c", index: 2 },
    { id: "d", index: 3 },
  ]);
  const result = virtualKeyed(rows, { key: (r) => r.id, viewport }, (r) =>
    html`<div style=${`top: ${r.index * 10}px`}>${r.id}</div>`,
  );
  mount(result, env.host);
  const before = env.children();

  // b leaves the set: c and d shift down one index each.
  batch(() =>
    rows.set([
      { id: "a", index: 0 },
      { id: "c", index: 1 },
      { id: "d", index: 2 },
    ]),
  );

  const after = env.children() as HTMLDivElement[];
  assert.equal(after[0], before[0], "a kept its index and its node");
  assert.notEqual(after[1], before[2], "c moved from index 2 to 1: re-rendered");
  assert.equal(after.map((el) => el.textContent).join(""), "acd");
  assert.equal(after[1]!.style.top, "10px");
  assert.equal(after[2]!.style.top, "20px");
});
