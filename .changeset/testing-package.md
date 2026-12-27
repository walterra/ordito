---
"@orditojs/testing": minor
---

New companion package `@orditojs/testing`: `@testing-library/dom` queries bound to ordito's deterministic testing primitives. `renderWith()` mounts a view through `@orditojs/core/testing`'s `render()` and returns the container with RTL's full query surface (`getBy*`/`queryBy*`/`findBy*`, `within`, `container`, `dispose`); `findBy*` polls through core's `settle()`/`waitFor` instead of timers, so every query in the kit is deterministic — no wall-clock sleeps. `settle`, `waitFor`, `userEvent`, and `defineHandles` are re-exported from `@orditojs/core/testing`, so the common path needs a single import.