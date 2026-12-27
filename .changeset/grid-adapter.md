---
"@orditojs/core": minor
---

feat(data): headless UI-grid adapter — `createGrid(table, columnDefs, options?)` composes `table()`, `query()` and plain signals into a DOM-free grid: sort state (`sortState` + `toggleSort` asc→desc→none) bound to `.orderBy`, per-column filter signals feeding `.where`, single/multi row selection keyed by stable source-row ids (`toggleRow`, `selectAll` within the filtered set, `clearSelection`; ids survive sorting and filtering), pagination (`page`/`pageSize` → `pageCount`, windows clamped to the last page), and per-column visibility — all returned as ordinary signals and computeds (`rows`, `filteredCount`, `selected`, …) with no opaque internals, plus a `windowed` `count()`/`slice()` seam that `virtualKeyed()` consumes directly.