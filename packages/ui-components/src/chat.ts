/**
 * `chat.ts` — the chat/assistant kit (issue #56): `messageList`,
 * `composer`, `toolCard` and `streamingIndicator`, composed around the
 * core {@link Stream} primitive (kernel `stream()`).
 *
 * All four return the kit's handle shape — the rendered
 * {@link TemplateResult} plus a `dispose()` that tears down everything
 * the component owns (effects, listeners, nested templates). They stick
 * to the kit's conventions: `oc-*` semantic classes, `--oc-*` custom
 * properties for theming, and zero dependencies beyond `@orditojs/core`.
 *
 * ```ts
 * import { stream } from "@orditojs/core";
 * import { composer, messageList, streamingIndicator } from "@orditojs/ui-components";
 *
 * const s = stream();
 * const list = messageList({ messages });
 * const box = composer({ onSend: (text) => s.send("/chat", { body: text }) });
 * const live = streamingIndicator({ stream: s, onCancel: () => s.abort() });
 * ```
 */
import {
  computed,
  effect,
  html,
  signal,
  type Computed,
  type Signal,
  type Stream,
  type TemplateResult,
} from "@orditojs/core";
import { cls, cx } from "./classes.ts";
import { componentScope, composite } from "./composite.ts";

/** One chat message: a stable id, a role, and its text content. */
export interface ChatMessage {
  /** Stable identity used for list reconciliation (`keyed`-style reuse). */
  readonly id: string;
  /** Who wrote it; drives the `oc-chat__msg--{role}` alignment class. */
  readonly role: "user" | "assistant";
  /** The message text (default render inserts it as text, never HTML). */
  readonly content: string;
  /**
   * Rich content parts (#115): the multi-part model (text interleaved with
   * thinking blocks, images and tool call/result blocks). Wins over
   * `content` when present — {@link messageList}'s default render switches
   * to the parts renderer, `content` becomes the plain-text fallback for
   * consumers that project it themselves. Omitted on the simple path:
   * content-only messages render exactly as before.
   *
   * Streaming interop: keep the LIVE stream tail as a trailing `text` part
   * and rebuild the array per update — reconciliation notices the change
   * through the parts signature, and an unchanged prefix keeps nothing else
   * moving (the entry re-renders as a whole, like any changed message).
   */
  readonly parts?: ReadonlyArray<ChatMessagePart>;
}

/* --- content parts (#115) ---------------------------------------------------- */

/** A plain text run: the default render inserts it as text, never HTML. */
export interface ChatTextPart {
  readonly kind: "text";
  readonly text: string;
}

/**
 * A reasoning/thinking block. The default render shows it in a collapsed
 * `<details>`; `collapsed: false` renders it expanded (`open`).
 */
export interface ChatThinkingPart {
  readonly kind: "thinking";
  readonly text: string;
  /** Default `true` (collapsed). Set `false` to render `<details open>`.
   */
  readonly collapsed?: boolean;
}

/** An image block: rendered as `<img src alt>` (the default render sets both
   through attribute slots — no HTML interpolation). */
export interface ChatImagePart {
  readonly kind: "image";
  readonly src: string;
  readonly alt?: string;
}

/**
 * A tool invocation with its (optional) result. `call` and `result` are
 * opaque to the kit — the app's {@link MessageListOptions.renderTool} slot
 * projects them (typically into the kit's own {@link toolCard}). The
 * default render (no slot) shows a collapsed `<details>` with pretty-
 * printed JSON payloads.
 */
export interface ChatToolPart {
  readonly kind: "tool";
  readonly call: unknown;
  readonly result?: unknown;
}

/** One rich content part of a {@link ChatMessage} (#115). */
export type ChatMessagePart = ChatTextPart | ChatThinkingPart | ChatImagePart | ChatToolPart;

/** A chat-kit component: the rendered template plus full teardown. */
export interface ChatKitHandle {
  /** The rendered tree (mount like any {@link TemplateResult}). */
  readonly result: TemplateResult;
  /**
   * Tear everything down: effects, listeners, nested templates and the
   * component scope. Idempotent. `result.dispose()` performs the same
   * teardown through the composite result, so either entry point is safe.
   */
  dispose(): void;
}

/* --- messageList ------------------------------------------------------------ */

/**
 * Pixels of "close enough to the bottom" that still count as pinned.
 * Sub-pixel rounding and momentum endpoints land inside this band.
 */
const BOTTOM_EPSILON_PX = 16;

