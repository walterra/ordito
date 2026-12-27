---
'@orditojs/ui-components': minor
---

New companion package: `@orditojs/ui-components` — a first-party component kit for ordito. Composable `html`-template components (button, modal with focus trap + portal + escape/backdrop close, overlay-anchored dropdown menu, popover, ARIA tabs, badge, a `createForm` field wrapper rendering the ranked error channel, and navbar) built on core's DOM runtime and portal/overlay primitives, plus a small hand-written CSS system: semantic `oc-*` classes themed entirely through CSS custom properties (link `@orditojs/ui-components/styles.css` or inject `uiStyles`). No styling framework, no lock-in — zero runtime dependencies beyond `@orditojs/core`. Closes #48.