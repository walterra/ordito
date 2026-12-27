---
"@orditojs/core": minor
---

Error boundaries with fallback rendering and retry: `errorBoundary(fallback, render, { onError })` contains errors thrown by the subtree's effects at flush time — the failed subtree is replaced by the fallback rendering while everything outside keeps working — disposes the failed scope on entry, re-mounts in a fresh scope on `retry()`, and reports each caught error once through `onError` (the OTEL reporting seam). Errors outside any boundary still surface to the host. Closes #20.