/** Options for {@link messageList}. */
export interface MessageListOptions {
  /** Reactive source of messages; any signal/computed of an array. */
  readonly messages: Computed<ReadonlyArray<ChatMessage>>;
  /**
   * Render one message. Return a {@link TemplateResult} to use it as the
   * message node verbatim, or a string to render it as the message text
   * inside the default wrapper. Defaults to rendering `content` as text
   * (or, when `msg.parts` is present, the parts renderer — see
   * {@link ChatMessage.parts}).
   */
  readonly render?: (msg: ChatMessage) => TemplateResult | string;
  /**
   * Tool-part slot (#115): projects one {@link ChatToolPart} during the
   * default parts render — typically feeding the kit's {@link toolCard}
   * (return its `result`). Return a {@link TemplateResult} to use it
   * verbatim, or a string to render it as the tool payload text. When
   * omitted, tool parts fall back to a collapsed `<details>` with
   * pretty-printed JSON of `call`/`result`. Only consulted by the DEFAULT
   * render: a custom {@link MessageListOptions.render} bypasses it.
   */
  readonly renderTool?: (part: ChatToolPart, msg: ChatMessage) => TemplateResult | string;
}

/** One message's rendered entry: its DOM nodes, optional owned template, and the content signature that produced them. */
interface MessageEntry {
  readonly nodes: readonly Node[];
  readonly owned?: TemplateResult;
  readonly sig: string;
}

/**
 * A scrolling conversation log with stick-to-bottom.
 *
 * While the user is at the bottom, every change to `messages` — a new
 * message OR the last message's text growing (the streaming case) —
 * re-pins the list to its new bottom. A scroll listener re-arms the pin
 * whenever the user returns to the bottom band (within 16px). Scrolled
 * up, the list stops following and the "Jump to latest" button
 * (`oc-chat-jump`) appears; clicking it re-pins and scrolls to the
 * bottom. Messages reconcile by `id`: unchanged messages keep their
 * nodes, changed ones are re-rendered, and leaving ones are disposed.
 */
