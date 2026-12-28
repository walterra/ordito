# ordito — drag-and-drop kanban

A working kanban board built on [@orditojs/core](../../packages/core) that
showcases three things the framework is opinionated about:

1. **Drag primitives** — `draggable()` / `dropZone()` from core's dom layer:
   an opaque payload token registry (no serialization limits), a
   signal-driven drop highlight, and a keyboard move mode that comes free
   with every draggable.
2. **Transient-state discipline** — the only board state that exists is what
   a user can point at: which cards are in which column, in which order
   (plain signals holding id arrays). Hover highlights, the drag ghost, and
   the drop-position line never enter the reactive graph; they are plain
   `CSS transform` writes in a drag layer that touches nothing else. The
   reactive graph moves exactly once per drop.
3. **A11y honesty** — full keyboard DnD (grab / target / commit / cancel), a
   polite live region that mirrors the primitive's zone walk, and
   `aria-grabbed` — plus a README section about what that does and does not
   buy you.

Plus **virtualized columns**: every column is rendered through
`virtualKeyed()`, and the Stress column carries **1,000 cards** of which only
the visible band (~10–15, depending on viewport) exists in the DOM. Scroll it
and watch the header: the "card templates instantiated" counter is the proof
that virtualization is real. During a drag, it does not move at all — that is
the "zero re-render" claim, on screen.

## Run it

```sh
pnpm install --frozen-lockfile   # from the repo root (workspace dep on core)
pnpm run build                   # builds packages/core → dist/
node examples/kanban/server.mjs  # → http://localhost:4173  (PORT=… to change)
```

No bundler: `index.html` resolves `@orditojs/core` through an import map, and
`server.mjs` mounts `/_core/` on `packages/core/dist/` (an allowlist — the
repo root is never served). The main entry and the `/kernel` deep entry map
to the same module instances, so the reactive kernel has a single identity.

## Test it

```sh
pnpm --filter kanban-example test     # or: node --test examples/kanban/test/
```

The board module (`src/board.js`) is DOM-free — it imports only
`@orditojs/core/kernel` — so ordering, clamped insertion, the
localStorage write-through, and corrupt-storage repair are tested with plain
`node --test`, no browser. The UI layer (windowing, drag layer) is verified
in a real browser: 1,000-card column renders ~9–13 DOM cards; a simulated
pointer drag moves the indicator by exact arithmetic and re-renders nothing
until the drop.

## The interactions

**Pointer.** Drag a card onto a column. While the drag is in flight:

- a ghost card follows the pointer (`transform: translate3d(...)`, rAF-rate),
- the hovered column shows a drop line at the exact landing slot — cards are
  uniform-height (92 px), so the slot is `floor(y / CARD_HEIGHT)`, no DOM
  scanning,
- the targeted column's drop highlight is core's `dropZone` effect doing its
  one class toggle.

On drop: one `board.moveCard()` — a batch with at most three signal writes
(untouched columns are never written) — and the window updates. That is the
entire reactive cost of a move.

**Keyboard.** Every card is focusable. `Space` (or `Enter`) grabs it;
`←`/`→` (or `↑`/`↓`) walk the columns — the first arrow lands on the first
accepting column, clamped at the ends; `Enter` commits (the card is appended
to the end of the targeted column); `Space` again or `Esc` cancels. This is
core's `draggable` keyboard mode — the example adds no move semantics of its
own, only live-region announcements that *mirror* the same deterministic
walk (if the primitive's walk ever changes, the announcements drift, never
the behavior).

**Persistence.** A single `effect` over the four order signals writes the
board to `localStorage` on every change (moves are discrete events; no
debounce needed). On load, stored orders are sanitized: unknown ids and
duplicates are dropped, and any card that went missing is re-homed to its
default column — a corrupt or hand-edited value can never lose a card. The
Stress column is generated from a seeded PRNG (`mulberry32`), so its catalog
is identical on every load and persisted orders stay meaningful. **Reset
board** returns to the factory state.

## Files

| file | role |
| --- | --- |
| `src/board.js` | DOM-free board state: catalog, one signal per column, `moveCard`, persistence + repair |
| `src/app.js` | the view: `Column()` (virtualKeyed + dropZone), cards (`draggable`), the transform-only drag layer, the keyboard announcer |
| `src/style.css` | styling; `.card` height is the shared contract with `CARD_HEIGHT` in board.js |
| `server.mjs` | zero-dependency static server (`/_core` allowlist → `packages/core/dist`) |
| `test/board.test.mjs` | `node --test` suite for the state layer |

## A11y honesty: what the keyboard mode does and does not give you

What you get, for free and for real:

- every card is a tab stop (`tabindex="0"`), grabs with `Space`/`Enter`,
  and is marked `aria-grabbed="true"` while grabbed;
- the target column is highlighted with the same signal-driven class a
  pointer hover gets, so sighted and keyboard users see one truth;
- commit runs the zone's real `onDrop` — keyboard and pointer produce the
  same state operation, not a parallel code path;
- nested focusables (a button inside a card) keep their own keys — a keydown
  bubbling from a child never steers a grab.

What you should know:

- **`aria-grabbed` is a deprecated ARIA 1.1 pattern.** Screen-reader support
  is patchy. The live-region announcements in this example are the honest
  fallback — but note they *mirror* the primitive's zone walk in app code
  (documented at `makeKeyObserver` in `src/app.js`), so they are a demo
  convention, not a standard.
- **A keyboard commit always appends to the end of the target column.** The
  primitive walks columns, not card slots; picking an exact position inside a
  column with the keyboard would need per-card drop zones (which would also
  hijack the arrow walk — one highlight per keypress across ~1,000 zones).
  The pointer path gets exact positions; the keyboard path stays column-
  granular. That trade is stated rather than papered over.
- **Virtualization and focus**: `virtualKeyed` keeps DOM identity for items
  that stay visible, so focus survives window shifts inside the band — but a
  focused card that scrolls far enough out is disposed (along with its
  listeners, via the `ref` cleanup). A focus-management layer (moving focus
  to a survivor) would be app work; this example does not fake it.
- Announcements are terse by design; a production board would debounce and
  coalesce them.

## Attribution

No third-party data, fonts, or assets: the 1,000 Stress cards are generated
procedurally from a seeded PRNG in `src/board.js`, and styling uses the
system font stack. The drag-and-drop interaction patterns (grab / arrow-target
/ commit / cancel) follow the widely-used ARIA authoring-practices keyboard
model for drag-and-drop — the implementation itself is core's `draggable` /
`dropZone`.