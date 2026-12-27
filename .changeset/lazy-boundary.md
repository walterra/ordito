---
"@orditojs/core": minor
---

Lazy boundaries with dynamic imports and resource-like loading states: `lazy(loader, { fallback })` starts the chunk import at creation (so bundlers code-split the view out of the initial bundle), tracks `pending` / `ready` / `errored` as reactive state (`status`/`error` computeds plus a resource-shaped `peek()`), and renders the fallback while pending. The loaded view mounts — and its resources start fetching — only once the boundary is connected to the document; loader and render errors surface as the `errored` state with the error accessible (`retry()` re-invokes the loader) instead of crashing the graph, and the boundary composes with `errorBoundary` for containment. On the server, `lazy` always renders its fallback. Closes #15.