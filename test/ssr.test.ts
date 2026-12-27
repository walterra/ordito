/**
 * SSR workstream: renderToString serialization (jsdom), resource-cache
 * dehydration/rehydration, and the end-to-end state-resumability contract:
 * a client resource built for a rehydrated key renders fresh data on its
 * first read without ever calling its fetcher.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { computed } from "../src/kernel/signal.ts";
import { html } from "../src/dom/template.ts";
import { resource, type ResourceState } from "../src/resource/resource.ts";
import { clearResourceCache, peekEntry } from "../src/resource/cache.ts";
import { renderToString } from "../src/ssr/render.ts";
import { dehydrate, rehydrate } from "../src/ssr/payload.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

const settle = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function setup(): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
}

/** List rows for a resource of strings, mirroring the integration view. */
function list(items: () => ResourceState<string[]>) {
  return computed(() => {
    const state = items();
    const data = state.status !== "pending" && state.data !== undefined ? state.data : [];
    return data.map((item) => html`<li>${item}</li>`);
  });
}

// --- renderToString ---

test("renderToString: serializes attributes and text with escaping, round-trips through jsdom", () => {
  setup();
  const view = html`<section id="main" data-x=${"<tag>"}>${"<&>"}<p>hi</p></section>`;
  const markup = renderToString(view);

  // escaped in the output text (HTML serializer: & < > in text). Attribute
  // escaping of < > is spec-version-dependent (newer serializers escape it
  // for XSS hardening); accept either form — the round-trip below is what matters.
  assert.ok(
    markup.includes('data-x="<tag>"') || markup.includes('data-x="&lt;tag&gt;"'),
    markup,
  );
  assert.ok(markup.includes("&lt;&amp;&gt;"), markup);

  // round-trip: parse the string back and compare structure
  const reparsed = new JSDOM(`<!doctype html><body>${markup}</body>`).window.document;
  const section = reparsed.querySelector("section");
  assert.ok(section);
  assert.equal(section.getAttribute("id"), "main");
  assert.equal(section.getAttribute("data-x"), "<tag>");
  assert.equal(section.textContent, "<&>hi");
  assert.equal(section.querySelector("p")?.textContent, "hi");
});

test("renderToString: escapes text nodes and attribute values (manual paths)", () => {
  setup();
  const view = html`<p class=${'a"b'}>${"<script>alert(1)</script>"}</p>`;
  const markup = renderToString(view);
  assert.ok(markup.includes('class="a&quot;b"'), markup);
  assert.ok(markup.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), markup);
  // the fragment is untouched and stays live
  assert.equal(view.fragment.querySelector("p")?.textContent, "<script>alert(1)</script>");
});

test("renderToString: falls back to manual serialization when outerHTML is unavailable", () => {
  setup();
  const view = html`<div id="wrap"><br><input value="x"><span>body</span></div>`;
  const wrap = view.fragment.querySelector("div");
  assert.ok(wrap);
  // simulate a runtime without Element.outerHTML
  Object.defineProperty(wrap, "outerHTML", { value: undefined, configurable: true });

  const markup = renderToString(view);
  assert.equal(
    markup,
    `<div id="wrap"><br><input value="x"><span>body</span></div>`,
  );

  // it still parses back to an equivalent structure
  const reparsed = new JSDOM(`<!doctype html><body>${markup}</body>`).window.document;
  assert.equal(reparsed.querySelector("div#wrap span")?.textContent, "body");
  assert.equal(reparsed.querySelector("input")?.getAttribute("value"), "x");
  assert.equal(reparsed.querySelectorAll("div > *").length, 3);
});

test("renderToString: empty fragment serializes to an empty string", () => {
  setup();
  assert.equal(renderToString(html``), "");
});

// --- dehydrate / rehydrate ---

test("payload: round-trip preserves status, data and updatedAt", async () => {
  setup();
  clearResourceCache();
  const users = resource<string[]>(async () => {
    await settle(1);
    return ["Ada", "Grace"];
  }, { key: "ssr-roundtrip", swr: 60_000 });
  users();
  await settle();
  const original = users.peek();

  const payload = dehydrate();
  clearResourceCache();
  assert.equal(peekEntry("ssr-roundtrip"), undefined);

  rehydrate(payload);
  const entry = peekEntry("ssr-roundtrip");
  assert.ok(entry);
  assert.deepEqual(entry.stateSignal.peek(), original);
  assert.equal(entry.stateSignal.peek().status, "fresh");
  assert.deepEqual(entry.stateSignal.peek().data, ["Ada", "Grace"]);
  assert.equal(entry.updatedAt, original.updatedAt);
});

