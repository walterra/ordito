/**
 * Streaming tests (issue #56 §3): mid-construct sources, node identity of the
 * stable prefix across growing updates, cost discipline via the pipeline spy
 * seam (setPipelineHook), the flicker-free append-only property, sanitize and
 * gfm subset in streaming mode, dispose(), and clearStreamingCache().
 *
 * DOM setup follows test/markdown.test.ts (jsdom installed globally before
 * any template result is instantiated).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  streamingMarkdown,
  createStreamRenderer,
  clearStreamingCache,
  setStreamingCacheLimit,
  streamingCacheSize,
} from "../src/index.ts";
import { setPipelineHook, renderHtml as realRender, type ResolvedOptions } from "../src/pipeline.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

function setup(): { document: Document; root: Element } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const root = dom.window.document.createElement("div");
  return { document: dom.window.document, root };
}

/** The renderer's container (the .ordito-stream div inside the fragment). */
function containerOf(renderer: { result: { fragment: DocumentFragment } }): Element {
  const container = renderer.result.fragment.querySelector("div.ordito-stream");
  assert.ok(container !== null, "expected an .ordito-stream container");
  return container;
}

/** True for element nodes (the global `Element` is not installed by jsdom setup). */
const isElement = (node: Node): node is Element => node.nodeType === 1 /* ELEMENT */;

/** Text content of the stable prefix: container children minus the tail slot. */
function prefixText(container: Element): string {
  let text = "";
  for (const child of Array.from(container.childNodes)) {
    if (isElement(child) && child.hasAttribute("data-stream-tail")) continue;
    text += child.textContent ?? "";
  }
  return text;
}

/** A growing multi-block document: heading, paragraph, subheading, paragraph. */
const DOCUMENT = [
  "# Title",
  "",
  "First paragraph with **bold** words.",
  "",
  "## Section",
  "",
  "Second paragraph, still streaming.",
].join("\n");

/** True if `source` is a whole stable block of DOCUMENT (rendered via markdown()). */
function isStableBlock(source: string): boolean {
  return ["# Title", "First paragraph with **bold** words.", "## Section"].includes(source);
}

/** Feed `source` to `renderer` in `steps` growing prefixes. */
function feed(renderer: { update(source: string): void }, source: string, steps: number): string[] {
  const seen: string[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const slice = source.slice(0, Math.ceil((source.length * i) / steps));
    renderer.update(slice);
    seen.push(slice);
  }
  return seen;
}

// --- one-shot streamingMarkdown ---

test("streamingMarkdown: mid-construct sources render sanely (no throws)", () => {
  const env = setup();
  const cases = {
    "unclosed fence": "```js\nconst x = 1",
    "half-written table": ["| a | b |", "| --- | --- |", "| 1 |"].join("\n"),
    "partial strikethrough": "before ~~half",
    "partial emphasis": "look at *star",
    "partial link": "see [text](https://exa",
  } as const;
  for (const [name, source] of Object.entries(cases)) {
    const result = streamingMarkdown(source, undefined);
    env.root.appendChild(result.fragment);
    assert.ok((env.root.textContent ?? "").length > 0, `${name}: expected rendered content`);
    assert.ok(env.root.innerHTML.length > 0, `${name}: expected markup`);
    env.root.replaceChildren();
  }
});

test("streamingMarkdown: unclosed fence renders as a code block", () => {
  const env = setup();
  const result = streamingMarkdown("```js\nconst x = 1", undefined);
  env.root.appendChild(result.fragment);
  assert.match(env.root.innerHTML, /<pre><code/);
});

// --- node identity + flicker-free prefix ---

test("streaming: prefix DOM keeps === identity as the source grows 20 times", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);

  let heading: Element | null = null;
  let paragraph: Element | null = null;
  let previousPrefix = "";
  const feeds = feed(renderer, DOCUMENT, 20);
  assert.equal(feeds.length, 20);

  for (let i = 0; i < feeds.length; i += 1) {
    const current = container.querySelector("h1");
    if (heading === null && current !== null) heading = current;
    if (heading !== null) {
      assert.equal(container.querySelector("h1"), heading, `h1 identity lost at update ${i}`);
      assert.equal(heading.textContent, "Title");
    }
    const firstPara = container.querySelector("p");
    if (paragraph === null && firstPara !== null && container.contains(firstPara)) paragraph = firstPara;

    // Flicker-free: the stable prefix's textContent is append-only.
    const prefix = prefixText(container);
    assert.ok(prefix.startsWith(previousPrefix), `prefix lost content at update ${i}: ${JSON.stringify(previousPrefix)} -> ${JSON.stringify(prefix)}`);
    previousPrefix = prefix;
  }

  assert.ok(heading !== null, "h1 must have appeared while streaming");
  // After the full document: the captured nodes are still the live ones.
  assert.equal(container.querySelector("h1"), heading);
  const paragraphs = container.querySelectorAll("p");
  assert.ok(paragraphs.length >= 1);
  // The first paragraph node captured early keeps identity if still stable.
  if (paragraph !== null) assert.ok(paragraphs[0] === paragraph || paragraphs[1] === paragraph);
  assert.ok((container.textContent ?? "").includes("First paragraph"));
  assert.ok((container.textContent ?? "").includes("Second paragraph"));
});

