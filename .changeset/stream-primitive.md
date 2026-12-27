---
"@orditojs/core": minor
---

feat(stream): first-class streaming primitives for chat/assistant UIs — `stream()` (append-only reactive text buffer with ResourceState-shaped status channel, batched chunk flushes, abort, transform, scope integration) and `eventStream()` (SSE parser core + fetch-body consumer with injectable fetch seam), plus the documented conversation-state recipe (#56, parts 1–2 + 5)