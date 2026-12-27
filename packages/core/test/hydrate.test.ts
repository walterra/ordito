/**
 * Hydration workstream: hydrate() adopts server-rendered markup — bindings
 * are wired onto the EXISTING DOM (node identity preserved for structure),
 * updates flow into it, listeners fire, the disposer tears everything down,
 * structural mismatches throw, compile() factories adopt identically, and
 * resource-driven views hydrate flash-free on top of a rehydrated payload.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { compile } from "../src/compiler/compile.ts";
import { renderToString } from "../src/ssr/render.ts";
import { hydrate } from "../src/ssr/hydrate.ts";
import { dehydrate, rehydrate } from "../src/ssr/payload.ts";
import { resource, type ResourceState } from "../src/resource/resource.ts";
import { clearResourceCache } from "../src/resource/cache.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

/** Sentinel the compiler/runtime use for interpolations (see compile tests). */
const S = "\uE000";

const settle = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Make `markup`'s DOM the global document, returning the window and its
 * body. Used both for the "server" phase (an empty DOM to render into)
 * and the "client" phase (a fresh DOM containing the server markup).
 */
function useDom(markup = "") {
  const dom = new JSDOM(`<!doctype html><html><body>${markup}</body></html>`);
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  return window;
}

interface ClientEnv {
  /** The root element handed to hydrate(). */
  root: Element;
  /** Dispatch a bubbling event, as a user interaction would. */
  fire(el: Element, type: string): void;
}

/**
 * Start a "client": a fresh JSDOM containing `markup`, made the global
 * document, with `body` as the hydration host. Must be called BEFORE any
 * client-side template/compilation work so the runtime binds to this DOM.
 */
