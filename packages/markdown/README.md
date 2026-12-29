# @orditojs/markdown

First-party markdown renderer for [ordito](https://github.com/walterra/ordito): `markdown()` renders a markdown source string to a `TemplateResult` — CommonMark plus the GFM extensions react-markdown wraps internally (tables, strikethrough, task lists, autolinks) — through the unified stack (`remark-parse` + `remark-gfm` → `remark-rehype` → `rehype-sanitize` → `rehype-stringify`), compiled with core's `compile()` factory.

> **Dependencies.** This package is a maintainer-approved exception to
> ordito's zero-runtime-deps rule for `@orditojs/core` (see `AGENTS.md`,
> rule 1). The reason: a spec-compliant CommonMark + GFM parser is not worth
> hand-rolling — the unified stack (`remark` / `rehype`) *is* that parser,
> maintained upstream by the ecosystem that also powers react-markdown.
> What this package adds is first-party: rendering to core `TemplateResult`s
> through `compile()`, sanitization on by default, and the per-source cache.
> `@orditojs/core` itself remains dependency-free, always.

```ts
import { markdown } from "@orditojs/markdown";
import { html, computed, signal } from "@orditojs/core";

const source = signal("# Hello");

// Ordinary reactivity: the markdown re-renders when the source changes.
const rendered = computed(() => markdown(source()));

document.body.append(html`<article>${rendered}</article>`);
```

## API

### `markdown(source, options?)`

Returns a `TemplateResult`. Runs the pipeline, compiles the HTML once per unique source, and instantiates fresh DOM nodes per call (the same assumption core's compiler makes: `document` must exist — browser, or jsdom in tests).

**Options**

| Option     | Default | Meaning                                                                 |
| ---------- | ------- | ----------------------------------------------------------------------- |
| `sanitize` | `true`  | Run rehype-sanitize's default schema over the HTML before compiling.     |
| `gfm`      | all     | Restrict to a subset: `"table"`, `"strikethrough"`, `"tasklist"`, `"autolink"`. |

### `clearMarkdownCache()`

Drops the compile cache (for tests).

## Streaming

Chat/assistant answers arrive token by token, and the source is frequently mid-construct (unclosed fences, half-written tables). Re-parsing and re-creating the whole document per chunk is the classic streaming-markdown perf trap — `@orditojs/markdown` avoids it:

```ts
import { createStreamRenderer, streamingMarkdown } from "@orditojs/markdown";

const renderer = createStreamRenderer(); // options: { sanitize?, gfm? } — same as markdown()
document.body.append(renderer.result.fragment); // insert the result ONCE

onToken(() => renderer.update(sourceSoFar)); // mutates in place, no layout churn
onDone(() => renderer.dispose());
```

**How it works.** The source is split at the last STABLE BLOCK BOUNDARY — a block the parser will not re-parse differently when more text arrives (a closed fence, a completed heading, a paragraph closed by a blank line). Stable blocks render once through the normal cached `markdown()` path and their DOM nodes are then reused in place: prefix nodes keep `===` identity as the tail grows, so already-rendered content never flickers or re-lays-out. The unstable tail renders through a cheap path: it is parsed standalone (a small string) through the same pipeline (sanitize + GFM subset included) and cached in a bounded LRU (default 32 entries, `clearStreamingCache()` / `setStreamingCacheLimit()`). A tail that never stabilizes renders as markdown for as far as it parses — an unclosed fence streams as a code block, a half-written table stays sane.

**Per-token cost (measured, jsdom).** Per `update()`: one remark-parse over the region after the last stable block, plus one pipeline run for a changed tail. On a ~2.9KB chat-style document streamed in ~10-char chunks: ~2ms per update while the current paragraph grows toward ~1KB, roughly linear in the tail size; the naive full-document re-parse costs ~3.1ms per chunk and grows with the whole document. `streamingMarkdown(source)` is the one-shot entry point for rendering a completed (or any static) source — mid-construct sources render sanely through the cached `markdown()` path.

## Safety

**Sanitized by default.** With the default `sanitize: true`:

- Raw HTML in the markdown source is **removed** (dropped at the remark→hast step; it never reaches the output).
- `rehype-sanitize`'s default schema strips `<script>`, `<style>`, `on*` attributes, and unsafe URLs (`javascript:` and friends) from anything that does get through.

`sanitize: false` lets raw HTML from the source through **verbatim** — that is unsafe unless the source is trusted (for example, your own build-time content). Do not use it for user content.

The `gfm` subset note: remark-gfm ships no per-extension toggles, so a subset is enforced by rewriting the parsed document — disabled extensions render their content as plain text (tables become pipe-separated text lines, strikethrough and autolinks unwrap, task checkboxes are dropped).

## Caching

Compiles are cached per `source|options` in a bounded LRU (default 64 entries; the cached value is the compiled factory — markup parsed once, never DOM). Re-renders of unchanged sources reuse the factory without running the markdown pipeline; every invocation still produces fresh nodes. Reactive usage is the ordinary `computed(() => markdown(source()))`.

Runtime dependencies: `@orditojs/core` and the unified stack (`unified`, `remark-parse`, `remark-gfm`, `remark-rehype`, `rehype-stringify`, `rehype-sanitize`) — the same stack react-markdown wraps internally. `@orditojs/core` itself stays zero-dependency.

Part of the ordito monorepo; released in lockstep via changesets.

## Single core instance — `@orditojs/core` is a peer dependency

`@orditojs/markdown` declares `@orditojs/core` as a **peer dependency** (`^0.11.0`): your app pins one core version and this package uses that exact instance. The kernel identity is load-bearing — signals and effects only interact within ONE module instance — so a second core copy fails silently: effects registered here never retrigger your app's signals.

If your package manager resolves a second copy anyway (e.g. after your app bumps core past the range), dedupe with an override and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

A runtime guard in core `console.warn`s once when a duplicate instance is detected. Range rationale: the monorepo README's "Single core instance" section (CI tests companions against the workspace core, currently 0.10.x).
