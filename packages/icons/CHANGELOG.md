# @orditojs/icons

## 0.1.3

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`6211c6be253ab5f3a9e2f5f75baba1a020be3617`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617)]:
  - @orditojs/core@0.8.0

## 0.1.0

### Minor Changes

- [#54](https://github.com/walterra/ordito/pull/54) [`0be7f77`](https://github.com/walterra/ordito/commit/0be7f771e32a9c2c2ee20870fdf9d4efbe012a26) - New companion package `@orditojs/icons`: tree-shakable icon components for ordito. Each icon is a plain function returning a live `TemplateResult` (parsed once per call site by the skeleton cache — no re-parse across renders, including `keyed()` list items), with `size`/`color`/`stroke`/`title`/`class` options that accept plain values or signals so theme-driven styling wakes exactly one binding. Per-icon modules are the tree-shaking unit (`@orditojs/icons/heroicons/check`); two vendored starter sets ship: `@orditojs/icons/heroicons` (25 Heroicons v2 outline glyphs, upstream license included) and `@orditojs/icons/ui` (8 first-party glyphs incl. a CSS-animatable spinner). `tools/generate-icon-set.mjs` generates further sets from any SVG directory, deterministically.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
