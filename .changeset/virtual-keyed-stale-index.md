---
"@orditojs/core": patch
---

fix(dom): `virtualKeyed` re-renders items whose source index moved. Entries keyed by a stable identity kept their DOM nodes when the underlying source *mutated* (e.g. a filtered set renumbering positions), leaving index-derived content (absolute `top` styles) stale — overlapping rows in virtualized lists. Items whose source index is unchanged (the pure-scroll case) keep exact node identity and focus; only stale entries are torn down and re-rendered. Found via real-browser smoke testing of the crossfilter demo.