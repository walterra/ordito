import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { settle } from "../src/testing/async.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { compile } from "../src/compiler/compile.ts";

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

function setup(): { document: Document; host: Element } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  return { document: window.document, host };
}

// --- #131: a slot bound to a computed that switches between a single
// TemplateResult and a TemplateResult[] must RE-BIND, in both directions.

test("#131: computed switching single template -> list re-binds the slot", async () => {
  const { host } = setup();
  const rows = signal<string[]>([]);
  const row = (r: string): TemplateResult => html`<li>${r}</li>`;
  const view = html`<div data-testid="a">${computed(() => {
    const list = rows();
    if (list.length === 0) return html`<div>none</div>`;
    return list.map((r) => row(r));
  })}</div>`;
  mount(view, host);

  // Initial: single template branch.
  assert.equal(host.querySelector('[data-testid="a"]')?.innerHTML, "<div>none</div>");

  rows.set(["x"]);
  await settle();
  // List branch: the slot re-bound; no stale "[object Object]" anywhere.
  assert.equal(host.textContent, "x");
  assert.ok(
    !host.textContent?.includes("[object Object]"),
    "the slot must not render [object Object] after switching to a list",
  );
  assert.equal(host.querySelectorAll("li").length, 1);
  assert.equal(host.firstElementChild?.querySelector("li")?.textContent, "x");

  rows.set(["x", "y", "z"]);
  await settle();
  assert.equal(host.textContent, "xyz");
  assert.equal(host.querySelectorAll("li").length, 3);

  view.dispose();
});

test("#131: computed switching list -> single template re-binds the slot back", async () => {
  const { host } = setup();
  const rows = signal<string[]>(["a", "b"]);
  const row = (r: string): TemplateResult => html`<li>${r}</li>`;
  const view = html`<div>${computed(() => {
    const list = rows();
    if (list.length === 0) return html`<em>empty</em>`;
    return list.map((r) => row(r));
  })}</div>`;
  mount(view, host);
  assert.equal(host.textContent, "ab");

  rows.set([]);
  await settle();
  assert.equal(host.innerHTML, "<div><em>empty</em></div>");
  assert.equal(host.querySelectorAll("li").length, 0);

  // And back the other way again: a full list -> single -> list cycle.
  rows.set(["c", "d"]);
  await settle();
  assert.equal(host.textContent, "cd");
  assert.equal(host.querySelectorAll("li").length, 2);

  view.dispose();
});

test("#131: a single template in a list of one is distinct from a bare single template", async () => {
  const { host } = setup();
  // Both branches render ONE <p>, but via different kinds: the slot must
  // re-bind across the kind boundary, not just compare rendered text.
  const value = signal<0 | 1 | 2>(0); // 0: bare template, 1: [template], 2: template
  const pick = (): TemplateResult => html`<p>${value()}</p>`;
  const view = html`<div>${computed(() => {
    const v = value();
    if (v === 1) return [pick()];
    return pick();
  })}</div>`;
  mount(view, host);
  assert.equal(host.textContent, "0");
  assert.equal(host.querySelectorAll("p").length, 1);

  value.set(1); // bare -> [one]: still one <p>, but re-bound
  await settle();
  assert.equal(host.textContent, "1");
  assert.equal(host.querySelectorAll("p").length, 1);

  value.set(2); // [one] -> bare
  await settle();
  assert.equal(host.textContent, "2");
  assert.equal(host.querySelectorAll("p").length, 1);

  view.dispose();
});

test("#131: nested slots inside switched branches stay reactive", async () => {
  const { host } = setup();
  const flag = signal(false);
  const inner = signal("a");
  const view = html`<div>${computed(() =>
    flag() ? html`<section><span>${inner}</span></section>` : [html`<b>${inner}</b>`],
  )}</div>`;
  mount(view, host);
  assert.equal(host.textContent, "a");
  assert.equal(host.querySelector("b")?.tagName, "B");

  flag.set(true);
  await settle();
  assert.equal(host.querySelector("section")?.querySelector("span")?.textContent, "a");

  // The NESTED slot inside the new branch is live, not frozen markup.
  inner.set("b");
  await settle();
  assert.equal(host.textContent, "b");

  flag.set(false);
  await settle();
  assert.equal(host.querySelector("b")?.textContent, "b");
  inner.set("c");
  await settle();
  assert.equal(host.textContent, "c");

  view.dispose();
});

test("#131: list items keep node identity across re-renders after a kind cycle", async () => {
  const { host } = setup();
  const row = (r: string): TemplateResult => html`<li>${r}</li>`;
  // Stable item identities (the same TemplateResult objects across renders)
  // so the list's identity reuse is observable.
  const itemA = row("a");
  const itemB = row("b");
  const state = signal<unknown>([itemA, itemB]);
  const view = html`<div>${computed(() => state())}</div>`;
  mount(view, host);

  const firstLi = host.querySelector("li");
  assert.ok(firstLi !== null);
  state.set(html`<em>empty</em>`); // list -> single: the list tears down and
  await settle(); // disposes its item templates (they left the list).
  assert.equal(host.textContent, "empty");

  // Fresh items when the list comes back (disposed templates are not
  // re-enterable), and the list's own identity reuse resumes working per
  // render within the new list phase.
  const freshA = row("a");
  state.set([freshA, row("b")]); // single -> list
  await settle();
  assert.equal(host.textContent, "ab");
  const firstFreshLi = host.querySelectorAll("li")[0];
  assert.ok(firstFreshLi !== null);
  assert.equal(host.querySelectorAll("li").length, 2);

  // Mutate only the second item: identity-reuse keeps the first item's
  // nodes and creates fresh nodes for the changed one.
  state.set([freshA, row("z")]);
  await settle();
  assert.equal(host.textContent, "az");
  assert.equal(host.querySelectorAll("li")[0], firstFreshLi);

  view.dispose();
});

// The compiler's factories mirror the runtime and carry the same fix.
test("#131: compiled factories re-bind a switching slot too", async () => {
  const { host } = setup();
  const S = "\uE000";
  const rows = signal<string[]>([]);
  const row = (r: string): TemplateResult => html`<li>${r}</li>`;
  const view = compile(`<div>${S}0${S}</div>`)([
    computed(() => {
      const list = rows();
      if (list.length === 0) return html`<div>none</div>`;
      return list.map((r) => row(r));
    }),
  ]);
  mount(view, host);
  assert.equal(host.innerHTML, "<div><div>none</div></div>");

  rows.set(["x", "y"]);
  await settle();
  assert.equal(host.textContent, "xy");
  assert.equal(host.querySelectorAll("li").length, 2);

  rows.set([]);
  await settle();
  assert.equal(host.innerHTML, "<div><div>none</div></div>");

  view.dispose();
});

test("#131: stable-kind slots keep their existing semantics (no regression)", async () => {
  const { host } = setup();
  // Computed of plain strings stays a text binding.
  const n = signal(1);
  const doubled = computed(() => String(n() * 2));
  const view = html`<p>${doubled}</p>`;
  mount(view, host);
  assert.equal(host.textContent, "2");
  batch(() => n.set(3));
  await settle();
  assert.equal(host.textContent, "6");

  // Computed of an array stays a list binding (primitives as items).
  const items = signal(["a", "b"]);
  const view2 = html`<ul>${items}</ul>`;
  mount(view2, host);
  assert.equal(host.textContent, "6ab");
  batch(() => items.set(["x", "y", "z"]));
  await settle();
  assert.equal(host.textContent, "6xyz");

  view.dispose();
  view2.dispose();
});