---
"@orditojs/core": patch
"@orditojs/ui-components": patch
---

fix(overlay): give overlay wrappers a z-index layer so popovers out-paint page stacking contexts (#149). Core's `overlay()` accepts a new `zIndex` option (number or CSS value) applied to the fixed wrapper — the actual stacking context, where a layer on the content cannot help. `popover()` defaults the wrapper to a new `--oc-z-popover: 1005` kit layer (between `--oc-z-overlay` and `--oc-z-dropdown`), overridable via the new `zIndex` option, so popovers no longer lose to sticky headers, sidebars, or transformed cards.