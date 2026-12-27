---
'@orditojs/core': minor
'@orditojs/arrow': minor
---

The repo becomes an npm workspaces monorepo and the Arrow reader is extracted into a companion package. **Moved (breaking for the import path):** `arrowTable()` is no longer exported from `@orditojs/core` — install and import it from the new **`@orditojs/arrow`** package instead (`import { arrowTable } from "@orditojs/arrow"`); its behavior is unchanged. Core's `rawTable()` is now public API as the seam for data-source adapter authors. Both packages release in lockstep through the same changesets pipeline.