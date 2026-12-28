# @orditojs/arrow

## 0.1.4

### Patch Changes

- [#112](https://github.com/walterra/ordito/pull/112) [`b191daa`](https://github.com/walterra/ordito/commit/b191daa06f6df611c7b04b94668901c7df2987ab) - build: `@orditojs/core` is a `peerDependencies` entry pinned to the strict `^0.11.0` range (`workspace:^` kept in devDependencies for standalone build/test) (#103, #112). Shipped resolution metadata changes: strict installers (pnpm) now share ONE core instance with the host app instead of installing a version-pinned second copy whose effects never retrigger the host's signals. The range deliberately covers only the upcoming core minor (pre-1.0.0: no cross-minor overclaim) — when a future core minor falls out of range the CI peer-range guard (packages/core/test/peer-range-guard.test.ts) fails, forcing a deliberate re-pin instead of letting changesets escalate this package to a major bump.

## 0.1.3

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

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
