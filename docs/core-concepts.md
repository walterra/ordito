# Core concepts

The core package connects a reactive kernel, keyed async resources, schema-native forms, and a tagged-template DOM runtime. The [API map](api.md) lists the exports; the [`users.ts` example](../packages/core/examples/users.ts) shows several of them together.

## Reactive kernel

- `signal(initial)` creates a writable `Signal`. Call it for a tracked read, use `peek()` for an untracked read, and use `set()` or `update()` to write.
- `computed(fn)` creates a memoized, pull-based derivation. It recomputes when observed and a dependency has changed.
- `effect(fn)` runs immediately, tracks its reads, and re-runs through the scheduler when they change. The returned effect supports `dispose()`, `pause()`, and `resume()`.
- `batch()` coalesces writes, `schedule()` queues work, and `untrack()` suppresses dependency tracking.
- `effectScope()` provides a lifetime for registered teardown. `scope.run(fn)` makes the scope current, and `scope.dispose()` runs its teardown.

See the [kernel source](../packages/core/src/kernel/index.ts) for the complete entry-point surface.

## Resources and mutations

`resource(fetcher, options)` creates a reactive, keyed async resource. The fetcher receives an `AbortSignal`, which is aborted when the fetch is superseded or the cache entry is cleared. Resources with the same explicit `key` join the same cache entry.

A resource read returns a `ResourceState` with `status`, `data`, `error`, and `updatedAt`. Statuses are `pending`, `fresh`, `stale`, and `errored`; the last good data is retained across errors. The resource also exposes `peek()`, `refresh()`, and the versioned subscription surface used by external stores.

The `swr` option controls the freshness window and defaults to `0`. Outside that window, tracked reads can mark data stale and start background revalidation. Cache helpers include `updateResource`, `invalidateResource`, `invalidateResources`, `listResourceKeys`, `resourceKey`, `peekResource`, `clearResourceCache`, `evictResource`, and `evictOldestResources`.

`mutation(fn, options)` wraps an async action with a tracked `pending` flag and a `run(input)` method. Its options include `invalidates` for resources to revalidate after success, `optimistic` for writes that can be rolled back on failure, and `holdRevalidation` for controlling revalidation while optimistic writes are live.

The [`users.ts` example](../packages/core/examples/users.ts) shows a keyed `resource` and a `mutation` that invalidates it.

## Schema-native forms

The form schema builders are `object`, `string`, `number`, `boolean`, and `array`. Schemas are immutable: builder methods such as `min`, `max`, `email`, and `refine` return derived schemas. `createForm(schema, options)` creates the observable form state.

A scalar field exposes:

- `value`, a signal suitable for a two-way `value=${field.value}` binding;
- `error`, a ranked channel where client validation takes precedence over async validation and server errors;
- `touched`, `dirty`, and `validating`;
- `touch()`, `validate()`, `setAsyncError()`, and `setServerError()`.

The form exposes `fields`, `values`, `valid`, `dirty`, `touched`, and `busy`, along with `validateAll()`, `setValues()`, `submit()`, `reset()`, `applyServerErrors()`, `touchAll()`, and `dispose()`. `initialValues` establishes the form-instance baseline restored by `reset()`.

See the [form source](../packages/core/src/form/index.ts) and the form portion of [`users.ts`](../packages/core/examples/users.ts).

## Templates and bindings

`html` is a tagged-template function returning a `TemplateResult`. Its static skeleton is parsed and cached, while each invocation creates fresh nodes and bindings. `component(fn)` is an identity wrapper for component declarations, and `mount(result, parent)` appends a result and returns its disposer.

Interpolation follows the template context:

1. A signal or computed value creates a reactive binding. Text uses `textContent`; attributes are set or removed, and input/textarea values support two-way binding.
2. A plain function on an `on*` attribute becomes an event listener (`onclick` becomes `click`).
3. A `TemplateResult` is inserted as a nested template.
4. An array is rendered as a list. Use `keyed(source, { key }, render)` when items have stable identity.
5. Other values are converted to strings in text position.

`keyed` reconciles by a string or number key. Surviving items keep their existing DOM nodes, which are moved rather than recreated, so focus, input state, and live bindings survive reorder, insertion, and deletion. Duplicate keys in one list throw.

Nested keyed lists have an important rule: a nested source must be re-derived from the top-level reactive source, and mutable content under an unchanged key must be read through a binding. The complete rule and a working two-level example are in [`nested-keyed.ts`](../packages/core/examples/nested-keyed.ts) and the [`keyed` source](../packages/core/src/dom/keyed.ts).

## Columnar data and queries

`table(columns, rowCount?)` creates a columnar table over borrowed arrays. Columns are not copied, and `table.slice(start, end?)` returns a zero-copy row window. `rawTable` is the adapter-facing seam for caller-resolved array-like storage.

`query(table)` creates a lazy query plan. Its combinators include `where`, `select`, `orderBy`, `limit`, and `aggregate`; `run()` returns a table and `window(start, end?)` evaluates a row window. `createGrid` builds headless grid state from a table and column definitions.

The [`dashboard.ts` example](../packages/core/examples/dashboard.ts) demonstrates a table, a lazy query, computed keyed rows, and `compile`.

## Server rendering and streaming

`renderToString(result)` serializes a template's fragment. `dehydrate()` snapshots only settled resource-cache entries to a JSON string; pending entries are omitted, and resource data must be JSON-serializable. `rehydrate(payload)` restores those entries so resources with matching keys can resume with cached data. `hydrate(root, component)` wires bindings onto existing server markup, preserving element identity; a structural mismatch throws instead of silently falling back to a client render.

`stream()` is an append-only reactive text buffer with `send`, `push`, `abort`, `mark`, `discard`, and disposal. `eventStream()` and `createSSEParser()` provide server-sent-event parsing for long-lived feeds. See the [stream source](../packages/core/src/stream/stream.ts) and [SSE source](../packages/core/src/stream/sse.ts).
