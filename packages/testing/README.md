# @orditojs/testing

**`@testing-library/dom` queries bound to ordito's deterministic testing primitives.** A companion package — a composition, not a fork: RTL supplies the ergonomic query layer (role/text/label queries with genuinely helpful failure messages), ordito supplies the deterministic `render()`/`settle()` engine underneath.

```sh
npm install --save-dev @orditojs/testing @orditojs/core @testing-library/dom jsdom
```

(`@orditojs/testing` peer-depends on `@orditojs/core` — one shared kernel instance — and depends on `@testing-library/dom` at runtime; you supply jsdom — or any DOM — yourself, exactly as with `@orditojs/core/testing`.)

> **Dependencies.** This package is a maintainer-approved exception to
> ordito's zero-runtime-deps rule for `@orditojs/core` (see `AGENTS.md`,
> rule 1). The reason: wrapping `@testing-library/dom` *is the point* — it
> supplies the ergonomic, well-debugged query layer (role/text/label
> queries, failure messages), while this package supplies what RTL doesn't
> have: ordito's deterministic `render()`/`settle()` engine, bound to those
> queries. `@orditojs/core` itself remains dependency-free, always.

## Usage

```ts
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;

import { html, signal, type TemplateResult } from "@orditojs/core";
import { renderWith, settle, userEvent, waitFor, defineHandles } from "@orditojs/testing";

const Counter = (): TemplateResult => {
  const count = signal(0);
  return html`
    <p>Count: ${count}</p>
    <button onclick=${() => count.update((n) => n + 1)}>Add</button>
  `;
};

const view = renderWith(Counter);

// RTL ergonomics, bound to the view's container:
view.getByRole("button", { name: "Add" });
view.getByText("Count: 0");

// Interact with REAL events, then settle deterministically:
userEvent.click(view.getByRole("button", { name: "Add" }));
await settle();
view.getByText("Count: 1");

// Async state landing on its own? findBy* polls through settle():
await view.findByText("Count: 2");

// Full teardown — nodes removed, effects/listeners disposed:
view.dispose();
```

## API

### `renderWith(render, options?) → TestView`

Mounts `render()`'s result (an `html` template, or a plain `HTMLElement` for static markup) through `@orditojs/core/testing`'s `render()` and returns the container bound to RTL queries:

- **`getBy*` / `getAllBy*`** — `@testing-library/dom`'s functions with the container pre-bound (`getByRole`, `getByText`, `getByLabelText`, `getByPlaceholderText`, `getByDisplayValue`, `getByAltText`, `getByTitle`, `getByTestId`). Throw RTL's helpful errors on a miss — the failure message prints the roles/text that *are* there.
- **`queryBy*` / `queryAllBy*`** — same set, non-throwing (`null` / `[]` on a miss).
- **`findBy*` / `findAllBy*`** — async variants that poll through **`settle()`**, never a timer (see below). `await view.findByText("Saved")`; override the watchdog with `waitForOptions`: `view.findByText("Saved", undefined, { timeout: 3000 })`.
- **`within(scope?)`** — the same query set scoped to a subtree (`within("section")`, `within(element)`).
- **`container`** — the mounted element.
- **`debug()`** — log the container markup.
- **`dispose()`** — core `render()`'s teardown: removes the nodes and disposes every effect, listener, and nested template. Idempotent; after it, interactions no longer fire.

### Re-exports (one import for the common path)

`settle`, `waitFor`, `userEvent`, `defineHandles` — function-identical to `@orditojs/core/testing`'s; see that subpath for full docs (`waitFor` options, `HandleCollector`, tracing assertions).

## The settle discipline

Deterministic means: **dispatch, settle, query — no wall-clock sleeps anywhere.**

- `userEvent.click()`/`.type()` dispatch real events **synchronously**: when the call returns, listeners have run and signal writes have landed. Only scheduler-flushed effect re-runs are pending.
- `await settle()` flushes the reactive graph to quiescence — it never waits a fixed number of milliseconds, and it never returns while the graph is still settling. It throws (rather than hangs) on a runaway effect cycle.
- `findBy*` is core's `waitFor` — each poll happens *after* a `settle()`; the timeout is a watchdog to fail a stuck test, not a pace. A healthy `findByText` resolves on the first settled poll if the element is already there.

RTL's own timer-based `waitFor`/`asyncWrapper` is deliberately **not** used by this kit.

## RTL's `userEvent` vs core's

Use **core's `userEvent`** (re-exported here) for everything deterministic — synchronous handlers, two-way bindings, submit flows, keyboard typing. It dispatches real per-character `keydown → input → keyup` sequences and bubbling `MouseEvent`s, so bindings and listeners are exercised unmodified.

Reach for **`@testing-library/dom`'s own `userEvent`** only when the component under test genuinely needs wall-clock timers to advance (debounce utilities, animation timing), and remember to `await settle()` afterwards so the reactive graph catches up before you query.

## Testing a form, end to end

```ts
const view = renderWith(() =>
  html`<form onsubmit=${(e: Event) => { e.preventDefault(); void form.submit(); }}>
    <input name="email" value=${form.fields.email.value} />
    <span class="error">${form.fields.email.error}</span>
    <button type="submit">Sign up</button>
  </form>`,
);

userEvent.type(view.getByLabelText("email"), "taken@example.com");
userEvent.click(view.getByRole("button", { name: "Sign up" }));

await view.findByText("Email already taken"); // server error lands via the form
view.dispose();
```

## License

MIT

## Single core instance — `@orditojs/core` is a peer dependency

`@orditojs/testing` declares `@orditojs/core` as a **peer dependency** (`^0.11.0`): your app pins one core version and this package uses that exact instance. The kernel identity is load-bearing — signals and effects only interact within ONE module instance — so a second core copy fails silently: effects registered here never retrigger your app's signals.

If your package manager resolves a second copy anyway (e.g. after your app bumps core past the range), dedupe with an override and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

A runtime guard in core `console.warn`s once when a duplicate instance is detected. Range rationale: the monorepo README's "Single core instance" section (CI tests companions against the workspace core, currently 0.10.x).
