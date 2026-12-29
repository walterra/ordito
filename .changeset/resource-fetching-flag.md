---
"@orditojs/core": patch
---

feat(core): `Resource.fetching` — a reactive inflight flag for any fetch (#122)

`ResourceState` carried status/data/error/updatedAt but no fetching flag, so
a background revalidation over fresh data committed no observable state change
and consumers could not tell idle from revalidating (react-query's
`isFetching`). Each cache entry now carries a dedicated kernel signal that
goes up when ANY fetch starts — initial load, swr-window revalidation, or
`refresh()` — and comes down when it settles, success or error.

Exposed as `Resource.fetching: { (): boolean; peek(): boolean }`: a tracked
read that records a dependency and wakes effects on both transitions, plus an
untracked peek. It is deliberately a separate read, not a `ResourceState`
field, so revalidating over fresh data stays observable without committing
state — data identity is unchanged across revalidations.

Fixes #122.