# @orditojs/markdown

First-party markdown renderer for [ordito](https://github.com/walterra/ordito): `markdown()` renders a markdown source string to a `TemplateResult` — CommonMark plus the GFM extensions react-markdown wraps internally (tables, strikethrough, task lists, autolinks) — through the unified stack (`remark-parse` + `remark-gfm` → `remark-rehype` → `rehype-sanitize` → `rehype-stringify`), compiled with core's `compile()` factory.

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