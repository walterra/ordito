---
"@orditojs/core": minor
---

feat(dom): `ref` binding directive for templates — `html\`<div ref=${(el) => ...}>\`` calls the callback with the element when the template is instantiated and with `null` when the owning template is disposed (or runs the cleanup function the callback returned, if any). Works on any element in the template (not just the root), fires once per appearance inside `keyed()` lists and cleans up exactly once on eviction, cascades with nested templates, and is supported by `compile()` factories too. The attribute itself is stripped from the DOM. Closes #98.