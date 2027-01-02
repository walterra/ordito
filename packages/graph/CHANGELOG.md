# @orditojs/graph

## 0.1.1

### Patch Changes

- [#191](https://github.com/walterra/ordito/pull/191) [`d465feb`](https://github.com/walterra/ordito/commit/d465feb4bc76dda228c14f70ea73e684467aebb5) - Validate npm trusted publishing and complete the 0.1.1 release validation.

## 0.1.0

### Minor Changes

- [#186](https://github.com/walterra/ordito/pull/186) [`301afb4`](https://github.com/walterra/ordito/commit/301afb41f95db135894c50023130e8741dfaccfb) - feat(graph): add the first release of `@orditojs/graph`

  Add renderer-neutral reactive graph foundations and an accessible SVG view with stable ids, selection/hover, hit-testing, viewport transforms, and visible-node windowing. Include a deterministic SDLC-shaped fixture/example with explicit and inferred edges, statuses, labels, and a static/read-only representation. The package starts at 0.0.0 and lands as 0.1.0, with `@orditojs/core` as a peer dependency and no third-party runtime dependencies. Workflow versions, approvals, authorization, credentials, layout adaptation, and Pi Roam integration remain outside the package.

- [#186](https://github.com/walterra/ordito/pull/186) [`301afb4`](https://github.com/walterra/ordito/commit/301afb41f95db135894c50023130e8741dfaccfb) - Improve graph SVG routing and readability without changing application-owned layout.

  Add deterministic lanes for parallel, opposite-direction, and self-loop edges, application waypoint routes, directed arrowheads, conservative routed-edge windowing, haloed edge labels with spatial-hash collision placement, and label position/offset/visibility controls. Reserve exact label positions before automatic collision placement so input order cannot make an override overlap an automatic label. Add `responsive: false` fixed-size SVG rendering with host scrolling guidance. Expand the deterministic SDLC fixture with wider fixed positions and explicit/waypoint paths while preserving stable ids, statuses, and fixture-only reset behavior.

  No third-party runtime dependencies, automatic layout, workflow semantics, approvals, authorization, credentials, persistence, Pi Roam integration, commit, push, or pull request are included.
