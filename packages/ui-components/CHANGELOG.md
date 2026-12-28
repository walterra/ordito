# @orditojs/ui-components

## 0.2.2

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.2.1

### Patch Changes

- [#81](https://github.com/walterra/ordito/pull/81) [`823f106`](https://github.com/walterra/ordito/commit/823f1066bb707c1ec26b41f0189d2716a6ea4845) - fix: export the chat-kit handle types (ChatKitHandle, ComposerHandle, ToolStatus) from the barrel (#77)

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

## 0.2.0

### Minor Changes

- [#59](https://github.com/walterra/ordito/pull/59) [`7a54ff1`](https://github.com/walterra/ordito/commit/7a54ff1d204b5b974078afa3fb6af07fdf07bde4) - Chat kit: `messageList()` (keyed rendering, stick-to-bottom scroll that yields when the user scrolls up, jump-to-latest), `composer()` (auto-growing textarea, Enter sends / Shift+Enter newline, pending-aware), `toolCard()` (collapsible status card with caller-rendered args/result), and `streamingIndicator()` (status + cancel wired to a core `stream()`). Chat styles ship in `styles.css`.

### Patch Changes

- Updated dependencies [[`6211c6be253ab5f3a9e2f5f75baba1a020be3617`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617)]:
  - @orditojs/core@0.8.0

## 0.1.0

### Minor Changes

- [#55](https://github.com/walterra/ordito/pull/55) [`e5b05d2`](https://github.com/walterra/ordito/commit/e5b05d2f5ef757c3ccbbb0f4b179714fe94dc984) - New companion package: `@orditojs/ui-components` — a first-party component kit for ordito. Composable `html`-template components (button, modal with focus trap + portal + escape/backdrop close, overlay-anchored dropdown menu, popover, ARIA tabs, badge, a `createForm` field wrapper rendering the ranked error channel, and navbar) built on core's DOM runtime and portal/overlay primitives, plus a small hand-written CSS system: semantic `oc-*` classes themed entirely through CSS custom properties (link `@orditojs/ui-components/styles.css` or inject `uiStyles`). No styling framework, no lock-in — zero runtime dependencies beyond `@orditojs/core`. Closes #48.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
