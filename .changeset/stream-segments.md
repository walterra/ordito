---
"@orditojs/core": minor
---

feat(stream): per-message segmentation on `stream()` — `tail` (live text since the last boundary), `segments` (committed message snapshots), `mark()` (commit the current tail at a message boundary; empty tails commit nothing), and `discard()` (hide an aborted partial from the per-message views while keeping it in the full-turn `text`). Boundaries drain the pending chunk queue first, so no chunk lands on the wrong side of a boundary, and the drain replaces the scheduled flush — chunk batching and wake counts are unchanged.