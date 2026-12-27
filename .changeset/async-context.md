---
"@orditojs/core": minor
---

Async context propagation for OpenTelemetry trace correlation: a dependency-free carrier (`runWithContext` / `getAsyncContext`) in the kernel — effects capture the context active at creation and every scheduled body run restores it, `html()` event listeners dispatch wrapped in their captured context, and effect-run traces report the active context identity. Includes an OTEL browser pattern recipe (context-zone-free); apps without an active context pay nothing. Closes #18.