test("streaming: stable prefix textContent never loses content between updates", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);
  const snapshots: string[] = [];
  for (let i = 1; i <= 40; i += 1) {
    renderer.update(DOCUMENT.slice(0, Math.ceil((DOCUMENT.length * i) / 40)));
    snapshots.push(prefixText(container));
  }
  for (let i = 1; i < snapshots.length; i += 1) {
    assert.ok(snapshots[i]!.startsWith(snapshots[i - 1]!), `snapshot ${i} regressed`);
  }
  // Sanity: the prefix accumulated real content, never emptied mid-stream.
  assert.ok((snapshots[snapshots.length - 1] ?? "").length > 20);
  assert.ok(snapshots.every((s) => s.length >= (snapshots[0]?.length ?? 0)));
});

// --- cost discipline: the spy seam ---

test("streaming: the full LRU markdown() path never re-runs for the stable prefix", () => {
  setup();
  clearStreamingCache();
  let runs = 0;
  const sources: string[] = [];
  setPipelineHook((source: string, options: ResolvedOptions) => {
    runs += 1;
    sources.push(source);
    return realRender(source, options);
  });
  try {
    const renderer = createStreamRenderer(undefined);
    feed(renderer, DOCUMENT, 20);

    // The WHOLE document must never go through the pipeline.
    assert.ok(!sources.includes(DOCUMENT), "the full source must not be parsed");
    // Each stable block goes through markdown() at most once as itself (a
    // tail slice may coincidentally equal a block text before stabilization).
    const blockCalls = (s: string) => sources.filter((src) => src === s).length;
    assert.ok(blockCalls("# Title") <= 2, `heading compiled at most once as a block, got ${blockCalls("# Title")}`);
    assert.ok(blockCalls("## Section") <= 2, "subheading compiled at most once as a block");
    // The tail is the only repeated work: many runs are growing tail slices.
    const tailRuns = sources.filter((src) => src !== DOCUMENT && !isStableBlock(src));
    assert.ok(runs > 1, `expected repeated tail work, got runs=${runs}`);
    assert.ok(tailRuns.length > 1, `expected repeated tail parses, got ${tailRuns.length}`);

    // Re-sending the identical source reuses everything: zero pipeline runs.
    const before = runs;
    renderer.update(DOCUMENT);
    assert.equal(runs, before, "an unchanged source must not re-run the pipeline");

    // One more token appended: only the tail re-parses — no stable block
    // text (heading, first paragraph, subheading) is ever compiled again.
    const grown = `${DOCUMENT}\nExtra line`;
    renderer.update(grown);
    const newSources = sources.slice(before);
    assert.ok(newSources.length >= 1, "the grown tail re-parses");
    for (const src of newSources) {
      assert.notEqual(src, DOCUMENT);
      assert.notEqual(src, grown);
      assert.notEqual(src, "# Title");
      assert.notEqual(src, "## Section");
      assert.notEqual(src, "First paragraph with **bold** words.");
    }
  } finally {
    setPipelineHook(null);
    clearStreamingCache();
  }
});

test("streaming: per-token budget — 200 updates of a ~3KB document stay fast (loose)", () => {
  setup();
  clearStreamingCache();
  const doc = "# Report\n\n" + "Some streamed sentence with content. ".repeat(80) + "\n\n## End\n\nFinal words are arriving.";
  const renderer = createStreamRenderer(undefined);
  const started = performance.now();
  const steps = 200;
  for (let i = 1; i <= steps; i += 1) {
    renderer.update(doc.slice(0, Math.ceil((doc.length * i) / steps)));
  }
  const elapsed = performance.now() - started;
  // Loose on purpose (jsdom, shared CI): the invocation-count assertions
  // above are the real cost guard; this only catches pathological blow-ups
  // such as re-parsing the whole document per token.
  assert.ok(elapsed < 10_000, `200 updates took ${elapsed.toFixed(0)}ms — suspicious`);
  clearStreamingCache();
});

// --- mid-construct streaming ---

