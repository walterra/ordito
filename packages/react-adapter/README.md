# @orditojs/react-adapter

First-party React interop for [ordito](../../README.md): hooks that let React apps consume ordito state
(state, keyed resources, mutations) natively, through `useSyncExternalStore`. This is the
`<framework>-adapter` family's first member (`react-adapter`; preact/svelte/vue/solid adapters
follow the same shape with their own peer deps).

Zero runtime dependencies: `@orditojs/core` and `react` are **peer** dependencies, with dev
copies for standalone testing. React 18+ required (`useSyncExternalStore`).

```sh
pnpm add @orditojs/react-adapter
```

## The single-kernel-instance rule (read this first)

The adapter subscribes through the `@orditojs/core` kernel you give it. If your app and the
adapter resolve to **two copies** of `@orditojs/core`, you get two isolated kernels — and the
failure is silent: subscriptions never retrigger, effects never wake, components never re-render.
This is why `@orditojs/core` is a `peerDependency` here (and a `devDependency` only).

Check it — `pnpm why @orditojs/core` must show exactly **one copy** in your app:

```sh
pnpm why @orditojs/core   # one instance, one version
```

If you see two, they are almost always a duplicated dep tree (an over-loose range, or a package
that declared core as a *dependency* instead of a peer). Dedupe (`pnpm dedupe`) or re-pin; do not
ship a duplicate kernel.

## API

```ts
import {
  useOrditoResource,
  useOrditoSignal,
  useOrditoMutation,
  subscribeViaEffect,
  OrditoView,
} from "@orditojs/react-adapter";

// Signals: the current value, re-renders on change.
const count = useOrditoSignal(mySignal);

// Resources: SWR state — data/status/error, plus refresh().
const { data, status, error, refresh, isFetching } = useOrditoResource(myResource);

// Mutations: react-query-shaped ergonomics (see "compat extras" below).
const { isPending, error, data, status, invoke, reset } = useOrditoMutation(myMutation);
await invoke(input); // resolves with the output; rejects with the run error

// The generic building block (non-hook reactivity, bridges):
const stop = subscribeViaEffect(() => trackedRead(), () => onChange());
```

### OrditoView: mount an ordito template in React

`OrditoView` bridges a template factory into a React-owned host `<div>`. It uses
only the existing React and core peer dependencies; `react-dom` is not a runtime
import of the adapter.

```tsx
import { html } from "@orditojs/core";
import { OrditoView } from "@orditojs/react-adapter";

const renderTheme = () => html`<section class="themed">Hello from ordito</section>`;

<OrditoView
  render={renderTheme}
  themeKey="light"
  className="ordito-host"
  cssVariables={{ "--accent": "#7c3aed" }}
/>;
```

The factory is called in an effect, so each mount gets a fresh `TemplateResult`
and StrictMode's effect replay is safe. Changing `themeKey` (or the factory)
disposes the old template and removes its nodes before mounting the next one.
`cssVariables` are written with the host element's CSSOM (`style.setProperty`),
and removed when they disappear from the record. Updating only the variables
does not remount the template. For chart themes or other values baked into the
template, change `themeKey` as well so a fresh template is created. Server
rendering emits the empty host and does not invoke the factory; the template
mounts on the client.

## The snapshot-identity pattern (why renders never fetch)

Every hook here is wired onto the kernel's `Versioned` surface —
`useSyncExternalStore(node.subscribe, node.peek)`:

- **`peek()` is an untracked read.** It records no dependency, so *rendering can never trigger a
  fetch, a revalidation, or an effect*. The snapshot identity is stable between kernel commits
  (the kernel commits a fresh state object per write, and never writes without a change), so
  `useSyncExternalStore`'s tearing check passes and re-renders are exact.
- **Fetching is explicit.** `useOrditoResource` does not fetch on render: call the returned
  `refresh()` to load (or let a tracked read elsewhere in your graph — an effect, a computed —
  drive it). A component tree that only peeks never hits your network on its own.

This is the property that makes the adapter safe to drop into existing trees: adding a hook to a
component changes nothing about *when* data moves — only when React renders.

## The swr window (size it deliberately)

Resources revalidate on **tracked reads** once the `swr` window (default `0`) has passed. With the
default `swr: 0`, every tracked read fires a background refetch. Core suppresses the one read that
wakes on a fetch's own settle commit (so a fetch is not answered by an immediate refetch), but any
**later** tracked read revalidates again — so with `swr: 0`, a screen that keeps tracked reads
alive (effects, computeds watching the resource) will background-refetch continuously.

Size the window to your server's settle time. A read-only dashboard tolerates `swr: 0` if only
manual `refresh()` triggers loads; a screen with live tracked readers wants a window on the order
of the server's response time (seconds to tens of seconds).

**Interaction with optimistic writes:** a background refetch that resolves *after* an optimistic
write (`mutation({ optimistic })`, `updateResource`) overwrites it — last-writer semantics, which
reads as "my optimistic update randomly reverts". While a mutation's optimistic writes are live,
core holds revalidation for the written keys (opt out with `mutation({ holdRevalidation: false })`),
and the deferred refetch fires when the run settles. Standalone `updateResource` writes are never
protected — they are not transactions. For keys that accept optimistic writes, prefer a **nonzero
window sized to the server's settle time** (e.g. a stream-driven chat page pins a window so
background revalidation never races the stream).

## Compat extras (opt-in, react-query-shaped)

Migration from a react-query-shaped layer needs more than the three primitives. These extras are
**hook-level compatibility layers** — the kernel is unchanged by any of them:

- `useOrditoMutation` exposes the **last settled outcome**: `data` (output of the last successful
  run), `status` (`"idle" | "pending" | "success" | "error"`), and `error`. `invoke()` keeps the
  `mutateAsync` shape: it resolves with the output and **rejects** with the run error (the failure
  is also recorded in `error`/`status`).
- `useOrditoMutation`'s **`reset()`** clears the settled outcome — error, data and status back to
  `"idle"` (react-query's mutation `reset()`).
- `useOrditoResource`'s **`isFetching`** is an **INTERNAL WORKAROUND**, marked as such in the
  source. ordito core does not yet expose a fetching flag (issue #122), so the hook approximates
  it: `true` while the resource has never settled or while a `refresh()` the hook started is
  in flight. Background revalidations triggered by tracked reads *outside* the hook are invisible
  to it. Do not build load-bearing logic on `isFetching`; when core's #122 flag lands, the hook
  will pass it through and the workaround disappears.

`isPending` is **not** an extra: core's `Mutation.pending` is a real tracked read (`Versioned`),
so the flag re-renders exactly with the pending transitions.

## subscribeViaEffect

For non-hook bridges (class components, third-party stores, imperative code), `subscribeViaEffect`
tracks any ordito read and calls `onChange` whenever it re-runs — **at most once per kernel
flush** (N writes in one batch or in the same tick coalesce into one call). The first run only
establishes tracking; call the returned function to stop.

```ts
const stop = subscribeViaEffect(() => mySignal(), () => externalStore.sync());
// ... later
stop();
```

Note the asymmetry: `subscribeViaEffect` takes a **tracked** read, so it participates in the swr
window — a resource read through it can revalidate (see above). The hooks here subscribe
untracked instead, which is why renders never fetch.

## Tests

`node --test` with jsdom + `react-dom`'s `createRoot`/`act()` — no testing-library, no bundler.
The suite asserts the properties above: snapshot identity (the fetcher is never invoked during
render), re-render on change, unmount cleanup, batch coalescing, and the compat extras.

## License

MIT