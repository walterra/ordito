# ordito

**One reactive graph from server cache to pixel.** A 2027-style web UI framework: fine-grained state, keyed async resources with SWR semantics, schema-native forms, and a zero-vDOM tagged-template runtime. **Zero runtime dependencies** — the kernel, data layer, form layer, and DOM layer are all first-party.

```ts
import { signal, computed, resource, mutation, object, string, html, mount } from "@orditojs/core";

const search = signal("");

// Remote state is a node: keyed, deduped, stale-while-revalidate.
const users = resource(
  async (abort) => (await fetch(`/api/users?q=${search()}`, { signal: abort })).json(),
  { key: "team", swr: 60_000 },
);

// The view is bindings, not a tree you re-render.
const rows = computed(() =>
  (users().data ?? []).map((u) => html`<li>${u.name}</li>`),
);

const view = html`
  <section>
    <input placeholder="Search…" value=${search} />
    <ul>${rows}</ul>
  </section>
`;
mount(view, document.body);
```

## The model

Three layers, one graph:

| Layer | What it is | Entry points |
|---|---|---|
| **Kernel** | Versioned signals, pull-based `computed` (runs only when observed, only when a dependency changed), effects batched into one flush per tick, `effectScope` lifetimes. | `signal`, `computed`, `effect`, `batch`, `effectScope` |
| **Resource** | `resource()` is a keyed signal that fetches: same key = one request, one cache entry. SWR windows, background revalidation, abort-on-supersede, optimistic mutations that declare what they invalidate. | `resource`, `mutation`, `invalidateResource`, `clearResourceCache` |
| **Form** | The schema *is* the state: per-field validation on change, one ranked error channel (client > async > server), dirty tracking via version stamps, submit as a transaction that applies server field errors. | `object`/`string`/`number`/`boolean`, `createForm` |
| **Dom** | `html` tagged templates compiled at runtime into fine-grained bindings — no vDOM, no diffing. Two-way inputs, `on*` listeners, nested templates, list rendering. Every binding lives in a kernel scope; `dispose()` tears it all down. | `html`, `component`, `mount`, `keyed` |
| **Compiler** | Parse markup once into a program IR (pure string work), instantiate with identical binding semantics — no DOM during parsing. | `compile`, `parseMarkup` |
| **Data** | Columnar tables as versioned handles; borrowed columns, zero-copy slices, lazy query plans with a first-party engine. | `table`, `query` |

## Binding rules (the whole contract)

An interpolated value in `html` is, by context:

1. **Signal/Computed** → reactive binding (text: `textContent`; attribute: set/remove; `<input value>`/`<textarea value>`: two-way).
2. **Plain function** → event listener on `on*` attributes (`onclick` → `click`).
3. **TemplateResult** → nested insertion.
4. **Array** → list rendering (whole-list update in v0.1; keyed diffing is on the roadmap).
5. **Anything else** → `String(value)`.

## Forms in 30 seconds

```ts
const schema = object({ name: string().min(2), email: string().email() });
const form = createForm(schema, { url: "/api/invites" });

html`
  <input value=${form.fields.name.value} />
  <small>${form.fields.name.error}</small>
  <button disabled=${form.busy} onclick=${() => form.submit()}>Invite</button>
`;
```

- `fields.x.error` is one channel: client validation beats async validation beats server errors; a `422 { errors: {…} }` response patches it with zero mapping code.
- `fields.x.dirty` is a version comparison — free, and it survives changed-then-reverted edits.

## What v0.3 adds

- **SSR/state resumability** — `renderToString`, plus `dehydrate`/`rehydrate`: snapshot the resource cache, restore it on the client, and the first render shows data with no pending flash.
- **Binary columnar transport** — `encodeTable`/`decodeTable`: a tiny versioned wire format with zero-copy numeric columns and a documented Arrow mapping; the seam where a real Arrow adapter plugs in.
- **Surfaces** — `surface()` canvas bindings redrawn by graph invalidation, not per-point bindings.
- **Codemods** (dev tooling) — `tools/codemod` transforms React hooks to ordito primitives mechanically and flags the rest with debt markers.

## What v0.2 adds

- **Keyed lists** — `keyed(source, { key }, render)` reconciles by stable identity: surviving items keep the exact same DOM nodes (moved, never re-created), so focus, input state, and live bindings survive reorder/insert/delete; evicted items are disposed.
- **Template compiler** — `compile(markup)` parses markup once with a pure string parser (no DOM during parsing) and returns a factory with identical binding semantics to `html`; `parseMarkup` exposes the program IR.
- **Columnar data plane** — `table()` wraps columnar data as versioned handles with borrowed (zero-copy) columns and slice views; `query()` composes lazy plans (`where/select/orderBy/limit/aggregate`) executed by a first-party engine, with `window()` short-circuiting past the requested rows. This is the Arrow-shaped contract: the Arrow IPC adapter plugs in behind `table()` without touching the graph.

## What v0.2 deliberately does *not* do yet

SSR/resumability, the Arrow IPC adapter proper (`@orditojs/arrow`), React interop and codemods, and canvas/`surface` bindings. The runtime `html` path still re-renders whole (unkeyed) arrays — use `keyed` for lists that change.

## Development

```sh
npm install        # dev deps only: typescript, jsdom, @types/node
npm test           # node --test (Node ≥ 23.6 runs the .ts sources natively)
npm run typecheck  # tsc --noEmit over src + test + examples
npm run build      # emits dist/ (ESM + d.ts)
```

## License

MIT