export function messageList(options: MessageListOptions): ChatKitHandle {
  const scope = componentScope();

  const root = document.createElement("div");
  root.className = cls("oc-chat")!;
  const listEl = document.createElement("div");
  listEl.className = cls("oc-chat__list")!;
  listEl.setAttribute("role", "log");
  const jumpBtn = document.createElement("button");
  jumpBtn.type = "button";
  jumpBtn.className = cls(cx("oc-btn", "oc-btn--ghost", "oc-chat-jump"))!;
  jumpBtn.textContent = "Jump to latest";
  root.appendChild(listEl);
  root.appendChild(jumpBtn);

  /** True while the viewport sits at the bottom of the list. */
  const pinned: Signal<boolean> = signal(true);
  /** message id -> its rendered entry. */
  const entries = new Map<string, MessageEntry>();

  /**
   * The entry's re-render signature (#115): `content` on the simple path,
   * the parts array's JSON on the rich path — a growing streaming tail
   * (the trailing text part) changes the signature, so reconciliation
   * re-renders exactly the messages that changed.
   */
  function entrySig(msg: ChatMessage): string {
    if (msg.parts === undefined) return msg.content;
    try {
      return JSON.stringify(msg.parts) ?? msg.content;
    } catch {
      // Cyclic (or otherwise unserializable) payloads: fall back to a
      // shape signature — content plus the part count — so list changes
      // still reconcile.
      return `${msg.content}\u0000${String(msg.parts.length)}`;
    }
  }

  /** Render one part for the default parts renderer (#115). */
  function renderPart(part: ChatMessagePart, msg: ChatMessage): TemplateResult {
    switch (part.kind) {
      case "text":
        return html`<span class="${cls("oc-chat__text")}">${part.text}</span>`;
      case "thinking":
        return html`<details
          class="${cls("oc-chat__thinking")}"
          open="${part.collapsed === false ? "true" : undefined}"
        ><summary class="${cls("oc-chat__thinking-label")}">Thinking</summary>${part.text}</details>`;
      case "image":
        return html`<img
          class="${cls("oc-chat__image")}"
          src="${part.src}"
          alt="${part.alt}"
        />`;
      case "tool": {
        const slot = options.renderTool;
        if (slot !== undefined) {
          const produced = slot(part, msg);
          return typeof produced === "string"
            ? html`<div class="${cls("oc-chat__tool")}">${produced}</div>`
            : produced;
        }
        // Default fallback: a collapsed card with the JSON payloads —
        // the kit's toolCard() needs a name/status the kit cannot know.
        return html`<details class="${cls("oc-chat__tool")}"><summary class="${cls("oc-chat__tool-label")}">Tool</summary><pre class="${cls("oc-chat__tool-payload")}">${jsonText(part.call)}</pre>${
          part.result !== undefined
            ? html`<pre class="${cls("oc-chat__tool-payload")}">${jsonText(part.result)}</pre>`
            : ""
        }</details>`;
      }
    }
  }

  /** The default entry for a parts-bearing message (#115). */
  function partsEntry(msg: ChatMessage): MessageEntry {
    const parts = msg.parts ?? [];
    const template = html`<div
      class="${cls(cx("oc-chat__msg", `oc-chat__msg--${msg.role}`))}"
      data-message-id="${msg.id}"
    ><div class="${cls("oc-chat__content")}">${parts.map((part) => renderPart(part, msg))}</div></div>`;
    return { nodes: [...template.fragment.childNodes], owned: template, sig: entrySig(msg) };
  }

  function defaultEntry(msg: ChatMessage): MessageEntry {
    if (msg.parts !== undefined) return partsEntry(msg);
    const template = html`<div
      class="${cls(cx("oc-chat__msg", `oc-chat__msg--${msg.role}`))}"
      data-message-id="${msg.id}"
    ><div class="${cls("oc-chat__content")}">${msg.content}</div></div>`;
    return { nodes: [...template.fragment.childNodes], owned: template, sig: entrySig(msg) };
  }

  function stringEntry(msg: ChatMessage, text: string): MessageEntry {
    const wrapper = document.createElement("div");
    wrapper.className = cls(cx("oc-chat__msg", `oc-chat__msg--${msg.role}`))!;
    wrapper.setAttribute("data-message-id", msg.id);
    const content = document.createElement("div");
    content.className = "oc-chat__content";
    content.textContent = text;
    wrapper.appendChild(content);
    return { nodes: [wrapper], sig: entrySig(msg) };
  }

  function createEntry(msg: ChatMessage): MessageEntry {
    if (options.render === undefined) return defaultEntry(msg);
    const produced = options.render(msg);
    return typeof produced === "string"
      ? stringEntry(msg, produced)
      : { nodes: [...produced.fragment.childNodes], owned: produced, sig: entrySig(msg) };
  }

  function disposeEntry(entry: MessageEntry): void {
    for (const node of entry.nodes) node.parentNode?.removeChild(node);
    entry.owned?.dispose();
  }

  /** Reconcile the list against `msgs`, keeping per-id nodes stable. */
  function reconcile(msgs: readonly ChatMessage[]): void {
    const seen = new Set<string>();
    for (const msg of msgs) {
      seen.add(msg.id);
      const prev = entries.get(msg.id);
      if (prev !== undefined && prev.sig === entrySig(msg)) continue;
      if (prev !== undefined) disposeEntry(prev);
      entries.set(msg.id, createEntry(msg));
    }
    for (const [id, entry] of [...entries]) {
      if (seen.has(id)) continue;
      entries.delete(id);
      disposeEntry(entry);
    }
    // Order pass: walk the messages and move each entry's nodes into place.
    let next: Node | null = listEl.firstChild;
    for (const msg of msgs) {
      const entry = entries.get(msg.id);
      if (entry === undefined) continue;
      for (const node of entry.nodes) {
        if (node !== next) listEl.insertBefore(node, next);
        next = node.nextSibling;
      }
    }
  }

  scope.run(() => {
    scope.onDispose(() => {
      for (const entry of entries.values()) disposeEntry(entry);
      entries.clear();
    });

    // The jump affordance shows exactly while unpinned.
    effect(() => {
      if (pinned()) jumpBtn.setAttribute("hidden", "true");
      else jumpBtn.removeAttribute("hidden");
    });

    // The follow effect: reconcile, then pin to the new bottom while
    // pinned. Reading `messages` re-runs it on BOTH list growth and the
    // last message's content extending.
    effect(() => {
      reconcile(options.messages());
      if (pinned.peek()) listEl.scrollTop = listEl.scrollHeight;
    });

    // Any real scroll re-arms or breaks the pin based on distance.
    const onScroll = (): void => {
      const distance = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      pinned.set(distance <= BOTTOM_EPSILON_PX);
    };
    listEl.addEventListener("scroll", onScroll);
    scope.onDispose(() => listEl.removeEventListener("scroll", onScroll));

    const onJump = (): void => {
      pinned.set(true);
      listEl.scrollTop = listEl.scrollHeight;
    };
    jumpBtn.addEventListener("click", onJump);
    scope.onDispose(() => jumpBtn.removeEventListener("click", onJump));
  });

  const fragment = document.createDocumentFragment();
  fragment.appendChild(root);
  const result = composite({ fragment, dispose: () => scope.dispose() }, scope);
  return { result, dispose: () => scope.dispose() };
}

