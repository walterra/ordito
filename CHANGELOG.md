# Changelog

## 0.3.1

### Patch Changes

- [#2](https://github.com/walterra/ordito/pull/2) [`0a5d76d`](https://github.com/walterra/ordito/commit/0a5d76dcdd67326bb0da59a255838f075e8fcf79) - Add npm keywords for package-page discoverability, and adopt the changesets release pipeline (version PRs, OIDC trusted publishing with provenance, automated tags and GitHub releases) — matching the walterra/agent-tools release process.

## 0.3.0

- **ssr**: `renderToString` (server-side DOM serialization) and `dehydrate`/`rehydrate` (resource-cache state resumability — a client restores cache entries and renders fresh with no pending flash; JSON payload, validated before applying).
- **ipc**: the "ordito IPC" binary columnar wire format — `encodeTable`/`decodeTable` with zero-copy numeric columns (views into the same ArrayBuffer), 8-byte-aligned payloads, bool validity bitmaps, and a documented Arrow mapping for a future `@orditojs/arrow` adapter.
- **dom**: `surface(source, render, opts)` — canvas bindings driven by graph invalidation (clear + redraw per settled change, batched); testable via `ctxFactory`.
- **codemod** (dev tooling, `tools/codemod`): `transformSource` + CLI — useState→signal, useMemo→computed, useCallback→identity, React.memo/forwardRef→identity, useEffect→effect (debts flagged), useContext→bridged with debt; class components/HOCs/useReducer left with `ordito-debt` markers.
- **tests**: 172 total.

## 0.2.0

- **dom**: `keyed(source, { key }, render)` — keyed list reconciliation: stable-identity items keep their exact DOM nodes across reorder/insert/delete (focus and input state survive); evicted items' templates are disposed; duplicate keys throw.
- **compiler**: `parseMarkup` (pure string parser → program IR, no DOM during parsing) and `compile(markup)` — parse-once template factories with binding semantics identical to `html`.
- **data**: columnar data plane — `table()` (versioned handles, borrowed columns, zero-copy slice views) and `query()` (lazy `where/select/orderBy/limit/aggregate` plans, first-party engine, `window()` short-circuits past the window). The seam where the Arrow IPC adapter lands.
- **tests**: 126 total (keyed reconciliation, parser IR, compile/render equivalence, table borrowing/slicing, query correctness + short-circuit).

## 0.1.0 — first releasable version

- **kernel**: versioned signals (`signal`), pull-based derivations (`computed`) that run only when observed and only when a dependency changed, batched effects (`effect`, `batch`) with one flush per tick, scoped lifetimes (`effectScope`).
- **resource**: keyed async state with SWR semantics (`resource`, `invalidateResource`, `clearResourceCache`) — dedupe by key, stale-while-revalidate windows, background revalidation, abort-on-supersede, data kept across errors.
- **mutation**: transactions that declare what they invalidate (`mutation`), tracked `pending`, rethrow-without-invalidate on failure.
- **form**: a dependency-free schema builder (`object`, `string`, `number`, `boolean`, `refine`) and `createForm` — per-field validation on change, ranked error channel (client > async > server), version-stamp dirty tracking, async validators, submit transactions with server-error application, scope-clean `dispose`.
- **dom**: `html` tagged templates with runtime-compiled fine-grained bindings — no vDOM; two-way inputs, `on*` listeners, nested templates, list rendering; `component`/`mount` with per-invocation scopes and idempotent disposal.
- **tests**: 66 tests (node:test) covering kernel semantics, resource/mutation lifecycle, schema + form flows, DOM bindings (jsdom), and an end-to-end integration story. Typecheck-clean under `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`.
