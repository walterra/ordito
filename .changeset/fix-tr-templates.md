---
'@orditojs/core': patch
---

fix(dom): `html` templates rooted at `<tr>`/`<td>`/`<tbody>` no longer parse to empty — template-only roots are parsed in their required table context. Found while building a table-shaped benchmark app: the rows silently vanished from the DOM.
