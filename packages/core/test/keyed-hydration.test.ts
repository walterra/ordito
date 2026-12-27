/**
 * Keyed-list hydration: keyed() slots ADOPT server-rendered item nodes by
 * key during hydrate() instead of re-rendering. The 500-row acceptance bar
 * (zero node replacements), focus surviving hydration with bindings still
 * live, key-set drift between server render and hydrate (missing keys
 * appended, stale keys removed), unkeyed array slots keeping the old
 * re-render behavior, and a directly-hydrated keyed list.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, type Signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { keyed } from "../src/dom/keyed.ts";
import { renderToString } from "../src/ssr/render.ts";
import { hydrate } from "../src/ssr/hydrate.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

/**
 * Make `markup`'s DOM the global document (server phase: an empty DOM;
 * client phase: a fresh DOM containing the server markup).
 */
function useDom(markup = ""): Window {
  const dom = new JSDOM(`<!doctype html><html><body>${markup}</body></html>`);
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  return window;
}

interface Row {
  id: string;
  title: Signal<string>;
}

const row = (id: string, title = `row ${id}`): Row => ({ id, title: signal(title) });
const keyOf = { key: (r: Row): string => r.id };
const renderItem = (r: Row): TemplateResult =>
  html`<li class="row"><span>${r.title}</span><input value="${r.title}"></li>`;

const rowNodes = (root: Element): Element[] => [
  ...root.querySelectorAll("li.row"),
];

// --- (a) 500-row list: zero node replacements ---

test("500-row keyed list hydrates with every row the same Node object", () => {
  // -- server: render the list, serialize, tear down --
  useDom();
  const rows: Row[] = Array.from({ length: 500 }, (_, i) => row(`r${i}`));
  const serverView = html`<ul>${keyed(rows, keyOf, renderItem)}</ul>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  // the identity marker is part of the serialized output
  assert.ok(markup.includes('data-okey="r0"'), markup.slice(0, 200));
  assert.ok(markup.includes('data-okey="r499"'));

  // -- client: fresh DOM with the server markup --
  const window = useDom(markup);
  const root = window.document.body;
  const parsedRows = rowNodes(root);
  assert.equal(parsedRows.length, 500);
  const parsedUl = root.querySelector("ul");
  assert.ok(parsedUl);

  const dispose = hydrate(root, () =>
    html`<ul>${keyed(rows, keyOf, renderItem)}</ul>`,
  );

  const hydratedRows = rowNodes(root);
  assert.equal(hydratedRows.length, 500, "no rows added or dropped");
  let replacements = 0;
  for (let i = 0; i < 500; i += 1) {
    if (hydratedRows[i] !== parsedRows[i]) replacements += 1;
  }
  assert.equal(replacements, 0, "zero node replacements");
  assert.equal(root.querySelector("ul"), parsedUl, "the container is adopted too");
  assert.equal(root.querySelectorAll("li").length, 500, "nothing duplicated");

  dispose();
});

// --- (b) focus survives; bindings still live ---

test("focused input inside row 250 survives hydration; signal updates stay live", () => {
  useDom();
  const serverRows: Row[] = Array.from({ length: 500 }, (_, i) => row(`r${i}`));
  const serverView = html`<ul>${keyed(serverRows, keyOf, renderItem)}</ul>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  const window = useDom(markup);
  const root = window.document.body;
  const parsedRows = rowNodes(root);
  const input250 = parsedRows[250]?.querySelector("input") as HTMLInputElement;
  assert.ok(input250);
  input250.focus();
  assert.equal(window.document.activeElement, input250, "precondition: focused");

  // The client list is reactive; row 250's title drives its content.
  const clientRows = signal([...serverRows]);
  hydrate(root, () => html`<ul>${keyed(clientRows, keyOf, renderItem)}</ul>`);

  assert.equal(
    window.document.activeElement,
    input250,
    "the very same input is still focused after hydration",
  );
  assert.equal(rowNodes(root)[250], parsedRows[250], "row 250 is the server's node");

  // the adopted row's bindings are live: its title signal drives its content
  batch(() => serverRows[250]?.title.set("edited"));
  const span = parsedRows[250]?.querySelector("span");
  assert.equal(span?.textContent, "edited");
  assert.equal(input250.value, "edited");

  // and the list itself is still reactive: a new key appends a fresh row
  batch(() => clientRows.set([...serverRows, row("r500")]));
  const grown = rowNodes(root);
  assert.equal(grown.length, 501);
  assert.equal(grown[500]?.getAttribute("data-okey"), "r500", "the new row is appended");
  assert.equal(grown[250], parsedRows[250], "every surviving row is untouched");
});

// --- (c) key-set drift between server render and hydrate ---

