---
"@orditojs/charts": minor
---

feat(charts): add manually positioned node/edge graph rendering

Add `graphChart` for reactive SVG graphs with caller-supplied node positions, explicit or boundary-routed inferred edges, offset labels, pulse geometry, accessibility text, theme-aware default styling, and class/theme hooks. Also fix `svgPart` wrapper interpolation arity so composed SVG fragments do not emit `undefined` text. Graph layout and clustering algorithms remain deferred.
