---
"@orditojs/core": minor
---

perf(dom): html() template-literal parse caching — each call site's markup is parsed once and reused across every invocation (including keyed list-item re-renders); parseCacheStats() makes the hit/miss behavior observable. Zero behavior change.