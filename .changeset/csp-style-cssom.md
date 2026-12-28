---
'@orditojs/core': patch
---

fix(dom): `style` bindings now go through CSSOM (`element.style.cssText`) instead of `setAttribute`, and literal `style="…"` skeleton attributes are hoisted into `cssText` at skeleton-build time — both `applyAttr` copies (`html` runtime + `compile` factories). Strict-CSP hosts (`style-src` without `'unsafe-inline'`) silently drop `style` attribute writes and parsed `style` attributes, so views rendered unstyled with no error; CSSOM writes are unaffected. Verified against a real headless browser with an enforced CSP header (`test/browser-csp-verify.mjs`). Note: `getAttribute("style")` no longer reflects writes made through the CSSOM path.