/* --- composer ---------------------------------------------------------------- */

/** Options for {@link composer}. */
export interface ComposerOptions {
  /** Called with the TRIMMED text on every send (Enter, or the send button). */
  readonly onSend: (text: string) => void | Promise<void>;
  /** While true, the composer disables sending (streaming in progress). */
  readonly pending?: Computed<boolean>;
  /** Textarea placeholder. */
  readonly placeholder?: string;
  /**
   * Attachment slot: receives the textarea's parent element (the
   * `.oc-composer` container) so the app can append file chips, buttons
   * or drop-target markup into the composer row.
   */
  readonly slot?: (node: HTMLElement) => void;
}

/** The {@link composer} handle: result, the reactive draft value, teardown. */
export interface ComposerHandle {
  readonly result: TemplateResult;
  /** Reactive draft text (tracks every keystroke and the post-send reset). */
  readonly value: Computed<string>;
  dispose(): void;
}

/**
 * The message input row: an auto-growing textarea, a send button, and an
 * attachment slot.
 *
 * Enter sends the trimmed value (and clears the draft); Shift+Enter
 * inserts a newline. While `pending` is true — or the trimmed draft is
 * empty — Enter is ignored and the send button carries the real
 * `disabled` attribute. The textarea grows with its content and resets
 * after each send.
 */
export function composer(options: ComposerOptions): ComposerHandle {
  const scope = componentScope();
  const pending = options.pending ?? computed<boolean>(() => false);
  const text = signal("");

  const canSend = computed(() => !pending() && text().trim() !== "");
  const sendDisabled = computed(() => (canSend() ? undefined : "true"));

  let root!: TemplateResult;

  scope.run(() => {
    const submit = (): void => {
      if (pending.peek()) return;
      const trimmed = text().trim();
      if (trimmed === "") return;
      text.set("");
      void Promise.resolve(options.onSend(trimmed));
    };

    const onKeydown = (event: KeyboardEvent): void => {
      // Enter sends; Shift+Enter is the newline (left to the textarea).
      if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      submit();
    };

    root = html`<div class="${cls("oc-composer")}">
      <textarea
        class="${cls("oc-composer__input")}"
        rows="1"
        placeholder="${options.placeholder ?? ""}"
        aria-label="Message"
        value="${text}"
        onkeydown=${onKeydown}
      ></textarea>
      <button
        type="button"
        class="${cls(cx("oc-btn", "oc-btn--primary", "oc-composer__send"))}"
        disabled="${sendDisabled}"
        aria-disabled="${sendDisabled}"
        onclick=${submit}
      >Send</button>
    </div>`;

    const textareaEl = root.fragment.querySelector<HTMLTextAreaElement>("textarea");
    if (textareaEl !== null) {
      // Auto-grow: height follows scrollHeight, re-measured on every draft
      // change (including the post-send reset).
      effect(() => {
        void text();
        textareaEl.style.height = "auto";
        textareaEl.style.height = `${String(textareaEl.scrollHeight)}px`;
      });
    }

    options.slot?.(root.fragment.querySelector<HTMLElement>(".oc-composer")!);
  });

  const result = composite(root, scope);
  return { result, value: computed(() => text()), dispose: () => scope.dispose() };
}

/* --- toolCard ---------------------------------------------------------------- */

/** The lifecycle states a tool invocation passes through. */
export type ToolStatus = "running" | "done" | "errored";

/** Visible badge text per status. */
const TOOL_STATUS_LABEL: Record<ToolStatus, string> = {
  running: "Running",
  done: "Done",
  errored: "Error",
};

/** Monotonic id source — SSR-safe (no document access at module level). */
let toolCardSeq = 0;

/** Options for {@link toolCard}. */
export interface ToolCardOptions {
  /** The tool name, shown on the toggle button. */
  readonly name: string;
  /** Reactive status; drives the badge class and text. */
  readonly status: Computed<ToolStatus>;
  /** Custom arguments renderer; defaults to pretty-printed JSON text. */
  readonly renderArguments?: (args: unknown) => TemplateResult | string;
  /** Custom result renderer; defaults to pretty-printed JSON text. */
  readonly renderResult?: (result: unknown) => TemplateResult | string;
  /** The tool arguments (section omitted when undefined). */
  readonly args?: unknown;
  /** The tool result (section omitted when undefined). */
  readonly result?: unknown;
}

