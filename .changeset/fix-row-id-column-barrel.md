---
"@orditojs/core": patch
---

fix(core): re-export `DEFAULT_ROW_ID_COLUMN` from the package barrel (it was declared in `data/grid.ts` and used as the `GridOptions.idColumn` default, but missing from `src/index.ts`, so consumers had to hardcode `"$rowId"`). The barrel-drift guard's data-module check now covers VALUE exports as well as types — that check would have caught this class of gap (it previously only pinned top-level names, which cannot notice an export that was never there). Closes #101.