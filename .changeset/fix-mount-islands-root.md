---
"@orditojs/core": patch
---

fix(interop): mountIslands now matches a marker on the scan root itself

`querySelectorAll` never includes the element it is called on, so when the
scan root carried the `data-ordito-island` marker — the natural host
pattern of a framework mounting an island into its own container ref —
the island was silently skipped. The scan now matches the root before
descending; `mountIslands(el)` behaves like `mountIslands()` for a
marker-carrying `el`. Fixes #135.