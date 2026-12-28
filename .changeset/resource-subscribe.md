---
"@orditojs/core": minor
---

feat(core): resources and `mutation().pending` expose the Versioned subscription surface (#113) — `Resource<T>` now extends `Versioned`: `subscribe()` + a live monotonic `version`, passed through from the entry's kernel state signal. Framework adapters can now subscribe to async data directly (`useSyncExternalStore(res.subscribe, res.peek)` in React, Svelte stores, Vue refs) instead of bridging through a tracked-read effect. `Mutation.pending` widens from `{ (): boolean; peek(): boolean }` to `Versioned & { (): boolean; peek(): boolean }`: the same subscription surface, with the writers (`set`/`update`) deliberately excluded — resources and pending flags are owned by the fetch/mutation pipeline and must not be writable by consumers.