function startClient(markup: string): ClientEnv {
  const window = useDom(markup);
  return {
    root: window.document.body,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

// --- (a)+(b) html(): identity, liveness, two-way, listeners, dispose ---

test("hydrate(html): preserves node identity and makes bindings live", () => {
  // -- server: build the view, serialize it, tear it down --
  useDom();
  const name = signal("world");
  const cls = signal("");
  const text = signal("hello");
  let clicks = 0;
  const serverView = html`<main><h1>${name}</h1><div class="${cls}"><input value="${text}" /><button onclick=${() => (clicks += 1)}>go</button></div></main>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  // -- client: the SAME markup, parsed from a string --
  const env = startClient(markup);
  const parsedH1 = env.root.querySelector("h1");
  const parsedDiv = env.root.querySelector("div");
  const parsedInput = env.root.querySelector("input");
  const parsedButton = env.root.querySelector("button");
  assert.ok(parsedH1 && parsedDiv && parsedInput && parsedButton);
  assert.equal(parsedH1.textContent, "world");

  const dispose = hydrate(env.root, () =>
    html`<main><h1>${name}</h1><div class="${cls}"><input value="${text}" /><button onclick=${() => (clicks += 1)}>go</button></div></main>`,
  );

  // structure elements are the SAME Node objects the parser produced,
  // and nothing was duplicated or recreated around them
  assert.equal(env.root.querySelectorAll("main").length, 1);
  assert.equal(env.root.querySelectorAll("h1").length, 1);
  assert.equal(env.root.querySelector("h1"), parsedH1);
  assert.equal(env.root.querySelector("div"), parsedDiv);
  assert.equal(env.root.querySelector("input"), parsedInput);
  assert.equal(env.root.querySelector("button"), parsedButton);
  assert.equal(env.root.firstElementChild?.tagName, "MAIN");
  assert.equal(env.root.firstElementChild, parsedH1?.parentElement);

  // text binding is live: signal updates reflect into the existing DOM
  batch(() => name.set("ordito"));
  assert.equal(parsedH1.textContent, "ordito");
  assert.equal(env.root.textContent?.includes("ordito"), true);

  // attribute binding is live, including re-add after removal
  batch(() => cls.set("btn"));
  assert.equal(parsedDiv.getAttribute("class"), "btn");
  batch(() => cls.set(null as unknown as string));
  assert.equal(parsedDiv.getAttribute("class"), null);

  // two-way input: the signal seeded the property, typing writes back
  assert.equal((parsedInput as HTMLInputElement).value, "hello");
  batch(() => text.set("updated"));
  assert.equal((parsedInput as HTMLInputElement).value, "updated");
  (parsedInput as HTMLInputElement).value = "typed by user";
  env.fire(parsedInput, "input");
  assert.equal(text.peek(), "typed by user");

  // listeners fire
  env.fire(parsedButton, "click");
  env.fire(parsedButton, "click");
  assert.equal(clicks, 2);

  // the disposer tears everything down, and is idempotent
  dispose();
  dispose();
  batch(() => name.set("stopped"));
  assert.equal(parsedH1.textContent, "ordito");
  batch(() => cls.set("late"));
  assert.equal(parsedDiv.getAttribute("class"), null);
  env.fire(parsedButton, "click");
  assert.equal(clicks, 2);
  (parsedInput as HTMLInputElement).value = "after dispose";
  env.fire(parsedInput, "input");
  assert.equal(text.peek(), "typed by user");
});

test("hydrate(html): empty-value slots still hydrate (no flash of markup drift)", () => {
  useDom();
  const name = signal("");
  const serverView = html`<p class="${signal("")}">${name}</p>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  const env = startClient(markup);
  const parsedP = env.root.querySelector("p");
  assert.ok(parsedP);
  const dispose = hydrate(env.root, () => html`<p class="${signal("")}">${name}</p>`);
  assert.equal(env.root.querySelector("p"), parsedP);
  batch(() => name.set("text"));
  assert.equal(parsedP.textContent, "text");
  dispose();
});

// --- (c) mismatch throws with a useful message ---

test("hydrate: structural mismatch throws a clear error, never re-renders", () => {
  useDom();
  const name = signal("world");
  const serverView = html`<main><div class="card">${name}</div></main>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  // wrong tag at the div position
  {
    const env = startClient(markup.replace("<div", "<span").replace("</div>", "</span>"));
    const before = env.root.innerHTML;
    assert.throws(
      () => hydrate(env.root, () => html`<main><div class="card">${name}</div></main>`),
      /ordito: hydration mismatch at "<body> > <main>": expected <div> but found <span>/,
    );
    assert.equal(env.root.innerHTML, before, "the DOM is untouched after a mismatch");
  }

  // missing structure
  {
    const env = startClient("<main></main>");
    assert.throws(
      () => hydrate(env.root, () => html`<main><div class="card">${name}</div></main>`),
      /hydration mismatch.*ran out of nodes/,
    );
  }

  // extra nodes the template does not know about
  {
    const env = startClient(`${markup}<p>stray</p>`);
    assert.throws(
      () => hydrate(env.root, () => html`<main><div class="card">${name}</div></main>`),
      /hydration mismatch.*unexpected extra nodes/,
    );
  }

  // attribute drift
  {
    const env = startClient(markup.replace('class="card"', 'class="other"'));
    assert.throws(
      () => hydrate(env.root, () => html`<main><div class="card">${name}</div></main>`),
      /attribute "class".*other.*template expects "card"/,
    );
  }
});

// --- (d) compile() factories hydrate identically ---

test("hydrate(compile): factory output adopts onto existing markup", () => {
  useDom();
  const name = signal("world");
  const count = signal(0);
  let clicks = 0;

  const serverView = html`<section><h1>${name}</h1><output>${count}</output><button onclick=${() => (clicks += 1)}>go</button></section>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  const env = startClient(markup);
  const parsedH1 = env.root.querySelector("h1");
  const parsedOutput = env.root.querySelector("output");
  const parsedButton = env.root.querySelector("button");
  assert.ok(parsedH1 && parsedOutput && parsedButton);

  const factory = compile(
    `<section><h1>${S}0${S}</h1><output>${S}1${S}</output><button onclick=${S}2${S}>go</button></section>`,
  );
  const dispose = hydrate(env.root, () =>
    factory([name, count, () => (clicks += 1)]),
  );

  assert.equal(env.root.querySelector("h1"), parsedH1);
  assert.equal(env.root.querySelector("output"), parsedOutput);
  assert.equal(env.root.querySelector("button"), parsedButton);

  batch(() => {
    name.set("ordito");
    count.set(7);
  });
  assert.equal(parsedH1.textContent, "ordito");
  assert.equal(parsedOutput.textContent, "7");

  env.fire(parsedButton, "click");
  assert.equal(clicks, 1);

  dispose();
  batch(() => name.set("stopped"));
  assert.equal(parsedH1.textContent, "ordito");
  env.fire(parsedButton, "click");
  assert.equal(clicks, 1);
});

test("hydrate(compile): a compile server view and a compile client view round-trip", () => {
  useDom();
  const name = signal("world");
  const serverView = compile(`<article><p>${S}0${S}</p></article>`)([name]);
  const markup = renderToString(serverView);
  serverView.dispose();

  const env = startClient(markup);
  const parsedP = env.root.querySelector("p");
  assert.ok(parsedP);
  const dispose = hydrate(env.root, () => compile(`<article><p>${S}0${S}</p></article>`)([name]));
  assert.equal(env.root.querySelector("p"), parsedP);
  batch(() => name.set("hydrated"));
  assert.equal(parsedP.textContent, "hydrated");
  dispose();
});

// --- (e) resource-driven view + rehydrate(): flash-free first paint ---

test("hydrate + rehydrate: resource-driven view hydrates instantly with data", async () => {
  const list = (items: () => ResourceState<string[]>) =>
    computed(() => {
      const state = items();
      const data =
        state.status !== "pending" && state.data !== undefined ? state.data : [];
      return data.map((item) => html`<li>${item}</li>`);
    });

  // -- server: resource settles, view renders, cache dehydrates --
  useDom();
  clearResourceCache();
  const posts = resource<string[]>(
    async () => {
      await settle(1);
      return ["first", "second"];
    },
    { key: "hydrate-res", swr: 60_000 },
  );
  const serverView = html`<ul>${list(() => posts())}</ul>`;
  await settle();
  const markup = renderToString(serverView);
  assert.ok(markup.includes("<li>first</li>"), markup);
  const payload = dehydrate();
  serverView.dispose();

  // -- client: fresh DOM with the server markup, rehydrated cache --
  const env = startClient(markup);
  const parsedUl = env.root.querySelector("ul");
  assert.ok(parsedUl);

  clearResourceCache();
  rehydrate(payload);
  let fetches = 0;
  const clientPosts = resource<string[]>(
    async () => {
      fetches += 1;
      throw new Error("client fetcher must never run");
    },
    { key: "hydrate-res", swr: 60_000 },
  );
  // The data is already present BEFORE the first render: no pending flash.
  assert.equal(clientPosts().status, "fresh");

  const dispose = hydrate(env.root, () => html`<ul>${list(() => clientPosts())}</ul>`);

  // the <ul> is the server's node; its contents are the live list
  assert.equal(env.root.querySelector("ul"), parsedUl);
  assert.equal(parsedUl.textContent, "firstsecond");
  assert.equal(parsedUl.querySelectorAll("li").length, 2);
  assert.equal(fetches, 0, "the restored data served the view without fetching");

  // list bindings stay live after hydration
  await settle(30);
  assert.equal(fetches, 0);
  assert.equal(clientPosts().status, "fresh");

  dispose();
});

test("hydrate: text slots adjacent to other text rebuild around markers", () => {
  useDom();
  const user = signal("Ada");
  const serverView = html`<p>hello ${user}, welcome!</p>`;
  const markup = renderToString(serverView);
  serverView.dispose();

  const env = startClient(markup);
  const parsedP = env.root.querySelector("p");
  assert.ok(parsedP);
  const dispose = hydrate(env.root, () => html`<p>hello ${user}, welcome!</p>`);
  assert.equal(env.root.querySelector("p"), parsedP);
  assert.equal(parsedP.textContent, "hello Ada, welcome!");
  batch(() => user.set("Grace"));
  assert.equal(parsedP.textContent, "hello Grace, welcome!");
  dispose();
});

test("hydrate: nested template values replace their server-rendered nodes", () => {
  const inner = signal("inner");
  const env = startClient("<section><em>inner</em></section>");
  const parsedSection = env.root.querySelector("section");
  const parsedEm = env.root.querySelector("em");
  assert.ok(parsedSection && parsedEm);

  // The nested template is built OUTSIDE the adopt window: hydrate adopts
  // the component's own template and inserts the nested one where the
  // server rendered it.
  const nested = html`<em>${inner}</em>`;
  const em = nested.fragment.firstChild;
  const dispose = hydrate(env.root, () => html`<section>${nested}</section>`);

  // the section is the server's node; the nested content is the client's
  assert.equal(env.root.querySelector("section"), parsedSection);
  assert.notEqual(env.root.querySelector("em"), parsedEm);
  assert.equal(env.root.querySelector("em"), em);
  batch(() => inner.set("changed"));
  assert.equal(env.root.querySelector("em")?.textContent, "changed");
  dispose();
});