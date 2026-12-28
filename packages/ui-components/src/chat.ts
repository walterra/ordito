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
  DEFAULT_ITEM_SIZE,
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
  /**
   * Virtualization (#65): opt-in windowed rendering. When present, only
   * the visible range plus an overscan band of messages is rendered; the
   * list reconciles by `id` WITHIN the window, measures variable heights
   * per message, and keeps the streaming tail in-window while pinned.
   * When omitted, the list renders every message exactly as before —
   * virtualization changes nothing about the plain path.
   */
  readonly virtual?: MessageListVirtualOptions;
}

/**
 * The injectable measurement surface of a virtualized {@link messageList}
 * — the same viewport discipline core's `virtualKeyed()` uses: the scroll
 * offset and the viewport height are SIGNALS, so scrolling and resizing are
 * ordinary reactive inputs. Omit {@link MessageListVirtualOptions} `viewport`
 * in an app and the component wires the signals to its own scroller (`scroll`
 * events and a `ResizeObserver`); pass one (in tests, or to host the list in
 * a custom scroll container) and drive them yourself.
 */
export interface MessageListViewport {
  /** The current scroll offset in px (>= 0), as a signal. */
  readonly scrollTop: Signal<number>;
  /** The visible viewport height in px (>= 0), as a signal. */
  readonly height: Signal<number>;
  /**
   * Optional measured height in px of the message at a given index
   * (e.g. reported by a ResizeObserver the app owns). Consulted after the
   * kit's own measurement cache and before `estimateSize`.
   */
  readonly measured?: (index: number) => number | undefined;
}

/** Options for the virtualized {@link messageList} (issue #65). */
export interface MessageListVirtualOptions {
  /**
   * Estimated height in px of a message, used until (and unless) a fresh
   * measurement exists for it — the pre-measurement fallback.
   */
  readonly estimateSize: (msg: ChatMessage) => number;
  /**
   * Messages rendered beyond the visible range on each side. Default 3 —
   * the same band `virtualKeyed()` uses.
   */
  readonly overscan?: number;
  /** Injectable measurement surface; see {@link MessageListViewport}. */
  readonly viewport?: MessageListViewport;
  /**
   * Per-message height source (px). Consulted — and cached by message id
   * against the content signature — for every message in the window that
   * has no fresh measurement yet. Omitted in a real app: the component
   * then measures the rendered nodes themselves (and re-measures via
   * `ResizeObserver` when late layout — images, webfonts — corrects a
   * height). The canonical "measure on stream done" pattern: return
   * `undefined` while the tail streams and a number once it settles.
   * Re-measurement of a CHANGED message is throttled (at most every 250
   * ms per message), so a token-by-token tail never re-measures per chunk.
   */
  readonly measure?: (msg: ChatMessage) => number | undefined;
}

/** One message's rendered entry: its DOM nodes, optional owned template, and the content signature that produced them. */
interface MessageEntry {
  readonly nodes: readonly Node[];
  readonly owned?: TemplateResult;
  readonly sig: string;
}

/**
 * The entry's re-render signature (#115): `content` on the simple path,
 * the parts array's JSON on the rich path — a growing streaming tail (the
 * trailing text part) changes the signature, so reconciliation re-renders
 * exactly the messages that changed. ALSO the virtualized list's
 * measurement-cache validity key (#65): a cached height is only fresh
 * while the signature matches.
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
function renderPart(
  part: ChatMessagePart,
  msg: ChatMessage,
  renderTool: MessageListOptions["renderTool"],
): TemplateResult {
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
      if (renderTool !== undefined) {
        const produced = renderTool(part, msg);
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
function partsEntry(
  msg: ChatMessage,
  renderTool: MessageListOptions["renderTool"],
): MessageEntry {
  const parts = msg.parts ?? [];
  const template = html`<div
    class="${cls(cx("oc-chat__msg", `oc-chat__msg--${msg.role}`))}"
    data-message-id="${msg.id}"
  ><div class="${cls("oc-chat__content")}">${parts.map((part) => renderPart(part, msg, renderTool))}</div></div>`;
  return { nodes: [...template.fragment.childNodes], owned: template, sig: entrySig(msg) };
}

function defaultEntry(msg: ChatMessage, renderTool: MessageListOptions["renderTool"]): MessageEntry {
  if (msg.parts !== undefined) return partsEntry(msg, renderTool);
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

function createEntry(
  msg: ChatMessage,
  options: Pick<MessageListOptions, "render" | "renderTool">,
): MessageEntry {
  if (options.render === undefined) return defaultEntry(msg, options.renderTool);
  const produced = options.render(msg);
  return typeof produced === "string"
    ? stringEntry(msg, produced)
    : { nodes: [...produced.fragment.childNodes], owned: produced, sig: entrySig(msg) };
}

function disposeEntry(entry: MessageEntry): void {
  for (const node of entry.nodes) node.parentNode?.removeChild(node);
  entry.owned?.dispose();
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
 *
 * With {@link MessageListOptions.virtual} the same component renders
 * WINDOWED (#65): only the visible range plus an overscan band produces
 * message nodes, heights are measured per message (cached by id, keyed on
 * the content signature), scroll position is anchored across measurement
 * corrections, and the streaming tail stays in-window while pinned.
 */
