# @orditojs/ui-components

A first-party component kit for [ordito](https://github.com/walterra/ordito): composable
`html`-template components built on core's DOM runtime and its portal/overlay primitives,
plus a small hand-written CSS system. **Zero runtime dependencies** —
`@orditojs/core` is a peer dependency (one shared kernel instance); no styling
framework, no lock-in, no runtime cost beyond the DOM.

```bash
npm install @orditojs/ui-components
```

## Stylesheet — two entry points, one source

The kit ships semantic `oc-*` classes themed entirely through CSS custom properties on
`:root`. Retheme by overriding the variables — nothing else.

1. **Link the stylesheet:**

   ```ts
   import "@orditojs/ui-components/styles.css";
   // or: <link rel="stylesheet" href=".../node_modules/@orditojs/ui-components/dist/styles.css">
   ```

2. **Inject it from JS** (for apps that prefer no link tag):

   ```ts
   import { uiStyles } from "@orditojs/ui-components";

   const style = document.createElement("style");
   style.textContent = uiStyles;
   document.head.append(style);
   ```

`src/styles.css` is the single source of truth; `uiStyles` and `dist/styles.css` are
generated from it at build time (`tools/copy-css.mjs`).

### Theming surface

Override any of these on `:root` (or any scope) to retheme:

| Variable | Default | Controls |
| --- | --- | --- |
| `--oc-color-primary` / `--oc-color-primary-hover` / `--oc-color-primary-text` | indigo | primary buttons, active tabs, badges |
| `--oc-color-bg` / `--oc-color-surface` | white / slate-50 | dialog + menu backgrounds, secondary buttons |
| `--oc-color-text` / `--oc-color-text-muted` | slate-900 / slate-500 | body text, labels, hints |
| `--oc-color-border` | slate-300 | inputs, menus, tab underline track |
| `--oc-color-focus` | indigo-500 | focus rings |
| `--oc-color-danger` / `--oc-color-danger-hover` | red-600 | danger buttons/badges, field errors |
| `--oc-color-success` / `--oc-color-warning` / `--oc-color-info` | green / amber / sky | badge tones |
| `--oc-radius` / `--oc-radius-sm` / `--oc-radius-full` | 0.5rem / 0.25rem / pill | corner radii |
| `--oc-space-1` … `--oc-space-6` | 0.25rem … 2rem | the spacing scale |
| `--oc-font-family` / `--oc-font-size-sm|base|lg` | system stack | typography |
| `--oc-shadow` / `--oc-shadow-lg` | soft / strong | menus, popovers, dialogs |
| `--oc-overlay-bg` | slate-900 @ 50% | modal backdrop |
| `--oc-z-overlay` / `--oc-z-dropdown` | 1000 / 1010 | stacking order |
| `--oc-transition` | 120ms ease | hover transitions |

## Portaled components and host themes

`modal`, `dropdown`, and both `popover` modes accept `target?: Element` and
`cssVariables?: Readonly<Record<string, string>>`. Use `target` to choose the
overlay container and `cssVariables` to carry host tokens across the portal
boundary. Variables are applied to the overlay wrapper and content through
CSSOM; the target itself is not modified. Variables are captured when the
overlay is created; reopen it to replace the record. See `docs/host-theming.md`
for the host integration contract and CSP/cascade-layer guidance.

## Components

Every component is a plain function returning a core `TemplateResult` — there are no
component instances, no virtual DOM, and every binding is a fine-grained kernel effect.
Every component takes a `class` passthrough appended after the semantic classes, and
every interactive component is keyboard-complete.

### `button({ variant?, disabled?, onclick?, type?, class?, children? })`

`variant`: `"primary" | "secondary" | "ghost" | "danger"`. Renders a native `<button>`
(default `type="button"`) with `oc-btn` classes; `disabled` sets the real `disabled`
attribute (clicks are suppressed even under synthetic events).

### `modal({ open, onClose, title?, children?, lockScroll?, class? })`

An accessible dialog on core's `portal()`:

- opens/closes reactively off your `open` signal — while open, the dialog lives in
  `document.body`; on close the portal is disposed (nodes removed, effects stopped)
- `role="dialog"`, `aria-modal="true"`, labelled by the title
- **focus trap**: opening focuses the first focusable inside; Tab/Shift+Tab wrap at the
  ends (never escaping the dialog); closing restores focus to the opener
- Escape and backdrop clicks call `onClose` (you own the signal: set `open` to false)
- `lockScroll` (default `true`) locks body scroll while open

### `dropdown({ open, onClose, items, label?, anchor?, placement?, gap?, measure?, onToggle?, class? })`

An overlay-anchored menu on core's `overlay()` (the #12 positioning work):

- `items`: `Array<{ label, onselect?, disabled? }>` as `role="menuitem"`s in a
  `role="menu"`; disabled items are inert
- with no `anchor`, the kit renders its own trigger button (`aria-haspopup`, reactive
  `aria-expanded`) and clicking it toggles `open`
- keyboard: ArrowUp/Down move the highlight (wrapping, skipping disabled), Enter
  selects, Escape closes
- all geometry goes through overlay's injectable `measure` seam — tests and
  non-visual contexts can inject recorded rects

### `popover({ anchor, content, ... })` — anchor mode

A thin convenience over core's `overlay()`: portals `content` and pins it to `anchor`
with collision flipping and scroll/resize repositioning. Returns the `OverlayResult`
handle (`element`, `position()`, `dispose()`), because a popover is anchored and
positioned imperatively. Optional `placement`, `gap`, `padding`, `class`, `measure`,
and — since the overlay grew dismissal (#93) — `dismissOnOutsideClick`, `dismissOnEscape`,
`onDismiss`, `isTargetOutside`, `stopEscape`, all forwarded to core's `overlay()` and
**off by default**: the caller reacts to `onDismiss` (dispose the handle, flip a signal).

### `popover({ open, onClose, label, content })` — trigger mode (#99)

No `anchor`: the kit renders its own trigger button (`aria-haspopup="dialog"`, reactive
`aria-expanded`) anchored to the overlay, driven by a caller-owned `open` signal — the
`dropdown()` contract. Returns a `TemplateResult`, so it composes inside any template,
including keyed/virtualized lists: the trigger/overlay pair is captured per call, so
every row gets its own anchor, and a removed row's overlay dies with it.

- `content`: a factory (`() => html`...``) or a single-use `TemplateResult` — a portal
  *moves* a template's nodes, so a plain template feeds one open and errors on a second
- dismissal is **on by default** here (a popover's job is ephemeral content; #93's
  gestures are what every consumer was hand-rolling): outside `mousedown` and Escape
  both call `onClose` (close your signal there, like `dropdown()` does), and the
  built-in trigger is excluded from the outside test so its click toggles instead of
  dismiss-then-reopen. Opt out per instance with `dismissOnOutsideClick: false` /
  `dismissOnEscape: false`.

### `tabs({ tabs, active, class? })`

The full ARIA tabs pattern — `role="tablist"` / `role="tab"` with `aria-selected`,
roving `tabindex`, one `role="tabpanel"` per tab:

- `active`: your `Signal<string>` holding the active tab id
- clicks select; Arrow Left/Right (and Up/Down, Home, End) move the active tab and
  its focus, wrapping at the ends

### `badge({ tone?, children?, class? })`

A status pill: `tone` is `"neutral" | "primary" | "success" | "warning" | "danger" | "info"`.

### `field({ form, name, label, type?, placeholder?, class?, control?, ref? })`

The eddo payoff — wire a `createForm` field with zero glue:

```ts
import { createForm, object, string } from "@orditojs/core";
import { field } from "@orditojs/ui-components";

const form = createForm(object({ email: string().min(5) }), { url: "/api/signup" });

html`<form onsubmit=${...}>
  ${field({ form, name: "email", label: "Email", type: "email" })}
  <button type="submit">Sign up</button>
</form>`;
```

The wrapper renders label + two-way-bound control + the field's **ranked error
channel** (`fields.<name>.error` — client beats async beats server; each resolved
channel clears), an `aria-invalid`/`aria-describedby` pair, and a dirty indicator that
toggles with the field's dirty state. Genuine DOM `input`/`change` events mark the
field touched; programmatic value writes and form-side updates do not. `type` accepts
`"text" | "email" | "password" | "number" | "tel" | "url" | "textarea" | "checkbox"`.

Two escape hatches reach the rendered control directly — no DOM queries, no
`querySelector('.oc-field__input').focus()`:

```ts
field({
  form,
  name: "title",
  label: "Title",
  control: { name: "title", maxlength: 120, autofocus: true, disabled: submitting() },
  ref: (el) => el?.focus(),
});
```

- **`control`** (`FieldControlAttributes`) forwards `autofocus`, `name`, `maxlength`,
  `min`, `max`, `autocomplete`, `readonly`, `disabled` onto the rendered
  input/textarea. Everything the component owns — the two-way `value`, `class`, `id`,
  `aria-invalid`, `aria-describedby` — is unforwardable (the type rejects it, and the
  runtime never reads unknown keys). Each key lands as an HTML **attribute**, not an IDL
  property, so `[disabled]`/`[readonly]` CSS selectors keep matching, SSR/`outerHTML`
  serialization shows what the DOM reports, and booleans use presence semantics
  (`false`/omitted = absent; `maxlength: 0` is kept, it is meaningful). On a
  `"checkbox"` the forwarded subset is `name`, `autocomplete`, `autofocus`, `disabled`,
  `readonly` — `maxlength`, `min`, `max` and `placeholder` are text-input-only and stay
  absent.
- **`ref`** is called once with the control element on a microtask after the field is
  constructed — by then a synchronously mounted template has the element in the
  document, so `el.focus()` works directly. On dispose it is called once with `null`
  (or never, if the field was disposed before the callback fired). It is the hook for
  anything attributes can't express: focus, scroll, measuring.

#### `type: "checkbox"` — the boolean field

The boolean member of the set, for a `boolean()` schema field ("Remember me"):

```ts
import { boolean, createForm, object, string } from "@orditojs/core";
import { field } from "@orditojs/ui-components";

const form = createForm(object({ email: string(), remember: boolean() }), { url: "/api/login" });

field({ form, name: "remember", label: "Remember me", type: "checkbox" });
```

It carries every guarantee the typed inputs do — the label **wraps** the control, the
wrapper is `oc-field` + `oc-field--checkbox`, `oc-field--dirty` tracks the checked
state (checking is an edit; unchecking is an edit back), and the ranked error channel +
`aria-invalid`/`aria-describedby` wire to the checkbox itself. The wire differs where a
checkbox is a different animal: the two-way binding is `checked` ⇄ the field's
**boolean** value (not the stringified text `value`), DOM → form rides a `change`
listener that touches the field and writes the boolean, and form-side flows (reset,
`setValues`, server corrections) move the `checked` property through a mirroring
effect owned by the field's own scope without marking it touched.

An untouched boolean field holds `undefined` and renders unchecked; after any
interaction the value is always a real boolean (`false` included). A required
`boolean()` schema only flags that `undefined` on the full parse (`validateAll`) — the
same presence rule every scalar field follows; a cleared field carries no error.

### `navbar({ brand?, items?, class? })`

A minimal `<nav>`: brand link plus a flat list of `NavbarItem`s
(`{ label, href?, class? }`).

## Testing

The kit is dogfooded by its own tests with `@orditojs/core/testing` (`render`,
`userEvent`, `settle`) over jsdom — modal focus trap/escape/restore, dropdown keyboard
selection and overlay positioning through the measurement seam, popover dismissal and
trigger-mode anchors in keyed lists, tabs arrow-key
navigation, reactive field errors, and `renderToString` SSR safety (the module graph
touches no DOM at import time).

## SSR

Every component is SSR-safe — including `popover()`'s trigger mode, which renders its
closed state server-side; only anchor mode is client-only by design (it positions
against an existing element). No module-level DOM access, and static renders
serialize through core's `renderToString`.

## Single core instance — `@orditojs/core` is a peer dependency

`@orditojs/ui-components` declares `@orditojs/core` as a **peer dependency** (`^0.11.0`): your app pins one core version and this package uses that exact instance. The kernel identity is load-bearing — signals and effects only interact within ONE module instance — so a second core copy fails silently: effects registered here never retrigger your app's signals.

If your package manager resolves a second copy anyway (e.g. after your app bumps core past the range), dedupe with an override and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

A runtime guard in core `console.warn`s once when a duplicate instance is detected. Range rationale: the monorepo README's "Single core instance" section (CI tests companions against the workspace core, currently 0.10.x).
