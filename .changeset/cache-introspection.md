---
'@orditojs/core': minor
---

Public cache introspection and prefix invalidation: `resourceKey(...segments)` builds canonical resource keys, `listResourceKeys(prefix?)` enumerates cache keys (optionally by prefix array, e.g. `["todos", "byDueDate"]`), `peekResource(key)` is an untracked snapshot read of a cached entry's data, and `invalidateResources(prefix)` invalidates every entry under a key prefix wholesale — each hit revalidates with its own fetcher — and returns how many entries were invalidated. (#14)