/**
 * @orditojs/markdown tests: GFM fixtures (exact markup snippets), XSS
 * probes under default sanitization, the compile cache (pipeline invoked
 * once per source via the test seam), reactive re-render tracing, the
 * sanitize:false escape hatch, and renderToString integration.
 *
 * DOM-dependent tests use jsdom, per the packages/core/test/dom.test.ts
 * pattern: `document` is installed globally before any template result is
 * instantiated (core's compiler assumes it from the environment).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed, effect, startTracing } from "@orditojs/core";
import { renderToString } from "@orditojs/core";
import { html, mount } from "@orditojs/core";
import { markdown, clearMarkdownCache, type MarkdownOptions } from "../src/index.ts";
import { setPipelineHook, renderHtml as realRender, type ResolvedOptions } from "../src/pipeline.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

function setup(): { document: Document; host: Element } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement("div");
  return { document: dom.window.document, host };
}

/** Render to HTML markup (fragment -> container -> innerHTML). */
function toMarkup(result: { fragment: DocumentFragment }, host: Element): string {
  host.appendChild(result.fragment);
  return host.innerHTML;
}

/**
 * Collapse the serializer's pretty-print newlines so tests can assert exact
 * markup snippets without pinning whitespace between block elements.
 */
const compact = (markup: string): string => markup.replace(/\n/g, "");

// --- GFM fixtures ---

test("table: GFM table renders table markup", () => {
  const env = setup();
  const source = ["| a | b |", "| --- | --- |", "| 1 | 2 |"].join("\n");
  const markup = compact(toMarkup(markdown(source), env.host));
  assert.match(markup, /<table>/);
  assert.match(markup, /<thead>/);
  assert.match(markup, /<th>a<\/th>/);
  assert.match(markup, /<th>b<\/th>/);
  assert.match(markup, /<td>1<\/td><td>2<\/td>/);
});

test("strikethrough: ~~gone~~ renders <del>", () => {
  const env = setup();
  const markup = toMarkup(markdown("~~gone~~"), env.host);
  assert.match(markup, /<del>gone<\/del>/);
});

test("task list: checkboxes render as disabled checkbox inputs", () => {
  const env = setup();
  const source = ["- [x] done", "- [ ] todo"].join("\n");
  const markup = toMarkup(markdown(source), env.host);
  const checked = markup.match(/<input[^>]*>/g) ?? [];
  assert.equal(checked.length, 2, `expected two checkboxes, got ${markup}`);
  assert.match(checked[0]!, /type="checkbox"/);
  assert.match(checked[0]!, /checked/);
  assert.match(checked[0]!, /disabled/);
  assert.doesNotMatch(checked[1]!, /checked/);
  assert.match(markup, /done/);
  assert.match(markup, /todo/);
});

test("autolink: bare URLs become links", () => {
  const env = setup();
  const markup = toMarkup(markdown("see https://example.org/x now"), env.host);
  assert.match(markup, /<a href="https:\/\/example\.org\/x">https:\/\/example\.org\/x<\/a>/);
});

test("fenced code: language class and escaped content", () => {
  const env = setup();
  const markup = toMarkup(markdown("```ts\nconst a = 1 < 2;\n```"), env.host);
  assert.match(markup, /<pre><code class="language-ts">/);
  assert.match(markup, /const a = 1 &lt; 2;/);
});

test("nested lists: two levels of nesting", () => {
  const env = setup();
  const source = ["- a", "  - b", "    - c", "- d"].join("\n");
  const markup = compact(toMarkup(markdown(source), env.host));
  const depth = markup.match(/<ul>/g)?.length ?? 0;
  assert.equal(depth, 3, `expected three nested lists, got ${markup}`);
  assert.match(markup, /<li>a<ul><li>b<ul><li>c<\/li><\/ul><\/li><\/ul><\/li>/);
});

test("entities and inline markup: bold, code, ampersands decode correctly", () => {
  const env = setup();
  const markup = toMarkup(markdown("**bold** & `a<b` & more"), env.host);
  assert.match(markup, /<strong>bold<\/strong>/);
  assert.equal(env.host.textContent, "bold & a<b & more");
});

// --- XSS probes (default sanitize: true) ---

test("xss: <script> is stripped", () => {
  const env = setup();
  const markup = toMarkup(markdown('<script>alert("xss")</script>\n\nok'), env.host);
  assert.doesNotMatch(markup, /<script/i);
  assert.doesNotMatch(markup, /alert/);
  assert.match(markup, /ok/);
});

test("xss: onerror= attribute is stripped", () => {
  const env = setup();
  const markup = toMarkup(markdown('<img src=x onerror="alert(1)">'), env.host);
  assert.doesNotMatch(markup, /onerror/i);
});

test("xss: javascript: href is stripped", () => {
  const env = setup();
  const markup = toMarkup(markdown("[click](javascript:alert(1))"), env.host);
  assert.doesNotMatch(markup, /javascript:/i);
  // The link text survives; the href is dropped (sanitize schema removes
  // unsafe URLs entirely, taking the anchor with it).
  assert.doesNotMatch(markup, /<a /i);
  assert.match(markup, /click/);
});

test("xss: raw <iframe> is stripped", () => {
  const env = setup();
  const markup = toMarkup(markdown('<iframe src="https://evil.test"></iframe>\n\nafter'), env.host);
  assert.doesNotMatch(markup, /<iframe/i);
  assert.doesNotMatch(markup, /evil\.test/);
  assert.match(markup, /after/);
});

