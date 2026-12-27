import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed, type Signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { keyed } from "../src/dom/keyed.ts";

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
  const host = window.document.createElement("ul");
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
const item = (id: string): Item => ({ id });
const keyOf = { key: (i: Item): string => i.id };
const renderItem = (i: Item): ReturnType<typeof html> =>
  html`<li>${i.id}</li>`;

test("reorder moves nodes without recreating them", () => {
  const env = setup();
  const items = signal<Item[]>([item("a"), item("b"), item("c")]);
  const result = keyed(items, keyOf, renderItem);
  mount(result, env.host);

  const [a, b, c] = env.children() as [Element, Element, Element];
  batch(() => items.set([item("c"), item("a"), item("b")]));

  const kids = env.children();
  assert.equal(kids[0], c, "c moved to the front, same node object");
  assert.equal(kids[1], a);
  assert.equal(kids[2], b);
  assert.equal(env.host.textContent, "cab");
});

test("insert in the middle keeps every other node identical", () => {
  const env = setup();
  const items = signal<Item[]>([item("a"), item("b")]);
  const result = keyed(items, keyOf, renderItem);
  mount(result, env.host);

  const [a, b] = env.children() as [Element, Element];
  batch(() => items.set([item("a"), item("x"), item("b")]));

  const kids = env.children();
  assert.equal(kids.length, 3);
  assert.equal(kids[0], a, "a is the same node");
  assert.equal(kids[2], b, "b is the same node");
  assert.notEqual(kids[1], a);
  assert.notEqual(kids[1], b);
  assert.equal(kids[1]?.textContent, "x");
});

test("removal disposes the item's template; re-add re-renders it", () => {
  const env = setup();
  let renders = 0;
  let disposals = 0;
  const render = (i: Item) => {
    renders += 1;
    const inner = html`<li>${i.id}</li>`;
    return {
      fragment: inner.fragment,
      dispose: () => {
        disposals += 1;
        inner.dispose();
      },
    };
  };
  const items = signal<Item[]>([item("a"), item("b"), item("c")]);
  const result = keyed(items, keyOf, render);
  mount(result, env.host);
  assert.equal(renders, 3);

  batch(() => items.set([item("a"), item("c")]));
  assert.equal(disposals, 1, "the removed item's template was disposed");
  assert.equal(env.host.textContent, "ac");

  batch(() => items.set([item("a"), item("b"), item("c")]));
  assert.equal(renders, 4, "the re-added item was rendered again");
  assert.equal(disposals, 1, "no extra disposals");
  assert.equal(env.host.textContent, "abc");
});

test("two-way input state inside an item survives a reorder", () => {
  const env = setup();
  const typed = signal("draft");
  const draft = { id: "a", sig: typed };
  const items = signal<(typeof draft | Item)[]>([draft, item("b")]);
  const result = keyed(items, keyOf, (i) =>
    "sig" in i ? html`<input value="${i.sig}">` : html`<li>${i.id}</li>`,
  );
  mount(result, env.host);

  const input = env.children()[0] as HTMLInputElement;
  input.value = "typed";
  env.fire(input, "input");
  assert.equal(typed.peek(), "typed", "write-back went through");

  batch(() => items.set([item("b"), draft]));
  const moved = env.children()[1] as HTMLInputElement;
  assert.equal(moved, input, "the very same input element moved");
  assert.equal(moved.value, "typed", "the typed value survived");

  // The binding is still live after the move.
  batch(() => typed.set("from-signal"));
  assert.equal(input.value, "from-signal");
});

test("duplicate keys within one list throw", () => {
  const env = setup();
  assert.throws(
    () => keyed([item("a"), item("a")], keyOf, renderItem),
    /filament: duplicate key a/,
  );
  // The failed construction leaves nothing mounted.
  assert.equal(env.host.children.length, 0);
});

test("dispose() tears down the effect and every surviving template", () => {
  const env = setup();
  let disposals = 0;
  const render = (i: Item) => {
    const inner = html`<li>${i.id}</li>`;
    return {
      fragment: inner.fragment,
      dispose: () => {
        disposals += 1;
        inner.dispose();
      },
    };
  };
  const items = signal<Item[]>([item("a"), item("b")]);
  const result = keyed(items, keyOf, render);
  mount(result, env.host);
  const kids = env.children();
  result.dispose();
  assert.equal(disposals, 2, "surviving item templates were disposed");

  // Later changes update nothing and throw nothing.
  batch(() => items.set([item("b"), item("c")]));
  batch(() => items.set([]));
  assert.equal(env.host.children.length, 2, "the DOM was left untouched");
  assert.equal(env.children()[0], kids[0]);
});

test("a plain array source renders once and never re-renders", () => {
  const env = setup();
  let renders = 0;
  const render = (s: string) => {
    renders += 1;
    return html`<li>${s}</li>`;
  };
  const result = keyed([item("a").id, item("b").id], { key: (s: string) => s }, render);
  mount(result, env.host);
  assert.equal(renders, 2);
  assert.equal(env.host.textContent, "ab");

  // Nothing is reactive: unrelated signal activity changes nothing.
  const unrelated = signal(1);
  batch(() => unrelated.set(2));
  assert.equal(renders, 2, "no re-render without a reactive source");
  assert.equal(env.host.textContent, "ab");
});

test("a computed source drives reconciliation", () => {
  const env = setup();
  const items = signal<Item[]>([item("c"), item("a"), item("b")]);
  const sorted = computed(() =>
    [...items()].sort((x, y) => x.id.localeCompare(y.id)),
  );
  const result = keyed(sorted, keyOf, renderItem);
  mount(result, env.host);
  assert.equal(env.host.textContent, "abc");

  batch(() => items.set([item("b"), item("d"), item("a")]));
  const kids = env.children();
  assert.equal(env.host.textContent, "abd", "kept sorted by the computed");
  assert.equal(kids[0]?.textContent, "a");
});