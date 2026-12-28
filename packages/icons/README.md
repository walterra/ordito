# @orditojs/icons

Tree-shakable icon components for [ordito](https://github.com/walterra/ordito). Every icon is a plain function returning a live `TemplateResult` — composable inside `html`, `keyed()` lists and SSR — with style hooks that are ordinary values **or signals**, so theme-driven recoloring rides the reactive graph and wakes exactly one binding.

Zero runtime dependencies — `@orditojs/core` is a peer dependency (one shared kernel instance). Part of the ordito monorepo; released in lockstep via changesets.

## Usage

```ts
import { CheckIcon } from "@orditojs/icons/heroicons"; // barrel per set
import checkIcon from "@orditojs/icons/heroicons/check"; // single icon
import { signal, html } from "@orditojs/core";

const accent = signal("#e11d48");

const view = html`
  <button>
    ${CheckIcon({ size: 20, color: accent, title: "Confirm" })}
  </button>
`;
```

Per-icon modules are the tree-shaking unit: importing one icon pulls in that icon's path data and the shared runtime only — never a sibling. The root export (`@orditojs/icons`) re-exports every set's barrel and is the largest import; prefer the per-set or per-icon specifiers.

## Options

| Option   | Type                          | Default          | Applies to                                   |
| -------- | ----------------------------- | ---------------- | -------------------------------------------- |
| `size`   | px `number` or CSS length     | `"1em"`          | inline `style` (`width`/`height`)            |
| `color`  | any CSS color                 | `"currentColor"` | the `stroke` attribute                       |
| `stroke` | stroke width (viewBox units)  | `1.5`            | the `stroke-width` attribute                 |
| `title`  | accessible name               | —                | `role="img"` + `<title>`; omitted → `aria-hidden="true"` |
| `class`  | extra classes                 | —                | the `<svg>` element                          |

Every field accepts a Signal/Computed instead of a plain value; reactive fields are bound through `html` interpolation, so updating one re-runs exactly its own binding effect. Icons accept a plain options object or a thunk: `CheckIcon(() => ({ size: 24 }))`.

Accessibility: pass `title` for meaningful icons (`role="img"` + `<title>`); leave it out for decorative icons (`aria-hidden="true"`).

## Sets

- **`@orditojs/icons/heroicons`** — 25 icons vendored from [Heroicons](https://github.com/tailwindlabs/heroicons) v2 (outline style, 24×24 viewBox): check, x-mark, chevron-{up,down,left,right}, magnifying-glass (the "search" glyph), trash, plus, minus, pencil, pencil-square, arrow-path, clock, calendar, user, users, bell, cog, folder, document, home, star, eye, eye-slash. Upstream license text ships at `src/heroicons/LICENSE` (and in `dist/heroicons/` after build).
- **`@orditojs/icons/ui`** — 8 first-party glyphs for things heroicons lacks: drag-handle, check-circle, info, warning, spinner, sort-asc, sort-desc, external-link. Covered by the package's MIT license.

### Animating the spinner

The spinner is an arc path — animate it with CSS, never JS:

```css
@keyframes ord-spin { to { transform: rotate(360deg); } }
.ord-spin { animation: ord-spin 0.8s linear infinite; }
```

```ts
SpinnerIcon({ size: 16, class: "ord-spin", title: "Loading" });
```

## Adding a set from any SVG source

`tools/generate-icon-set.mjs` turns a directory of SVG files into a set — one module per icon plus a barrel, deterministic output (byte-identical across runs, no timestamps):

```sh
node tools/generate-icon-set.mjs \
  --src path/to/svgs \
  --set myset \
  --out src \
  --license path/to/UPSTREAM-LICENSE \
  --note "My set (vendored, see ./LICENSE)"
```

It emits `src/<set>/<name>.ts` per SVG (named + default export, the icon's path data inlined into a module-level `html` template literal so ordito's skeleton cache parses it once), `src/<set>/index.ts` (sorted barrel), and copies `--license` to `src/<set>/LICENSE`. Presentation attributes (`fill`, `stroke`, `stroke-width`, linecaps) are stripped from source shapes — color, stroke width and size are live options on the component instead. `npm run generate` runs the script; remember to run the repo build and tests afterwards.

## Exports

```json
{
  ".":            "dist/index.js",       // both set barrels + option types
  "./heroicons":  "dist/heroicons/index.js",
  "./ui":         "dist/ui/index.js",
  "./heroicons/*": "dist/heroicons/*.js",
  "./*":          "dist/*.js"
}
```

## Single core instance — `@orditojs/core` is a peer dependency

`@orditojs/icons` declares `@orditojs/core` as a **peer dependency** (`>=0.9.0 <0.11.0`): your app pins one core version and this package uses that exact instance. The kernel identity is load-bearing — signals and effects only interact within ONE module instance — so a second core copy fails silently: effects registered here never retrigger your app's signals.

If your package manager resolves a second copy anyway (e.g. after your app bumps core past the range), dedupe with an override and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

A runtime guard in core `console.warn`s once when a duplicate instance is detected. Range rationale: the monorepo README's "Single core instance" section (CI tests companions against the workspace core, currently 0.10.x).