// --- cache ---

test("cache: same source twice runs the pipeline once; different options run it again", () => {
  const env = setup();
  clearMarkdownCache();
  let runs = 0;
  setPipelineHook((source: string, options: ResolvedOptions) => {
    runs += 1;
    // Delegate to the real renderer (imported lazily to keep the seam small).
    return realRender(source, options);
  });
  try {
    const a = markdown("# hi", undefined);
    const b = markdown("# hi");
    assert.notEqual(a.fragment, b.fragment, "each invocation instantiates fresh nodes");
    assert.equal(runs, 1, "the pipeline must run once for the same source|options");

    markdown("# hi", { sanitize: false });
    assert.equal(runs, 2, "different options are a different cache key");

    markdown("# other");
    assert.equal(runs, 3);
  } finally {
    setPipelineHook(null);
    clearMarkdownCache();
  }
});

test("cache: LRU evicts beyond the bound", async () => {
  const env = setup();
  clearMarkdownCache();
  const { setCacheLimit, cacheSize } = await import("../src/cache.ts");
  setCacheLimit(2);
  try {
    markdown("# 1");
    markdown("# 2");
    markdown("# 3"); // evicts "# 1"
    assert.equal(cacheSize(), 2);
    // Touching "# 2" makes "# 3" the oldest; adding "# 4" evicts "# 3".
    markdown("# 2");
    markdown("# 4");
    assert.equal(cacheSize(), 2);
  } finally {
    setCacheLimit(undefined);
    clearMarkdownCache();
  }
});

// --- reactive re-render (devtools trace) ---

test("computed(() => markdown(source())) re-renders only on source change", async () => {
  const env = setup();
  clearMarkdownCache();
  const source = signal("# one");
  const rendered = computed(() => markdown(source()));

  // Count pipeline invocations through the test seam: a cache hit must not
  // run the remark pipeline.
  let runs = 0;
  setPipelineHook((src: string, options: ResolvedOptions) => {
    runs += 1;
    return realRender(src, options);
  });

  const trace = startTracing();
  try {
    // Mount reactively: an effect re-inserts the fragment when the computed
    // recomputes.
    effect(() => {
      const result = rendered();
      for (const child of Array.from(env.host.childNodes)) env.host.removeChild(child);
      env.host.appendChild(result.fragment);
    });
    const afterFirst = trace.effectRuns();
    assert.equal(env.host.textContent, "one");
    assert.equal(runs, 1);

    // Setting the SAME source does not change the computed: no re-render.
    source.set("# one");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(trace.effectRuns(), afterFirst, "no effect re-ran for an unchanged source");
    assert.equal(runs, 1, "the cached factory was reused");

    // A changed source re-renders — and only re-runs the pipeline for it.
    source.set("# two");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(trace.effectRuns() > afterFirst, "the effect re-ran on source change");
    assert.equal(env.host.textContent, "two");
    assert.equal(runs, 2, "exactly one extra pipeline run for the changed source");
  } finally {
    trace.stop();
    setPipelineHook(null);
    clearMarkdownCache();
  }
});

// --- sanitize: false ---

test("sanitize: false passes raw HTML through (documented unsafe)", () => {
  const env = setup();
  const markup = toMarkup(
    markdown('<div class="raw"><b data-x="1">hi</b></div>', { sanitize: false }),
    env.host,
  );
  assert.match(markup, /<div class="raw">/);
  assert.match(markup, /<b data-x="1">hi<\/b>/);
});

// --- gfm subset ---

test("gfm subset: table-only disables strikethrough", () => {
  const env = setup();
  const options: MarkdownOptions = { gfm: ["table"] };
  const markup = toMarkup(markdown("| a |\n| --- |\n| 1 |", options), env.host);
  assert.match(markup, /<table>/);
  const strike = toMarkup(markdown("~~gone~~", options), env.host);
  assert.doesNotMatch(strike, /<del>/);
  // The delete node is unwrapped: the content survives as plain text.
  assert.match(strike, /<p>gone<\/p>/);
});

// --- SSR integration ---

test("renderToString: markdown renders through the compile path", () => {
  const env = setup();
  const result = markdown("# title\n\nsome **bold** text");
  const serialized = renderToString(result);
  assert.match(serialized, /<h1>title<\/h1>/);
  assert.match(serialized, /<strong>bold<\/strong>/);

  // The serialized HTML round-trips: parsing it back yields the same tree.
  const parsed = env.document.createElement("div");
  parsed.innerHTML = serialized;
  assert.equal(parsed.querySelector("h1")?.textContent, "title");
  assert.equal(parsed.querySelector("strong")?.textContent, "bold");
});

test("renderToString: sanitized output carries no script", () => {
  setup();
  const serialized = renderToString(markdown('<script>bad()</script>\n\nfine'));
  assert.doesNotMatch(serialized, /<script/i);
  assert.match(serialized, /fine/);
});

// The real pipeline, kept next to its seam so tests can delegate to it.

// mount() smoke test: markdown composes with the dom runtime.
test("mount: markdown result mounts into a host", () => {
  const env = setup();
  const result = markdown("- x\n- y");
  mount(result, env.host);
  assert.equal(env.host.querySelectorAll("li").length, 2);
});