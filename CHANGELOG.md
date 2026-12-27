# Changelog

## 0.5.0

### Minor Changes

- [#24](https://github.com/walterra/ordito/pull/24) [`fd1678d`](https://github.com/walterra/ordito/commit/fd1678d9c7c2dafa359463d76b867fb418c177f5) - feat(arrow): dictionary-encoded fields decode into materialized columns — utf8 and primitive dictionaries, per-batch dictionary messages, ordered/unordered; closes the v0.4 "unsupported" limitation.

- [#26](https://github.com/walterra/ordito/pull/26) [`529d38f`](https://github.com/walterra/ordito/commit/529d38f319a08fb60b1f79c20b05434b2819b17f) - feat(devtools): FCTS conformance harness — assertSelectiveWake() and assertDomWriteBudget() turn design-plan §8's "change X wakes exactly {Y}" and wasted-update budgets into runnable assertions with precise failure messages; built strictly on startTracing().

- [#25](https://github.com/walterra/ordito/pull/25) [`0b1243b`](https://github.com/walterra/ordito/commit/0b1243bb9e320e2707c52588ce7d44d609e39d2a) - perf(dom): html() template-literal parse caching — each call site's markup is parsed once and reused across every invocation (including keyed list-item re-renders); parseCacheStats() makes the hit/miss behavior observable. Zero behavior change.

## 0.4.0

### Minor Changes

- [#7](https://github.com/walterra/ordito/pull/7) [`853aff7`](https://github.com/walterra/ordito/commit/853aff7fcf2c40341690d48b41cb42d754cbb342) - feat(arrow): first-party Arrow IPC stream reader — arrowTable() decodes primitive columns (bool/int/uint/float/utf8, validity bitmaps, multi-batch append) into zero-copy Tables; dev-only apache-arrow fixture generator; dictionaries documented as unsupported until v0.5.

- [#5](https://github.com/walterra/ordito/pull/5) [`6951933`](https://github.com/walterra/ordito/commit/6951933442b5ee4fe8274b7b3a0c31a55ee65b16) - feat(ssr): DOM-adopt hydration — `hydrate(root, component)` wires a template's bindings onto server-rendered markup instead of creating new nodes: structure elements keep their node identity, attribute slots bind onto the corresponding existing attributes, and text slots bind onto existing text nodes (or an inserted empty marker when the slot is not the parent's only text content), so signal updates, two-way inputs, and listeners are live immediately after hydration. Works for both `html()` templates and `compile()` factories, throws a clear "ordito: hydration mismatch at ..." error on structural mismatch (never a silent re-render), and composes with resource-cache state resumability — pair `hydrate()` with `rehydrate()` for flash-free first paint of resource-driven views.

- [#6](https://github.com/walterra/ordito/pull/6) [`02e715e`](https://github.com/walterra/ordito/commit/02e715e9130dbd68a2efe44bb9a04f71e41210b4) - feat(devtools): startTracing() — effect-run and DOM-write counters making "change X wakes exactly {Y}" and wasted-update budgets testable assertions (the FCTS primitive from design plan §8); effect runs are counted through a new internal kernel hook (effects are never wrapped) and DOM writes via a MutationObserver when a document exists, with zero overhead when no trace is active.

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
