/**
 * Tests for @orditojs/testing — RTL-dom queries over ordito's
 * deterministic primitives.
 *
 * jsdom is supplied by the test itself (createRequire, like core's suite):
 * the package never imports it. Each test installs a fresh jsdom window as
 * the globals the `html` runtime needs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { html, signal } from "@orditojs/core";
import {
  settle as coreSettle,
  waitFor as coreWaitFor,
  userEvent as coreUserEvent,
  defineHandles as coreDefineHandles,
} from "@orditojs/core/testing";
import {
  renderWith,
  settle,
  waitFor,
  userEvent,
  defineHandles,
} from "../src/index.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

/** Install a fresh jsdom window as the globals the html runtime needs. */
function setupDom(): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
}

// --- renderWith mounts + RTL queries find elements ---

test("renderWith mounts the view; getByRole/getByText find it", () => {
  setupDom();
  const view = renderWith(() => html`<button>Cancel</button>`);

  const button = view.getByRole("button", { name: "Cancel" });
  assert.equal(button.tagName, "BUTTON");
  assert.equal(button.textContent, "Cancel");

  // The same elements, found by text:
  assert.equal(view.getByText("Cancel"), button);

  // The container is exposed and holds exactly what was rendered.
  assert.equal(view.container.nodeType, 1);
  assert.equal(view.container.children.length, 1);
  view.dispose();
});

test("renderWith accepts a plain HTMLElement and mounts it", () => {
  setupDom();
  const el = document.createElement("p");
  el.textContent = "static markup";
  const view = renderWith(() => el);
  assert.equal(view.getByText("static markup").textContent, "static markup");
  view.dispose();
  // dispose removed the node from the container:
  assert.equal(view.container.querySelector("p"), null);
});

// --- query* return null; get* throw RTL's helpful messages ---

test("queryBy* return null on a miss; get* throw RTL's helpful error", () => {
  setupDom();
  const view = renderWith(() => html`<button>Cancel</button>`);

  assert.equal(view.queryByRole("button", { name: "Submit" }), null);
  assert.equal(view.queryAllByRole("button", { name: "Submit" }).length, 0);
  assert.equal(view.queryByText("Submit"), null);
  assert.equal(view.queryAllByText("Submit").length, 0);

  // RTL's error message is the helpful one (lists what IS there):
  assert.throws(
    () => view.getByRole("button", { name: "Submit" }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /unable to find/i);
      // ...and the printed DOM shows the Cancel button that IS rendered:
      assert.match(error.message, /button/i);
      assert.match(error.message, /Cancel/i);
      return true;
    },
  );
  view.dispose();
});

// --- signal-driven DOM update: findBy* resolves via settle polling ---

test("findBy* resolves after a signal-driven DOM update (settle discipline)", async () => {
  setupDom();
  const view = renderWith(() => {
    const count = signal(0);
    return html`
      <p>Count: ${count}</p>
      <button onclick=${() => count.update((n) => n + 1)}>Add</button>
    `;
  });

  view.getByText("Count: 0");
  userEvent.click(view.getByRole("button", { name: "Add" }));

  // Deterministic flush: the click wrote the signal, settle() ran the
  // binding effect — the DOM is current.
  await settle();
  view.getByText("Count: 1");

  // And findBy* polls the same settled graph (no sleeps): the element is
  // already there, so it resolves on the first settled poll.
  await view.findByText("Count: 1");

  // With an async state change, findBy* keeps polling through settle():
  const later = signal<string>("pending");
  const view2 = renderWith(() => html`<output>${later}</output>`);
  // flip after "the server answered":
  void Promise.resolve().then(() => later.set("done"));
  await view2.findByText("done");
  view2.dispose();
  view.dispose();
});

// --- findBy* honors the bounded watchdog ---

test("findBy* rejects through core's waitFor watchdog when nothing appears", async () => {
  setupDom();
  const view = renderWith(() => html`<p>nothing matches this</p>`);
  await assert.rejects(
    () => view.findByText("not in the dom", undefined, { timeout: 50 }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /waitFor timed out after 50ms/);
      return true;
    },
  );
  // findAll* uses the same watchdog:
  await assert.rejects(() =>
    view.findAllByText("not in the dom", undefined, { timeout: 50 }),
  );
  view.dispose();
});

// --- within() scoping ---

test("within() scopes queries to a subtree", () => {
  setupDom();
  const view = renderWith(() => html`
    <section>
      <button>Inner</button>
      <span>inner text</span>
    </section>
    <button>Outer</button>
  `);

  // Unscoped, there are two buttons:
  assert.equal(view.getAllByRole("button").length, 2);

  // Scoped to the section, only the inner one:
  const section = view.within("section");
  assert.equal(section.getByRole("button", { name: "Inner" }).textContent, "Inner");
  assert.equal(section.queryByRole("button", { name: "Outer" }), null);
  assert.equal(section.getByText("inner text").textContent, "inner text");

  // Scoping to an element works too, and a missing scope throws:
  const el = view.container.querySelector("section") as HTMLElement;
  assert.equal(
    view.within(el).getAllByRole("button").length,
    1,
  );
  assert.throws(() => view.within(".nope"), /found no element matching/);
  view.dispose();
});

// --- dispose() tears down: events stop firing ---

test("dispose() tears everything down; interactions stop firing", async () => {
  setupDom();
  let clicks = 0;
  const view = renderWith(() =>
    html`<button onclick=${() => { clicks += 1; }}>Go</button>`,
  );
  const button = view.getByRole("button", { name: "Go" });

  userEvent.click(button);
  await settle();
  assert.equal(clicks, 1);

  view.dispose();
  // The listener is disposed with the template — further events are inert
  // (the node itself is detached, but dispatching on it still proves it):
  userEvent.click(button);
  await settle();
  assert.equal(clicks, 1);
  assert.equal(view.container.querySelector("button"), null);
  // Idempotent:
  view.dispose();
});

// --- re-exports are the core ones (function identity) ---

test("settle/waitFor/userEvent/defineHandles re-export core's, by identity", () => {
  assert.equal(settle, coreSettle);
  assert.equal(waitFor, coreWaitFor);
  assert.equal(userEvent, coreUserEvent);
  assert.equal(defineHandles, coreDefineHandles);
});