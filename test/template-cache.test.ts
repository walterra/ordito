import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { keyed } from "../src/dom/keyed.ts";
import {
  parseCacheStats,
  resetParseCacheStats,
} from "../src/devtools/parse-cache.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
    };
  };
};

function setup(tag: string): Element {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement(tag);
  return host;
}

// (a) hits/misses -----------------------------------------------------------

test("two invocations from one literal site: exactly 1 miss, 1 hit", () => {
  setup("div");
  resetParseCacheStats();
  const row = (label: string): TemplateResult =>
    html`<li class="row">${label}</li>`;
  row("a");
  row("b");
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 1 });
});

test("different literal sites parse separately", () => {
  setup("div");
  resetParseCacheStats();
  const rowA = (label: string): TemplateResult =>
    html`<li class="a">${label}</li>`;
  const rowB = (label: string): TemplateResult =>
    html`<li class="b">${label}</li>`;
  rowA("1");
  rowB("1");
  assert.deepEqual(parseCacheStats(), { hits: 0, misses: 2 });
  rowA("2");
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 2 });
});

test("repeated invocations keep hitting the same cache entry", () => {
  setup("div");
  resetParseCacheStats();
  const site = (x: number): TemplateResult =>
    html`<p class="site">${x}</p>`;
  for (let i = 0; i < 10; i += 1) site(i);
  assert.deepEqual(parseCacheStats(), { hits: 9, misses: 1 });
});

// (b) independence ----------------------------------------------------------

test("two instantiations from one cached site bind their own values", () => {
  const host = setup("div");
  resetParseCacheStats();
  const a = signal("A");
  const b = signal("B");
  // ONE call site, instantiated twice with different reactive values.
  const cell = (value: () => unknown): TemplateResult =>
    html`<p class="cell">${value}</p>`;
  const first = cell(a);
  const second = cell(b);
  mount(first, host);
  mount(second, host);
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 1 });
  assert.equal(host.textContent, "AB");
  batch(() => a.set("A2"));
  // Only the first instance's DOM changed.
  assert.equal(host.textContent, "A2B");
  batch(() => b.set("B2"));
  assert.equal(host.textContent, "A2B2");
});

test("keyed list of 5 items from one call site renders 5 independent rows", () => {
  const host = setup("div");
  resetParseCacheStats();
  const items = [
    { id: 1, label: "one" },
    { id: 2, label: "two" },
    { id: 3, label: "three" },
    { id: 4, label: "four" },
    { id: 5, label: "five" },
  ];
  const rows = signal(items);
  /** Per-item counter signals: the proof that bindings are per-instance. */
  const counters = new Map<number, { (): number; set(v: number): void }>();
  const row = (item: { id: number; label: string }): TemplateResult => {
    const count = signal(0);
    counters.set(item.id, count);
    return html`<li data-id="${item.id}">${item.label} (${count})</li>`;
  };
  const list = keyed(rows, { key: (item) => item.id }, row);
  mount(list, host);

  // 5 rows from a single call site: exactly 1 parse, 4 reuses.
  assert.deepEqual(parseCacheStats(), { hits: 4, misses: 1 });
  const lis = [...host.querySelectorAll("li")];
  assert.equal(lis.length, 5);
  assert.deepEqual(
    lis.map((li) => li.textContent),
    ["one (0)", "two (0)", "three (0)", "four (0)", "five (0)"],
  );

  // Updating ONE item's counter touches only its own row.
  const three = counters.get(3);
  assert.ok(three !== undefined);
  batch(() => three.set(7));
  assert.deepEqual(
    lis.map((li) => li.textContent),
    ["one (0)", "two (0)", "three (7)", "four (0)", "five (0)"],
  );
  // Still zero extra parses.
  assert.deepEqual(parseCacheStats(), { hits: 4, misses: 1 });
});

test("keyed re-render of surviving items never re-parses", () => {
  const host = setup("div");
  resetParseCacheStats();
  interface Row {
    id: number;
    label: string;
  }
  const rows = signal<Row[]>([
    { id: 1, label: "one" },
    { id: 2, label: "two" },
  ]);
  const row = (item: Row): TemplateResult =>
    html`<li data-id="${item.id}">${item.label}</li>`;
  const list = keyed(rows, { key: (item) => item.id }, row);
  mount(list, host);
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 1 });

  // Insert: the new item instantiates from the cached program (a hit),
  // surviving items are only moved, never re-parsed.
  batch(() => rows.set([...rows.peek(), { id: 3, label: "three" }]));
  assert.equal(host.querySelectorAll("li").length, 3);
  assert.deepEqual(parseCacheStats(), { hits: 2, misses: 1 });

  // Remove: no invocation at all, cached program untouched.
  batch(() => rows.set([{ id: 2, label: "two" }, { id: 3, label: "three" }]));
  assert.deepEqual(
    [...host.querySelectorAll("li")].map((li) => li.getAttribute("data-id")),
    ["2", "3"],
  );
  assert.deepEqual(parseCacheStats(), { hits: 2, misses: 1 });
});

test("attribute interpolation from a cached site stays per-instance", () => {
  const host = setup("div");
  resetParseCacheStats();
  const box = (cls: () => string): TemplateResult =>
    html`<div class="${cls}"></div>`;
  const a = signal("a");
  const b = signal("b");
  const first = box(a);
  const second = box(b);
  mount(first, host);
  mount(second, host);
  const divs = [...host.querySelectorAll("div")];
  assert.equal(divs[0]?.getAttribute("class"), "a");
  assert.equal(divs[1]?.getAttribute("class"), "b");
  batch(() => a.set("a2"));
  assert.equal(divs[0]?.getAttribute("class"), "a2");
  assert.equal(divs[1]?.getAttribute("class"), "b");
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 1 });
});

// (d) reset -------------------------------------------------------------------

test("resetParseCacheStats zeroes the counters", () => {
  setup("div");
  resetParseCacheStats();
  const site = (x: number): TemplateResult => html`<p>${x}</p>`;
  site(1);
  site(2);
  site(3);
  assert.deepEqual(parseCacheStats(), { hits: 2, misses: 1 });
  resetParseCacheStats();
  assert.deepEqual(parseCacheStats(), { hits: 0, misses: 0 });
  site(4);
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 0 });
});

test("parseCacheStats returns snapshots, not live counters", () => {
  setup("div");
  resetParseCacheStats();
  const site = (x: number): TemplateResult => html`<p>${x}</p>`;
  site(1);
  const snapshot = parseCacheStats();
  site(2);
  assert.deepEqual(snapshot, { hits: 0, misses: 1 });
  assert.deepEqual(parseCacheStats(), { hits: 1, misses: 1 });
});