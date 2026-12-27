# @orditojs/ui-components

## 0.1.0

### Minor Changes

- [#55](https://github.com/walterra/ordito/pull/55) [`e5b05d2`](https://github.com/walterra/ordito/commit/e5b05d2f5ef757c3ccbbb0f4b179714fe94dc984) - New companion package: `@orditojs/ui-components` — a first-party component kit for ordito. Composable `html`-template components (button, modal with focus trap + portal + escape/backdrop close, overlay-anchored dropdown menu, popover, ARIA tabs, badge, a `createForm` field wrapper rendering the ranked error channel, and navbar) built on core's DOM runtime and portal/overlay primitives, plus a small hand-written CSS system: semantic `oc-*` classes themed entirely through CSS custom properties (link `@orditojs/ui-components/styles.css` or inject `uiStyles`). No styling framework, no lock-in — zero runtime dependencies beyond `@orditojs/core`. Closes #48.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
