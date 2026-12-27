import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { effectScope, type Scope } from "../src/kernel/scope.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { portal, type PortalResult } from "../src/dom/portal.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/** The jsdom window surface these tests use. */
type TestWindow = Window & {
  DOMParser: typeof DOMParser;
  Event: typeof Event;
};

interface Env {
  window: TestWindow;
  document: Document;
  /** A container element to mount into (attached to the document body). */
  host: Element;
  /** Dispatch a bubbling event on an element, as a user interaction would. */
  fire(el: Element, type: string): void;
}

function setup(markup = ""): Env {
  const dom = new JSDOM(
    `<!doctype html><html><body><div id="host">${markup}</div></body></html>`,
  );
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.getElementById("host") as Element;
  return {
    window,
    document: window.document,
    host,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

// ---------------------------------------------------------------------------
// portal
// ---------------------------------------------------------------------------

test("portal moves content into document.body by default and updates reactively", () => {
  const env = setup();
  const name = signal("world");
  const result = portal(html`<p class="tip">hello ${name}!</p>`);

  // The node lives in the body now, not in any host.
  const p = env.document.body.querySelector("p");
  assert.ok(p !== null, "expected the portal content in the body");
  assert.equal(p.textContent, "hello world!");
  assert.equal(result.nodes.length, 1);
  assert.equal(result.nodes[0], p);
  assert.equal(result.target, env.document.body);

  batch(() => name.set("ordito"));
  assert.equal(p.textContent, "hello ordito!");
  result.dispose();
});

test("portal inserts into an explicit target", () => {
  const env = setup();
  const layer = env.document.createElement("section");
  env.document.body.appendChild(layer);
  const result = portal(html`<span>escaped</span>`, { target: layer });
  assert.equal(layer.textContent, "escaped");
  assert.equal(env.host.textContent, "");
  result.dispose();
  assert.equal(layer.textContent, "");
});

test("portal dispose removes the nodes, stops the effects, and is idempotent", () => {
  const env = setup();
  const count = signal(0);
  const result = portal(
    html`<div><span>${count}</span><button onclick=${() => count.update((n) => n + 1)}>go</button></div>`,
  );
  const div = result.nodes[0] as Element;
  assert.equal(div.textContent, "0go");

  result.dispose();
  assert.equal(result.disposed, true);
  assert.equal(div.parentNode, null);
  assert.equal(env.document.body.textContent, "");

  // Effects are stopped: writing the signal after disposal updates nothing
  // and throws nothing.
  batch(() => count.set(99));
  assert.equal(div.textContent, "0go");

  // Disposing twice is a no-op.
  result.dispose();
  assert.equal(result.disposed, true);
});

test("disposing the owning scope tears the portal down (nested scope disposal)", () => {
  const env = setup();
  const outer = effectScope();
  let nested!: Scope;
  let result!: PortalResult;

  outer.run(() => {
    // A nested scope inside the outer one owns the portal.
    nested = effectScope();
    nested.run(() => {
      result = portal(html`<em>do not linger</em>`, { target: env.host });
    });
  });

  assert.equal(env.host.textContent, "do not linger");
  // Disposing just the nested (owning) scope tears the portal down.
  nested.dispose();
  assert.equal(env.host.textContent, "");
  assert.equal(result.disposed, true);

  // The outer scope's disposal must not blow up on the already-disposed portal.
  outer.dispose();
});

test("a portal created outside any scope only disposes explicitly", () => {
  const env = setup();
  const result = portal(html`<i>standalone</i>`);
  assert.equal(env.document.body.textContent.includes("standalone"), true);
  // A scope disposal here has no effect on the scope-less portal...
  const unrelated = effectScope();
  unrelated.dispose();
  assert.equal(result.disposed, false);
  result.dispose();
  assert.equal(result.disposed, true);
});

test("two-way input inside a portal keeps focus after a signal update (same as in-tree)", () => {
  const env = setup();
  const name = signal("in-tree");
  const other = signal("elsewhere");
  const inTree = mount(
    html`<label>in-tree <input value=${name} /></label>`,
    env.host,
  );
  const potted = portal(
    html`<label>portal <input value=${name} /><output>${other}</output></label>`,
  );

  const treeInput = env.host.querySelector("input") as HTMLInputElement;
  const portalInput = (potted.nodes[0] as Element | null)?.querySelector("input") as HTMLInputElement;
  assert.ok(portalInput !== null, "expected an input inside the portal");

  // Focus each input, type into it, then update an unrelated signal: the
  // focused input must keep focus and its typed value, identically in-tree
  // and in-portal.
  treeInput.focus();
  assert.equal(env.document.activeElement, treeInput);
  treeInput.value = "typed in-tree";
  env.fire(treeInput, "input");
  batch(() => other.set("ping"));
  assert.equal(env.document.activeElement, treeInput);
  assert.equal(name.peek(), "typed in-tree");
  assert.equal(treeInput.value, "typed in-tree");

  portalInput.focus();
  assert.equal(env.document.activeElement, portalInput);
  portalInput.value = "typed in portal";
  env.fire(portalInput, "input");
  // Update the very signal the portal input is bound to (its effect writes
  // control.value) plus a sibling slot in the same portal.
  batch(() => {
    other.set("pong");
    name.set("typed in portal");
  });
  assert.equal(env.document.activeElement, portalInput);
  assert.equal(name.peek(), "typed in portal");
  assert.equal(portalInput.value, "typed in portal");
  assert.equal(
    (potted.nodes[0] as Element | null)?.querySelector("output")?.textContent,
    "pong",
  );

  inTree();
  potted.dispose();
});