test("streaming: unclosed fence streams sanely and closes into a code block", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);
  for (const source of ["```", "```\nline one", "```\nline one\nline two", "```\nline one\nline two\n```"]) {
    renderer.update(source);
  }  assert.match(container.innerHTML, /<pre><code/);
  assert.ok((container.textContent ?? "").includes("line two"));
});

test("streaming: half-written table and partial strikethrough do not garble the stable prefix", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);
  renderer.update("# Done\n\nsettled text.\n\n");
  const heading = container.querySelector("h1");
  const settled = container.querySelector("p");
  assert.ok(heading !== null && settled !== null);

  // The tail churns through mid-construct states.
  renderer.update("# Done\n\nsettled text.\n\n| a | b |\n| --- | --- |\n| 1 |");
  renderer.update("# Done\n\nsettled text.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n~~half");
  // Stable prefix untouched (node identity), tail rendered as text-ish markdown.
  assert.equal(container.querySelector("h1"), heading);
  assert.equal(container.querySelector("p"), settled);
  assert.ok((container.textContent ?? "").includes("settled text."));
});

// --- sanitize + gfm subset ---

test("streaming: sanitize applies to both the prefix and the tail", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);
  // Unsafe HTML in the tail (streamed mid-construct) and in a settled block.
  renderer.update("<script>alert(1)</script>\n\n<img src=x onerror=alert(2)> hi\n\n## Safe\n\nplain <b>bold</b>");
  renderer.update("<p>text</p>\n\n<img src=x onerror=alert(2)> hi\n\n## Safe\n\nplain <b>bold</b>");
  assert.equal(container.querySelector("script"), null);
  const html = container.innerHTML;
  assert.ok(!html.includes("onerror"), `onerror leaked: ${html}`);
  assert.ok((container.textContent ?? "").includes("Safe"));
});

test("streaming: gfm subset is honored (table on, strikethrough off)", () => {
  const env = setup();
  const renderer = createStreamRenderer({ gfm: ["table"] });
  const container = containerOf(renderer);
  renderer.update(["| a | b |", "| --- | --- |", "| 1 | 2 |", "", "~~gone~~"].join("\n"));
  renderer.update(["| a | b |", "| --- | --- |", "| 1 | 2 |", "", "~~gone~~ tail"].join("\n"));
  assert.match(container.innerHTML, /<table>/);
  assert.doesNotMatch(container.innerHTML, /<del>/);
  // Disabled strikethrough: content survives as plain text (same unwrapping
  // as markdown()'s gfm subset — the ~~ markers themselves are not part of
  // the mdast text).
  assert.ok((container.textContent ?? "").includes("gone"));
});

// --- dispose + cache lifecycle ---

test("streaming: dispose() tears down and update() after dispose throws", () => {
  const env = setup();
  const renderer = createStreamRenderer(undefined);
  const container = containerOf(renderer);
  renderer.update("# Gone\n\ntext");
  assert.ok((container.textContent ?? "").includes("Gone"));
  renderer.dispose();
  renderer.dispose(); // idempotent
  assert.equal(container.childElementCount, 1, "only the (emptied) tail slot remains");
  assert.equal(container.textContent, "");
  assert.throws(() => renderer.update("# x"), /disposed/);
});

test("streaming: clearStreamingCache drops tail factories; identical updates hit the cache", () => {
  const env = setup();
  clearStreamingCache();
  const renderer = createStreamRenderer(undefined);
  renderer.update("# A\n\ntail text");
  assert.ok(streamingCacheSize() >= 1, "a tail factory was cached");
  let runs = 0;
  setPipelineHook((source: string, options: ResolvedOptions) => {
    runs += 1;
    return realRender(source, options);
  });
  try {
    renderer.update("# A\n\ntail text"); // identical source: everything reused
    assert.equal(runs, 0, "identical source reuses blocks and the cached tail");
    clearStreamingCache();
    assert.equal(streamingCacheSize(), 0);
    // The tail factory is gone: the next identical tail re-runs the pipeline.
    renderer.update("# A\n\ntail text\n"); // grown tail -> new tail text anyway
    assert.ok(runs >= 1);
  } finally {
    setPipelineHook(null);
    clearStreamingCache();
    setStreamingCacheLimit(undefined);
  }
});

test("streaming: the tail cache is a bounded LRU (default 32)", () => {
  const env = setup();
  clearStreamingCache();
  const renderer = createStreamRenderer(undefined);
  // 40 distinct tails through the same renderer.
  for (let i = 0; i < 40; i += 1) renderer.update(`open tail ${i}`);
  assert.ok(streamingCacheSize() <= 32, `cache exceeded the default bound: ${streamingCacheSize()}`);
  setStreamingCacheLimit(2);
  assert.ok(streamingCacheSize() <= 2, "lowering the bound evicts");
  setStreamingCacheLimit(undefined);
  clearStreamingCache();
});