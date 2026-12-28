---
"@orditojs/core": minor
---

feat: mutation-aware revalidation — while a mutation run's optimistic writes are live, revalidation of the written keys is held: swr-window reads and invalidations mark the entry stale without refetching, and a fetch already inflight when the optimistic write lands is aborted instead of settling over it. The entry revalidates when the run settles (success: the normal invalidation flow; failure: the rollback's revalidation restores the truth). Opt out per mutation with `holdRevalidation: false` to keep the old immediate behavior.