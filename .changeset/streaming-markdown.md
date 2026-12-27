---
"@orditojs/markdown": minor
---

Streaming-safe rendering (issue #56 §3): `createStreamRenderer()` splits the source at the last stable block boundary — stable blocks render once through the cached `markdown()` path and keep DOM node identity as the tail grows (no per-token re-parse, no flicker) — while the unstable tail re-renders through a small standalone parse cached in a bounded LRU (default 32). `streamingMarkdown()` renders a one-shot snapshot (mid-construct sources included) through the cached path; `clearStreamingCache()` / `setStreamingCacheLimit()` manage the streaming cache.