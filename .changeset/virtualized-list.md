---
"@orditojs/core": minor
---

feat(dom): virtualized/windowed keyed list rendering — `virtualKeyed(source, { key, estimateSize, overscan, viewport }, render)` renders only the visible range plus overscan of a huge source with keyed() identity discipline (surviving items keep their DOM nodes and focus; evicted items' templates are disposed), driven by an injectable signal-based `Viewport`; `windowedQuery(plan)` windows a lazy `query()` plan so only visible rows are materialized.