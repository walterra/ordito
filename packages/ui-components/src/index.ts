/**
 * @orditojs/ui-components — a first-party component kit for ordito.
 *
 * Composable `html`-template components (button, modal, dropdown, popover,
 * tabs, badge, field, navbar) built on core's DOM runtime and its
 * portal/overlay primitives (#12), plus a small hand-written CSS system
 * (`oc-*` semantic classes themed entirely through CSS custom properties —
 * no styling framework, no lock-in, zero JS cost).
 *
 * Zero runtime dependencies beyond `@orditojs/core`.
 *
 * ## The two stylesheet entry points
 *
 * - Link the file: `import "@orditojs/ui-components/styles.css"` (or a
 *   `<link>` to it).
 * - Inject from JS: `document.head.append(Object.assign(document.createElement("style"),
 *   { textContent: uiStyles }))` — the exact same CSS as a string.
 *
 * Both are documented in the package README; `styles.css` is the single
 * source, `uiStyles` is generated from it at build time.
 *
 * ## Conventions
 *
 * - Every component takes a `class` passthrough appended after the
 *   semantic classes.
 * - Every interactive component is keyboard-complete.
 * - State-owning components (`modal`, `dropdown`) take caller-owned
 *   signals and `onClose` callbacks — the app owns the state, the kit owns
 *   the presentation and keyboard behavior.
 */

export { button, type ButtonOptions, type ButtonVariant } from "./button.ts";
export { modal, type ModalOptions } from "./modal.ts";
export { dropdown, type DropdownOptions, type DropdownItem } from "./dropdown.ts";
export {
  popover,
  type PopoverOptions,
  type PopoverAnchorOptions,
  type PopoverTriggerOptions,
  type PopoverDismissOptions,
} from "./popover.ts";
export { tabs, type TabsOptions, type Tab } from "./tabs.ts";
export { badge, type BadgeOptions, type BadgeTone } from "./badge.ts";
export {
  field,
  type FieldOptions,
  type FieldType,
  type FieldControlAttributes,
} from "./field.ts";
export { navbar, type NavbarOptions, type NavbarItem } from "./navbar.ts";
export { uiStyles } from "./styles.ts";
export { cx, cls } from "./classes.ts";
export {
  messageList,
  composer,
  toolCard,
  streamingIndicator,
  type ChatMessage,
  type ChatMessagePart,
  type ChatTextPart,
  type ChatThinkingPart,
  type ChatImagePart,
  type ChatToolPart,
  type ChatKitHandle,
  type MessageListOptions,
  type MessageListViewport,
  type MessageListVirtualOptions,
  type ComposerOptions,
  type ComposerHandle,
  type ToolStatus,
  type ToolCardOptions,
  type StreamingIndicatorOptions,
} from "./chat.ts";