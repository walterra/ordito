---
'@orditojs/core': minor
---

Optimistic mutations with rollback: `updateResource(key, patcher)` writes into the cache registry under an exact key (creating a documented provisional entry for unknown keys), and `mutation(fn, { optimistic(input, ctx) })` applies snapshot-backed cache writes before `fn` runs. On success the normal invalidation flow reconciles with server truth; on failure every write of the run rolls back to its start-of-run snapshot. Concurrent runs compose with documented last-writer semantics. (#13)