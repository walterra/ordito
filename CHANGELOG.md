# Changelog

## 0.1.0 — first releasable version

- **kernel**: versioned signals (`signal`), pull-based derivations (`computed`) that run only when observed and only when a dependency changed, batched effects (`effect`, `batch`) with one flush per tick, scoped lifetimes (`effectScope`).
- **resource**: keyed async state with SWR semantics (`resource`, `invalidateResource`, `clearResourceCache`) — dedupe by key, stale-while-revalidate windows, background revalidation, abort-on-supersede, data kept across errors.
- **mutation**: transactions that declare what they invalidate (`mutation`), tracked `pending`, rethrow-without-invalidate on failure.
- **form**: a dependency-free schema builder (`object`, `string`, `number`, `boolean`, `refine`) and `createForm` — per-field validation on change, ranked error channel (client > async > server), version-stamp dirty tracking, async validators, submit transactions with server-error application, scope-clean `dispose`.
- **dom**: `html` tagged templates with runtime-compiled fine-grained bindings — no vDOM; two-way inputs, `on*` listeners, nested templates, list rendering; `component`/`mount` with per-invocation scopes and idempotent disposal.
- **tests**: 66 tests (node:test) covering kernel semantics, resource/mutation lifecycle, schema + form flows, DOM bindings (jsdom), and an end-to-end integration story. Typecheck-clean under `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`.