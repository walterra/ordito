# @orditojs/markdown

## 0.2.3

### Patch Changes

- [#112](https://github.com/walterra/ordito/pull/112) [`b191daa`](https://github.com/walterra/ordito/commit/b191daa06f6df611c7b04b94668901c7df2987ab) - build: `@orditojs/core` is a `peerDependencies` entry pinned to the strict `^0.11.0` range (`workspace:^` kept in devDependencies for standalone build/test) (#103, #112). Shipped resolution metadata changes: strict installers (pnpm) now share ONE core instance with the host app instead of installing a version-pinned second copy whose effects never retrigger the host's signals. The range deliberately covers only the upcoming core minor (pre-1.0.0: no cross-minor overclaim) — when a future core minor falls out of range the CI peer-range guard (packages/core/test/peer-range-guard.test.ts) fails, forcing a deliberate re-pin instead of letting changesets escalate this package to a major bump.

## 0.2.2

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

## 0.2.0

### Minor Changes

- [#58](https://github.com/walterra/ordito/pull/58) [`00429ae`](https://github.com/walterra/ordito/commit/00429aef33c4ef89fff8b02a73e44be85a2fcd79) - Streaming-safe rendering (issue #56 §3): `createStreamRenderer()` splits the source at the last stable block boundary — stable blocks render once through the cached `markdown()` path and keep DOM node identity as the tail grows (no per-token re-parse, no flicker) — while the unstable tail re-renders through a small standalone parse cached in a bounded LRU (default 32). `streamingMarkdown()` renders a one-shot snapshot (mid-construct sources included) through the cached path; `clearStreamingCache()` / `setStreamingCacheLimit()` manage the streaming cache.

### Patch Changes

- Updated dependencies [[`6211c6be253ab5f3a9e2f5f75baba1a020be3617`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617)]:
  - @orditojs/core@0.8.0

## 0.1.0

### Minor Changes

- [#53](https://github.com/walterra/ordito/pull/53) [`b85860a`](https://github.com/walterra/ordito/commit/b85860a7a601179d050573f9273a9c4a95589c49) - feat(markdown): @orditojs/markdown — markdown() renders CommonMark+GFM (tables, strikethrough, task lists, autolinks) to TemplateResults via the unified stack react-markdown uses internally; sanitized by default; per-source compile cache.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
