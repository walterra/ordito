# @orditojs/ui-components

## 0.5.0

### Minor Changes

- [#184](https://github.com/walterra/ordito/pull/184) [`26596ff`](https://github.com/walterra/ordito/commit/26596ffc6f68eb1b8143a5c0d4c069b4c67d91a0) - Add host-theme integration for portals, React views, and charts, with documentation for Pi Roam and EUI/Kibana consumers.

## 0.4.1

### Patch Changes

- [#152](https://github.com/walterra/ordito/pull/152) [`8b23cbc`](https://github.com/walterra/ordito/commit/8b23cbc9c14a1d1c8cb307afc1f23d4da97a465d) - feat(forms): add `initialValues` baselines and event-driven touched tracking

  `createForm` now accepts `initialValues?: Partial<T>` for scalar, nested-object, and array fields. Initial values start clean, and `reset()` restores that baseline (or the existing empty baseline when omitted) while clearing touched, dirty, and error channels. Initialization does not run presence validation; normal edit validation and `validateAll()` apply as before. Dirty remains version-stamped, including changed-then-reverted edits.

  Field APIs expose `touch()`. Genuine DOM `input`/`change` events through core two-way bindings and `@orditojs/ui-components` `field()` text/checkbox controls mark only the bound field touched; programmatic writes, server updates, playback, and initialization do not. Input+change pairs avoid duplicate value writes, and reset invalidates stale async validation.

- [#150](https://github.com/walterra/ordito/pull/150) [`3c9e291`](https://github.com/walterra/ordito/commit/3c9e291078590eddf9d0d4137ac5bc626381f948) - fix(overlay): give overlay wrappers a z-index layer so portalled surfaces out-paint page stacking contexts (#149). Core's `overlay()` now sets a default `z-index: 1000` on its fixed wrapper — the actual stacking context, where a layer on the content cannot help — overridable with the new `zIndex` option (number or CSS value). In the kit, `popover()` layers its wrapper with a new `--oc-z-popover: 1005` variable (between `--oc-z-overlay` and `--oc-z-dropdown`, re-themeable) and `dropdown()` forwards `--oc-z-dropdown` to its wrapper, so both compose above sticky headers, sidebars, and transformed cards.

## 0.4.0

### Minor Changes

- [#144](https://github.com/walterra/ordito/pull/144) [`bc512dc`](https://github.com/walterra/ordito/commit/bc512dc795e90680dad6e6db748b2ec873f58cf8) - feat(ui-components): `field()` gains a `checkbox` field type — a boolean control two-way bound to a `createForm` field declared with `boolean()` (label wraps the control; `checked` ⇄ the field value; dirty, ranked error channel and aria wiring as every other type). Closes #124.

## 0.3.0

### Minor Changes

- [#119](https://github.com/walterra/ordito/pull/119) [`5732519`](https://github.com/walterra/ordito/commit/57325192fd98c595de6e222c4711adc43040ecd0) - feat(ui-components): chat kit rich content parts (#115) — `ChatMessage` gains an optional `parts?: ReadonlyArray<ChatMessagePart>` alongside the unchanged `content: string` simple path (parts win when present). `ChatMessagePart` is the union of `ChatTextPart` (text, inserted as text never HTML), `ChatThinkingPart` (collapsed `<details>`, `collapsed: false` opens it), `ChatImagePart` (`<img>` via attribute slots) and `ChatToolPart` (opaque `call`/`result`; the new `messageList` `renderTool` slot projects it — typically into the kit's own `toolCard()` — with a collapsed-JSON `<details>` fallback). Streaming interop: keep the live stream tail as a trailing `text` part; reconciliation's per-entry signature covers the parts array, so a growing tail re-renders just that message and stick-to-bottom keeps following. A custom `render` still overrides per message; content-only messages render exactly as before. All part types join the package barrel (and the pinned barrel-guard surface).

- [#104](https://github.com/walterra/ordito/pull/104) [`06d0b1a`](https://github.com/walterra/ordito/commit/06d0b1a2590ce5c3f0d20700bfc2e1e9d906c798) - feat(ui-components): `field()` control attribute passthrough + ref (#94) — `control` forwards `autofocus`/`name`/`maxlength`/`min`/`max`/`autocomplete`/`readonly`/`disabled` onto the rendered input/textarea (as HTML attributes; component-owned `value`/`class`/`id`/aria stay unoverridable), and `ref` hands you the control element (microtask after render, `null` on dispose) so callers can focus/measure it without DOM-query workarounds.

- [#108](https://github.com/walterra/ordito/pull/108) [`9e5699a`](https://github.com/walterra/ordito/commit/9e5699a544784174409ac238d4c638e1579da35e) - feat(popover): built-in trigger mode — caller-owned open signal + anchored overlay in a TemplateResult, keyed-list-safe per-instance anchors, dismissal on by default; anchor mode forwards the new overlay dismissal options (#93, #99)

- [#127](https://github.com/walterra/ordito/pull/127) [`d2a2ebe`](https://github.com/walterra/ordito/commit/d2a2ebe1a758f8f1c134552a23c26fea6d420925) - feat(ui-components): virtualize `messageList()` (#65) — opt-in windowed rendering via a new `virtual` option (the plain, non-virtualized list is untouched): `messageList({ messages, virtual: { estimateSize, overscan?, viewport?, measure? }, render })` renders only the visible range plus an overscan band of message nodes (two `oc-chat__sizer` spacers keep the scroller's height at the whole conversation), composes core `virtualKeyed()`'s viewport discipline for chat — an injectable `{ scrollTop, height }` signal viewport (wired to the component's own scroller when omitted), reconcile-by-`id` WITHIN the window (unchanged messages keep their nodes and focus across window shifts and streaming growth), variable-height measurement cached per message id and invalidated by the #115 content signature (`estimateSize` is the pre-measurement fallback; heights come from the rendered nodes plus a `ResizeObserver`, or from the app's `measure` seam — the canonical "measure on stream done" hook), scroll anchoring that carries the viewport when earlier messages measure taller than estimated (no content jumps above the visible range), and a permanently in-window streaming tail while stick-to-bottom is pinned (growth re-pins by growing the window, not appending DOM; re-measurement of a changed message is throttled so a token-by-token tail never re-measures per chunk). New barrel types `MessageListViewport` and `MessageListVirtualOptions` join the pinned guard surface.

### Patch Changes

- [#112](https://github.com/walterra/ordito/pull/112) [`b191daa`](https://github.com/walterra/ordito/commit/b191daa06f6df611c7b04b94668901c7df2987ab) - build: `@orditojs/core` is a `peerDependencies` entry pinned to the strict `^0.11.0` range (`workspace:^` kept in devDependencies for standalone build/test) (#103, #112). Shipped resolution metadata changes: strict installers (pnpm) now share ONE core instance with the host app instead of installing a version-pinned second copy whose effects never retrigger the host's signals. The range deliberately covers only the upcoming core minor (pre-1.0.0: no cross-minor overclaim) — when a future core minor falls out of range the CI peer-range guard (packages/core/test/peer-range-guard.test.ts) fails, forcing a deliberate re-pin instead of letting changesets escalate this package to a major bump.

## 0.2.2

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.2.1

### Patch Changes

- [#81](https://github.com/walterra/ordito/pull/81) [`823f106`](https://github.com/walterra/ordito/commit/823f1066bb707c1ec26b41f0189d2716a6ea4845) - fix: export the chat-kit handle types (ChatKitHandle, ComposerHandle, ToolStatus) from the barrel (#77)

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

## 0.2.0

### Minor Changes

- [#59](https://github.com/walterra/ordito/pull/59) [`7a54ff1`](https://github.com/walterra/ordito/commit/7a54ff1d204b5b974078afa3fb6af07fdf07bde4) - Chat kit: `messageList()` (keyed rendering, stick-to-bottom scroll that yields when the user scrolls up, jump-to-latest), `composer()` (auto-growing textarea, Enter sends / Shift+Enter newline, pending-aware), `toolCard()` (collapsible status card with caller-rendered args/result), and `streamingIndicator()` (status + cancel wired to a core `stream()`). Chat styles ship in `styles.css`.

### Patch Changes

- Updated dependencies [[`6211c6be253ab5f3a9e2f5f75baba1a020be3617`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617)]:
  - @orditojs/core@0.8.0

## 0.1.0

### Minor Changes

- [#55](https://github.com/walterra/ordito/pull/55) [`e5b05d2`](https://github.com/walterra/ordito/commit/e5b05d2f5ef757c3ccbbb0f4b179714fe94dc984) - New companion package: `@orditojs/ui-components` — a first-party component kit for ordito. Composable `html`-template components (button, modal with focus trap + portal + escape/backdrop close, overlay-anchored dropdown menu, popover, ARIA tabs, badge, a `createForm` field wrapper rendering the ranked error channel, and navbar) built on core's DOM runtime and portal/overlay primitives, plus a small hand-written CSS system: semantic `oc-*` classes themed entirely through CSS custom properties (link `@orditojs/ui-components/styles.css` or inject `uiStyles`). No styling framework, no lock-in — zero runtime dependencies beyond `@orditojs/core`. Closes #48.

### Patch Changes

- Updated dependencies [[`db3fe1ef5a6789a191b83a462fd165d8bb8acbd3`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3)]:
  - @orditojs/core@0.7.0