test("key set changes: missing keys appended, stale keys removed", () => {
  // -- server rendered [a, b, c] --
  useDom();
  const serverRows = [row("a"), row("b"), row("c")];
  const serverView = html`<ul>${keyed(serverRows, keyOf, renderItem)}</ul>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  // -- client's list is [b, c, d]: a is stale, d is new --
  const window = useDom(markup);
  const root = window.document.body;
  const parsed = new Map<string, Element>(
    rowNodes(root).map((li) => [li.getAttribute("data-okey") ?? "", li]),
  );
  assert.equal(parsed.size, 3);

  const clientRows = [row("b"), row("c"), row("d")];
  const items = signal(clientRows);
  hydrate(root, () => html`<ul>${keyed(items, keyOf, renderItem)}</ul>`);

  const keys = rowNodes(root).map((li) => li.getAttribute("data-okey"));
  assert.deepEqual(keys, ["b", "c", "d"], "stale key a removed, new key d appended");
  assert.equal(root.querySelector('[data-okey="a"]'), null);
  assert.equal(rowNodes(root)[0], parsed.get("b"), "b is the server's node");
  assert.equal(rowNodes(root)[1], parsed.get("c"), "c is the server's node");
  assert.notEqual(rowNodes(root)[2], parsed.get("a"), "d is freshly created");

  // the adopted items stay reactive; eviction still works
  batch(() => clientRows[0]?.title.set("b2"));
  assert.equal(rowNodes(root)[0]?.querySelector("span")?.textContent, "b2");
  batch(() => items.set([clientRows[1]!, clientRows[2]!]));
  assert.deepEqual(
    rowNodes(root).map((li) => li.getAttribute("data-okey")),
    ["c", "d"],
  );
  assert.equal(root.querySelector("li.row"), parsed.get("c"), "c survived the update");
});

// --- (d) unkeyed array slots keep the OLD behavior ---

test("unkeyed array slots still re-render (old behavior, unchanged)", () => {
  const makeList = (): TemplateResult[] => [html`<li>a</li>`, html`<li>b</li>`];

  // -- server --
  useDom();
  const items = signal(makeList());
  const serverView = html`<ul>${items}</ul>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  // -- client: fresh templates (the server's belong to the server's DOM),
  // then hydrate: the slot's contents re-render rather than adopt --
  const window = useDom(markup);
  const root = window.document.body;
  const parsedRows = [...root.querySelectorAll("li")];
  const clientItems = signal(makeList());
  void items;

  hydrate(root, () => html`<ul>${clientItems}</ul>`);
  const hydrated = [...root.querySelectorAll("li")];
  assert.equal(hydrated.length, 2);
  assert.notEqual(
    hydrated[0],
    parsedRows[0],
    "hydration re-renders unkeyed slot contents (v0.1 list behavior)",
  );

  // a change rebuilds the whole list — nodes are replaced, not reused
  batch(() => clientItems.set(makeList()));
  const after = [...root.querySelectorAll("li")];
  assert.equal(after.length, 2);
  assert.notEqual(after[0], hydrated[0], "full re-render on change, as before");
});

test("the same update on a keyed list keeps surviving rows (contrast)", () => {
  useDom();
  const keyedRows = [row("a"), row("b")];
  const keyedItems = signal(keyedRows);
  const keyedServer = html`<ul>${keyed(keyedItems, keyOf, renderItem)}</ul>`;
  const keyedMarkup = renderToString(keyedServer);
  keyedServer.dispose();

  const window = useDom(keyedMarkup);
  const keyedRoot = window.document.body;
  const parsedKeyed = rowNodes(keyedRoot);
  hydrate(keyedRoot, () => html`<ul>${keyed(keyedItems, keyOf, renderItem)}</ul>`);
  assert.equal(rowNodes(keyedRoot)[0], parsedKeyed[0], "keyed rows are adopted");

  // a rebuild with the same keys: identical nodes, no re-render
  batch(() => keyedItems.set([...keyedRows]));
  assert.equal(rowNodes(keyedRoot)[0], parsedKeyed[0], "the very same node object");
  assert.equal(rowNodes(keyedRoot)[1], parsedKeyed[1], "the very same node object");
});

// --- (e) a directly-hydrated keyed list adopts too ---

test("hydrate() of a keyed result directly adopts the server's rows", () => {
  useDom();
  const rows = [row("a"), row("b")];
  const serverView = html`<ul>${keyed(rows, keyOf, renderItem)}</ul>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  const window = useDom(markup);
  const root = window.document.body;
  const parsedRows = rowNodes(root);

  const dispose = hydrate(root, () => keyed(rows, keyOf, renderItem));
  assert.equal(rowNodes(root)[0], parsedRows[0], "row a adopted");
  assert.equal(rowNodes(root)[1], parsedRows[1], "row b adopted");
  dispose();
});