export function messageList(options: MessageListOptions): ChatKitHandle {
  if (options.virtual !== undefined) return virtualMessageList(options, options.virtual);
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

  /** Reconcile the list against `msgs`, keeping per-id nodes stable. */
  function reconcile(msgs: readonly ChatMessage[]): void {
    const seen = new Set<string>();
    for (const msg of msgs) {
      seen.add(msg.id);
      const prev = entries.get(msg.id);
      if (prev !== undefined && prev.sig === entrySig(msg)) continue;
      if (prev !== undefined) disposeEntry(prev);
      entries.set(msg.id, createEntry(msg, options));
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

/* --- virtualMessageList (#65) -------------------------------------------------- */

/** The same overscan default `virtualKeyed()` uses. */
const VIRTUAL_DEFAULT_OVERSCAN = 3;

/**
 * Per-message re-measurement throttle (ms). A streaming tail changes its
 * content signature on every chunk; re-measuring its height per chunk is a
 * layout-thrash storm, so a CHANGED (stale-cache) message is re-measured
 * at most once per window. Brand-new messages measure immediately.
 */
const MEASURE_THROTTLE_MS = 250;

/**
 * The windowed {@link messageList} (#65) — `messageList()` with
 * {@link MessageListOptions.virtual} set. It composes core's
 * `virtualKeyed()` viewport discipline for chat messages:
 *
 * - **Windowed rendering.** Only the visible range of
 *   {@link MessageListViewport}, expanded by `overscan` items per side,
 *   produces message nodes. Scrolled-out messages are evicted (nodes
 *   removed, templates disposed) and re-created on return. Two
 *   window-sized spacers (`oc-chat__sizer`) bracket the window so the
 *   scroller's total height — and therefore the scrollbar — always
 *   reflects the whole conversation, not just the window.
 * - **Reconcile by id WITHIN the window.** An unchanged message (same
 *   content signature as {@link entrySig}) keeps its exact DOM nodes
 *   across window shifts and streaming growth; a changed one is
 *   re-rendered; evictions dispose.
 * - **Variable-height measurement.** Per-message heights are cached by id
 *   and only trusted while the content signature matches (the #115
 *   signature doubles as the cache validity key). `estimateSize` is the
 *   pre-measurement fallback; re-measurement of changed messages is
 *   throttled so a token-by-token tail does not re-measure per chunk.
 * - **Scroll anchoring.** The top-most visible message is the anchor. When
 *   measurements correct heights ABOVE the anchor (an image finishing,
 *   markdown re-flowing), the scroll offset is carried by the same delta —
 *   content above the viewport never jumps.
 * - **Streaming tail.** While stick-to-bottom is pinned, the window is
 *   computed from the BOTTOM (`total - height`), so the last message is
 *   permanently in-window (never evicted) and growth re-pins by growing
 *   the window, not by appending DOM. The "Jump to latest" button and the
 *   pin re-arm exactly as in the non-virtualized list.
 */
function virtualMessageList(
  options: MessageListOptions,
  virtual: MessageListVirtualOptions,
): ChatKitHandle {
  const scope = componentScope();

  const root = document.createElement("div");
  root.className = cls("oc-chat")!;
  const listEl = document.createElement("div");
  listEl.className = cls("oc-chat__list")!;
  listEl.setAttribute("role", "log");
  // Window spacers: the visible slice renders BETWEEN them, so the
  // scroller's scrollHeight is the whole (estimated+measured) total.
  const topSizer = document.createElement("div");
  topSizer.className = cls("oc-chat__sizer")!;
  const bottomSizer = document.createElement("div");
  bottomSizer.className = cls("oc-chat__sizer")!;
  const jumpBtn = document.createElement("button");
  jumpBtn.type = "button";
  jumpBtn.className = cls(cx("oc-btn", "oc-btn--ghost", "oc-chat-jump"))!;
  jumpBtn.textContent = "Jump to latest";
  listEl.appendChild(topSizer);
  listEl.appendChild(bottomSizer);
  root.appendChild(listEl);
  root.appendChild(jumpBtn);

  /** Injectable surface; undefined means "wire the signals to listEl". */
  const viewport = virtual.viewport;
  const scrollTop: Signal<number> = viewport?.scrollTop ?? signal(0);
  const viewHeight: Signal<number> = viewport?.height ?? signal(0);

  /** True while the viewport sits at the bottom of the list. */
  const pinned = signal(true);
  /** The last scroll offset this component wrote for stick-to-bottom. */
  let pinnedWrite = Number.NaN;
  /** Whole-conversation height (signal so the pin watcher can track it). */
  const totalPx = signal(0);
  /** Bumped whenever a measurement lands, re-running the window pass. */
  const measureVersion = signal(0);

  /** message id -> rendered entry (only ids inside the window). */
  const entries = new Map<string, MessageEntry>();
  /**
   * The measurement cache (#65): message id -> height + the content
   * signature it was measured under. Fresh ONLY while the signatures
   * match — a changed message falls back to `estimateSize` until the
   * throttle lets it re-measure.
   */
  const heights = new Map<string, { sig: string; height: number }>();
  /** Per-id timestamp of the last measurement attempt (throttle). */
  const measuredAt = new Map<string, number>();

  /** Scroll anchor (#65): top-most visible message id + its previous offset. */
  let anchorId: string | null = null;
  let anchorOffset: number | null = null;

  /** The latest message array + id->index map (for RO callbacks). */
  let indexById = new Map<string, number>();
  let lastMsgs: readonly ChatMessage[] = [];

  const overscan = Math.max(0, Math.trunc(virtual.overscan ?? VIRTUAL_DEFAULT_OVERSCAN));

  /** Height of a message at `index`: fresh cache > viewport.measured > estimate > default. */
  function sizeAt(msg: ChatMessage, index: number): number {
    const cached = heights.get(msg.id);
    if (
      cached !== undefined &&
      cached.sig === entrySig(msg) &&
      Number.isFinite(cached.height) &&
      cached.height > 0
    ) {
      return cached.height;
    }
    const explicit = viewport?.measured?.(index);
    if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) {
      return explicit;
    }
    const estimate = virtual.estimateSize(msg);
    if (Number.isFinite(estimate) && estimate >= 0) return estimate;
    return DEFAULT_ITEM_SIZE;
  }

  /** Cache the height under the message's CURRENT signature. Returns
   *  true when the cache actually changed (-> re-window). */
  function storeMeasurement(msg: ChatMessage, height: number): boolean {
    if (!Number.isFinite(height) || height <= 0) return false;
    const sig = entrySig(msg);
    measuredAt.set(msg.id, Date.now());
    const prev = heights.get(msg.id);
    if (prev !== undefined && prev.sig === sig && prev.height === height) return false;
    heights.set(msg.id, { sig, height });
    return true;
  }

  /** Rendered-node height (real DOM only — jsdom reports 0, correctly skipped). */
  function domHeight(entry: MessageEntry | undefined): number {
    const first = entry?.nodes[0];
    // Element check without the `Element` global (which a bare test DOM
    // may not install): nodeType 1 is an element.
    if (first !== undefined && first.nodeType === 1) {
      return (first as Element).getBoundingClientRect().height;
    }
    return 0;
  }

  /**
   * Measure one in-window message into the cache, honoring the throttle:
   * a fresh entry skips; a STALE entry (content changed since it was
   * measured) re-measures at most every {@link MEASURE_THROTTLE_MS}, so a
   * streaming tail never re-measures per chunk. The height comes from
   * `virtual.measure` (the app's "measure on stream done" seam) or, failing
   * that, from the rendered nodes.
   */
  function maybeMeasure(msg: ChatMessage, entry: MessageEntry | undefined): boolean {
    const cached = heights.get(msg.id);
    if (cached !== undefined && cached.sig === entrySig(msg)) return false;
    if (cached !== undefined && Date.now() - (measuredAt.get(msg.id) ?? 0) < MEASURE_THROTTLE_MS) {
      return false;
    }
    const produced = virtual.measure?.(msg);
    return storeMeasurement(msg, produced !== undefined ? produced : domHeight(entry));
  }

  /** Late-layout corrections (images, webfonts) re-measure through the RO. */
  const observedNodes = new WeakMap<Element, string>();
  const resizer =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((records) => {
          if (records.some((record) => record.target === listEl)) {
            viewHeight.set(listEl.clientHeight);
          }
          let changed = false;
          for (const record of records) {
            const el = record.target as Element;
            if (el === listEl) continue;
            const id = observedNodes.get(el);
            if (id === undefined) continue;
            const index = indexById.get(id);
            if (index === undefined) continue;
            const msg = lastMsgs[index];
            if (msg === undefined || msg.id !== id) continue;
            // The throttle applies here too: a streaming tail's ResizeObserver
            // fires per layout change, and heights change per token.
            const cached = heights.get(msg.id);
            if (
              cached !== undefined &&
              cached.sig === entrySig(msg) ||
              (cached !== undefined &&
                Date.now() - (measuredAt.get(msg.id) ?? 0) < MEASURE_THROTTLE_MS)
            ) {
              continue;
            }
            if (storeMeasurement(msg, el.getBoundingClientRect().height)) changed = true;
          }
          if (changed) measureVersion.update((v) => v + 1);
        })
      : undefined;

  /** One windowing pass: sizes, anchoring, window, reconcile, measure. */
  function runPass(msgs: readonly ChatMessage[]): void {
    // Re-window when measurements land (and track the viewport signals).
    void measureVersion();
    lastMsgs = msgs;
    indexById = new Map<string, number>();
    for (let i = 0; i < msgs.length; i += 1) indexById.set(msgs[i]!.id, i);

    const n = msgs.length;
    const sizes = new Array<number>(n);
    const offsets = new Array<number>(n + 1);
    offsets[0] = 0;
    for (let i = 0; i < n; i += 1) {
      sizes[i] = sizeAt(msgs[i]!, i);
      offsets[i + 1] = offsets[i]! + sizes[i]!;
    }
    const total = offsets[n]!;
    totalPx.set(total);
    const vh = Math.max(0, viewHeight());

    let top = Math.max(0, scrollTop());
    if (pinned()) {
      // Stick-to-bottom: the window is computed from the bottom, so the
      // streaming tail is IN the window before the DOM scroll catches up —
      // growth re-pins by growing the window, never by evicting the tail.
      top = Math.max(0, total - vh);
    } else if (anchorId !== null && anchorOffset !== null) {
      // Scroll anchoring: content ABOVE the anchor moved (a measurement
      // corrected an earlier message) — carry the viewport by the same
      // delta so nothing jumps above the visible range.
      const index = indexById.get(anchorId);
      if (index !== undefined) {
        const delta = offsets[index]! - anchorOffset;
        if (delta !== 0) {
          top = Math.max(0, top + delta);
          anchorOffset = offsets[index]!;
          scrollTop.set(top);
        }
      }
    }

    // Visible range scan — virtualKeyed's computeRange discipline: first
    // item overlapping [top, bottom), last item reaching the bottom.
    let start = -1;
    let end = n;
    const bottom = top + vh;
    for (let i = 0; i < n; i += 1) {
      if (start === -1 && offsets[i]! + sizes[i]! > top) start = i;
      if (start !== -1 && offsets[i + 1]! >= bottom) {
        end = i + 1;
        break;
      }
    }
    if (start === -1) {
      // Scrolled past all content (or empty): clamp to the last item.
      start = n - 1;
      end = n;
    }
    const anchorIndex = Math.min(Math.max(start, 0), Math.max(n - 1, 0));
    anchorId = n === 0 ? null : msgs[anchorIndex]!.id;
    anchorOffset = n === 0 ? null : offsets[anchorIndex]!;
    const winStart = Math.max(0, start - overscan);
    const winEnd = Math.min(n, end + overscan);

    // Evict everything outside the window: nodes out, templates disposed.
    const inWindow = new Set<string>();
    for (let i = winStart; i < winEnd; i += 1) inWindow.add(msgs[i]!.id);
    for (const [id, entry] of entries) {
      if (inWindow.has(id)) continue;
      entries.delete(id);
      if (resizer !== undefined && entry.nodes[0] !== undefined && entry.nodes[0].nodeType === 1) {
        resizer.unobserve(entry.nodes[0] as Element);
      }
      disposeEntry(entry);
    }

    // Reconcile by id WITHIN the window, in two stages: first dispose the
    // changed/absent entries and create the replacements (never while the
    // placement cursor is still walking), then place every window node.
    for (let i = winStart; i < winEnd; i += 1) {
      const msg = msgs[i]!;
      const prev = entries.get(msg.id);
      if (prev !== undefined && prev.sig === entrySig(msg)) continue;
      if (prev !== undefined) {
        if (resizer !== undefined && prev.nodes[0] !== undefined && prev.nodes[0].nodeType === 1) {
          resizer.unobserve(prev.nodes[0] as Element);
        }
        disposeEntry(prev);
      }
      const entry = createEntry(msg, options);
      entries.set(msg.id, entry);
      const first = entry.nodes[0];
      // Observing a not-yet-attached node is fine: the RO reports once it
      // is in the document and laid out (never in jsdom — no layout).
      if (resizer !== undefined && first !== undefined && first.nodeType === 1) {
        resizer.observe(first as Element);
        observedNodes.set(first as Element, msg.id);
      }
    }

    // Placement: walk the window in order; nodes already in place (the
    // survivors of a window shift or of streaming growth) are never
    // touched — identity and focus survive for free.
    let cursor: Node | null = topSizer.nextSibling;
    for (let i = winStart; i < winEnd; i += 1) {
      const entry = entries.get(msgs[i]!.id)!;
      for (const node of entry.nodes) {
        if (node !== cursor) listEl.insertBefore(node, cursor);
        cursor = node.nextSibling;
      }
    }

    // Spacers: the window renders between them, so the scroller's total
    // height is the whole conversation's (estimated + measured) height.
    topSizer.style.height = `${String(n === 0 ? 0 : offsets[Math.min(winStart, n)]!)}px`;
    bottomSizer.style.height = `${String(n === 0 ? 0 : total - offsets[Math.min(winEnd, n)]!)}px`;

    if (pinned()) {
      // Re-pin to the NEW bottom (list growth, tail growth, or a height
      // correction) — the DOM scroll follows through the scroll signal.
      pinnedWrite = Math.max(0, total - vh);
      scrollTop.set(pinnedWrite);
    }

    // Measure the window's messages (throttled per id; see maybeMeasure).
    let changed = false;
    for (let i = winStart; i < winEnd; i += 1) {
      if (maybeMeasure(msgs[i]!, entries.get(msgs[i]!.id))) changed = true;
    }
    if (changed) measureVersion.update((v) => v + 1);
  }

  scope.run(() => {
    scope.onDispose(() => {
      for (const entry of entries.values()) disposeEntry(entry);
      entries.clear();
      resizer?.disconnect();
    });

    // The jump affordance shows exactly while unpinned.
    effect(() => {
      if (pinned()) jumpBtn.setAttribute("hidden", "true");
      else jumpBtn.removeAttribute("hidden");
    });

    // The pin watcher: any scroll offset that is NOT this component's own
    // stick-to-bottom write re-arms or breaks the pin by distance from the
    // bottom (same 16px band as the non-virtualized list).
    effect(() => {
      const top = scrollTop();
      if (top === pinnedWrite) return;
      const distance = totalPx() - top - Math.max(0, viewHeight());
      pinned.set(distance <= BOTTOM_EPSILON_PX);
    });

    // The windowing pass: messages, scroll, viewport height and landed
    // measurements are all ordinary reactive inputs.
    effect(() => {
      runPass(options.messages());
    });

    if (viewport === undefined) {
      // Real-DOM wiring: the scroller's scroll events and size feed the
      // signals, and the signal drives the scroller back.
      const onScroll = (): void => {
        scrollTop.set(listEl.scrollTop);
      };
      listEl.addEventListener("scroll", onScroll);
      scope.onDispose(() => listEl.removeEventListener("scroll", onScroll));
      effect(() => {
        const t = scrollTop();
        if (listEl.scrollTop !== t) listEl.scrollTop = t;
      });
      if (resizer !== undefined) {
        resizer.observe(listEl);
        viewHeight.set(listEl.clientHeight);
      }
    }

    const onJump = (): void => {
      // Re-arm the pin; the windowing pass (which tracks `pinned`) then
      // scrolls to the new bottom.
      pinned.set(true);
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