/** Default payload renderer: pretty-printed JSON as text. */
function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

/**
 * A collapsible card for one tool invocation: a toggle button carrying
 * the tool name, a status badge driven by `status`
 * (`oc-tool__badge--running|done|errored`), and a body with
 * Arguments/Result sections. The sections default to pretty-printed JSON
 * text and accept {@link ToolCardOptions.renderArguments} /
 * {@link ToolCardOptions.renderResult} overrides.
 */
export function toolCard(options: ToolCardOptions): ChatKitHandle {
  const open = signal(true);
  const id = `oc-tool-${(toolCardSeq += 1)}`;
  const bodyId = `${id}-body`;

  const expanded = computed(() => (open() ? "true" : "false"));
  // NB: the html runtime strips falsy attribute values — the collapsed
  // state must interpolate a truthy string ("true"), never "".
  const hidden = computed(() => (open() ? undefined : "true"));
  const chevron = computed(() => (open() ? "▾" : "▸"));
  const badgeClass = computed(() => cls(cx("oc-tool__badge", `oc-tool__badge--${options.status()}`)));
  const badgeText = computed(() => TOOL_STATUS_LABEL[options.status()]);

  const argsNode =
    options.args !== undefined
      ? html`<div class="${cls("oc-tool__section")}">
          <span class="${cls("oc-tool__label")}">Arguments</span>
          <pre class="${cls("oc-tool__payload")}">${(options.renderArguments ?? jsonText)(options.args)}</pre>
        </div>`
      : "";
  const resultNode =
    options.result !== undefined
      ? html`<div class="${cls("oc-tool__section")}">
          <span class="${cls("oc-tool__label")}">Result</span>
          <pre class="${cls("oc-tool__payload")}">${(options.renderResult ?? jsonText)(options.result)}</pre>
        </div>`
      : "";

  const result = html`<div class="${cls("oc-tool")}">
    <div class="${cls("oc-tool__header")}">
      <button
        type="button"
        class="${cls(cx("oc-btn", "oc-btn--ghost", "oc-tool__toggle"))}"
        aria-expanded="${expanded}"
        aria-controls="${bodyId}"
        onclick=${() => open.update((value) => !value)}
      >
        <span class="${cls("oc-tool__name")}">${options.name}</span>
        <span class="${cls("oc-tool__chevron")}" aria-hidden="true">${chevron}</span>
      </button>
      <span class="${badgeClass}">${badgeText}</span>
    </div>
    <div class="${cls("oc-tool__body")}" id="${bodyId}" hidden="${hidden}">${argsNode}${resultNode}</div>
  </div>`;

  return { result, dispose: () => result.dispose() };
}

/* --- streamingIndicator ------------------------------------------------------ */

/** Options for {@link streamingIndicator}. */
export interface StreamingIndicatorOptions {
  /** The live stream (core `stream()`); status drives the display. */
  readonly stream: Stream;
  /** Called by the Cancel button while the stream is pending/streaming. */
  readonly onCancel: () => void;
}

/**
 * The streaming affordance: "Thinking…" while the request is pending,
 * "Responding…" while tokens flow, and nothing once the stream is done
 * (or errored — the error itself belongs to the caller's error surface).
 * A Cancel button (`.oc-stream__cancel`) shows while pending/streaming and
 * calls {@link StreamingIndicatorOptions.onCancel} — typically
 * `stream.abort()`.
 */
export function streamingIndicator(options: StreamingIndicatorOptions): ChatKitHandle {
  const label = computed(() => {
    switch (options.stream.status()) {
      case "pending":
        return "Thinking…";
      case "streaming":
        return "Responding…";
      default:
        return "";
    }
  });
  const busy = computed(() => {
    const status = options.stream.status();
    return status === "pending" || status === "streaming";
  });
  const hidden = computed(() => (busy() ? undefined : "true"));

  const result = html`<div
    class="${cls("oc-stream")}"
    role="status"
    aria-live="polite"
    hidden="${hidden}"
  >
    <span class="${cls("oc-stream__dot")}" aria-hidden="true"></span>
    <span class="${cls("oc-stream__label")}">${label}</span>
    <button
      type="button"
      class="${cls(cx("oc-btn", "oc-btn--ghost", "oc-stream__cancel"))}"
      onclick=${() => options.onCancel()}
    >Cancel</button>
  </div>`;

  return { result, dispose: () => result.dispose() };
}