test("payload: errored entries carry a serialized error message", async () => {
  setup();
  clearResourceCache();
  const broken = resource<string>(async () => {
    throw new Error("boom");
  }, { key: "ssr-error" });
  broken();
  await settle();

  const payload = dehydrate();
  const parsed = JSON.parse(payload) as { entries: Array<{ key: string; status: string; error?: { message?: string } }> };
  const entry = parsed.entries.find((e) => e.key === "ssr-error");
  assert.ok(entry);
  assert.equal(entry.status, "errored");
  assert.equal(entry.error?.message, "Error: boom");

  clearResourceCache();
  rehydrate(payload);
  assert.equal(peekEntry("ssr-error")?.stateSignal.peek().status, "errored");
});

test("payload: pending entries are skipped entirely", () => {
  setup();
  clearResourceCache();
  resource(async () => 1, { key: "ssr-never-read" }); // never called: stays pending
  const payload = dehydrate();
  assert.deepEqual(JSON.parse(payload).entries, []);

  rehydrate(payload); // no-op: the pending entry is left untouched
  assert.equal(peekEntry("ssr-never-read")?.stateSignal.peek().status, "pending");
});

test("payload: malformed payloads throw a clear error and restore nothing", () => {
  setup();
  clearResourceCache();

  assert.throws(() => rehydrate("not json"), /ordito: malformed SSR payload/);
  assert.throws(
    () => rehydrate(JSON.stringify({ entries: [] })),
    /malformed SSR payload/,
  );
  assert.throws(
    () =>
      rehydrate(
        JSON.stringify({
          format: "ordito-ssr",
          version: 1,
          entries: [{ key: "k", status: "bogus", updatedAt: 1 }],
        }),
      ),
    /invalid status "bogus"/,
  );
  assert.throws(
    () =>
      rehydrate(
        JSON.stringify({
          format: "ordito-ssr",
          version: 1,
          entries: [{ key: "", status: "fresh", updatedAt: 1 }],
        }),
      ),
    /no non-empty string key/,
  );
  // a bad payload never half-restores
  assert.equal(peekEntry("k"), undefined);
});

// --- the point of the workstream: state resumability, end to end ---

test("ssr resumability: rehydrated cache serves fresh data with no fetcher call", async () => {
  setup();

  // -- server: resource settles, view renders, cache dehydrates --
  clearResourceCache();
  const posts = resource<string[]>(async () => {
    await settle(1);
    return ["first", "second"];
  }, { key: "ssr-resume", swr: 60_000 });
  const rows = list(() => posts());
  const serverView = html`<ul>${rows}</ul>`;

  await settle();
  const markup = renderToString(serverView);
  assert.ok(markup.includes("<li>first</li>"));
  assert.ok(markup.includes("<li>second</li>"));
  const payload = dehydrate();
  serverView.dispose();

  // -- client: rehydrate, build the SAME key with a fetcher that would fail --
  clearResourceCache();
  rehydrate(payload);
  let fetches = 0;
  const clientPosts = resource<string[]>(
    async () => {
      fetches += 1;
      throw new Error("client fetcher must never run");
    },
    { key: "ssr-resume", swr: 60_000 },
  );

  // first read: fresh data immediately, no pending flash, no fetch
  const state = clientPosts();
  assert.equal(state.status, "fresh");
  assert.deepEqual(state.data, ["first", "second"]);
  assert.equal(fetches, 0);

  // the client view renders the same markup with no flash of "pending"
  const clientView = html`<ul>${list(() => clientPosts())}</ul>`;
  assert.equal(renderToString(clientView), markup);
  assert.equal(fetches, 0);

  // and it stays quiet: nothing in the background either
  await settle(30);
  assert.equal(fetches, 0);
  assert.equal(clientPosts().status, "fresh");
  clientView.dispose();
});