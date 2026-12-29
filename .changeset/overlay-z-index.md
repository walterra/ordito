---
"@orditojs/core": patch
"@orditojs/ui-components": patch
---

fix(overlay): give overlay wrappers a z-index layer so portalled surfaces out-paint page stacking contexts (#149). Core's `overlay()` now sets a default `z-index: 1000` on its fixed wrapper — the actual stacking context, where a layer on the content cannot help — overridable with the new `zIndex` option (number or CSS value). In the kit, `popover()` layers its wrapper with a new `--oc-z-popover: 1005` variable (between `--oc-z-overlay` and `--oc-z-dropdown`, re-themeable) and `dropdown()` forwards `--oc-z-dropdown` to its wrapper, so both compose above sticky headers, sidebars, and transformed cards.