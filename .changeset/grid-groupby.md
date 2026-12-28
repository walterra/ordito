---
"@orditojs/core": minor
---

feat(data): `createGrid` groupBy (#100) — `groupBy: { column, aggregate? }` turns `grid.windowed` items into a discriminated union of group headers (`{ kind: "group", key, label, rowIds }`) and rows (`{ kind: "row", row }`), so grouped tables (e.g. a todo list grouped by context with a per-group aggregate) window through `virtualKeyed` like any other list: headers count in `count()`/`slice()`, keys are stable (`String` of the group column value) across sort changes, group order follows the grid's sort/filter state, and `toggleGroup()` collapses a group to its header. Without `groupBy`, windowed items remain exactly the plain rows — grouping is purely additive.