# @orditojs/arrow

## 0.1.1

### Patch Changes

- Updated dependencies [[`6211c6be253ab5f3a9e2f5f75baba1a020be3617`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617)]:
  - @orditojs/core@0.8.0

## 0.1.0

### Minor Changes

- [#45](https://github.com/walterra/ordito/pull/45) [`db3fe1e`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3) - The repo becomes an npm workspaces monorepo and the Arrow reader is extracted into a companion package. **Moved (breaking for the import path):** `arrowTable()` is no longer exported from `@orditojs/core` — install and import it from the new **`@orditojs/arrow`** package instead (`import { arrowTable } from "@orditojs/arrow"`); its behavior is unchanged. Core's `rawTable()` is now public API as the seam for data-source adapter authors. Both packages release in lockstep through the same changesets pipeline.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
