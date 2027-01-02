---
"@orditojs/graph": minor
---

Improve graph SVG routing and readability without changing application-owned layout.

Add deterministic lanes for parallel, opposite-direction, and self-loop edges, application waypoint routes, directed arrowheads, conservative routed-edge windowing, haloed edge labels with spatial-hash collision placement, and label position/offset/visibility controls. Reserve exact label positions before automatic collision placement so input order cannot make an override overlap an automatic label. Add `responsive: false` fixed-size SVG rendering with host scrolling guidance. Expand the deterministic SDLC fixture with wider fixed positions and explicit/waypoint paths while preserving stable ids, statuses, and fixture-only reset behavior.

No third-party runtime dependencies, automatic layout, workflow semantics, approvals, authorization, credentials, persistence, Pi Roam integration, commit, push, or pull request are included.
