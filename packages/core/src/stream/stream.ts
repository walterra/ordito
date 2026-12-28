/**
 * ordito stream — an append-only streaming text buffer with a ResourceState-
 * shaped status channel, for chat/assistant UIs (issue #56 §1).
 *
 * Chat is append-only token streaming: chunks arrive over time and the UI
 * grows a message. That fits neither `resource()` (settle-once) nor a plain
 * signal written per token (one re-render per token — the classic perf trap).
 * `stream()` gives you:
 *
 * - `text` — a computed append-only buffer; chunks batch through the kernel
 *   scheduler, so N chunks landing in one microtask cost ONE reactive read,
 *   not N (markdown re-parse per token stays out of the hot path);
 * - `status` / `error` — the ResourceState vocabulary
 *   (`idle → pending → streaming → done | errored`), so the existing status
 *   UI patterns apply unchanged;
 * - `send()` — fetch → body reader → text, with abort support;
 * - scope integration — created inside an `effectScope()`, disposed with it.
 *
 * ## Injectable fetch
 *
 * The request goes through `globalThis.fetch` by default; tests (or apps
 * wrapping fetch) inject their own via {@link StreamOptions.fetchImpl}.
 *
 * ## transform
 *
 * `send(url, { transform })` maps each raw text chunk before it is appended
 * — strip an SSE `data:` prefix, unwrap a JSON delta, etc.:
 *
 * ```ts
 * // OpenAI-style chunked SSE: `data: {"choices":[{"delta":{"content":"Hi"}}]}`
 * const s = stream();
 * await s.send("/v1/chat", {
 *   method: "POST",
 *   body: JSON.stringify({ prompt }),
 *   transform: (chunk) =>
 *     chunk
 *       .split("\n")
 *       .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
 *       .map((line) => JSON.parse(line.slice(6)).choices[0].delta.content ?? "")
 *       .join(""),
 * });
 * ```
 *
 * For long-lived event feeds with named events, use `eventStream()`
 * (sse.ts) instead — this is the common case of "one growing text".
 *
 * ## Per-message segmentation (issue #97)
 *
 * Agent runs emit several assistant messages per turn (text → tool calls →
 * results → final text). `stream()` keeps the WHOLE TURN in `text` — that
 * accumulation is never reset — and layers per-message views on top of the
 * same buffer:
 *
 * - `tail` — the live text of the message currently streaming: everything
 *   appended since the last `mark()` / `discard()`;
 * - `segments` — the committed messages so far (oldest first), each a
 *   snapshot string;
 * - `mark()` — commit the current tail as a segment (call it when the
 *   transport signals a message boundary, e.g. a `message_end` event);
 * - `discard()` — drop the current tail WITHOUT committing it: an aborted
 *   partial message disappears from the per-message views but stays in
 *   `text`.
 *
 * ```ts
 * const s = stream();
 * // message 1 streams into tail, then its boundary arrives:
 * s.mark();     // segments: ["Hello "]   — tail resets to ""
 * // message 2 is a tool call: no text ever streams, so its boundary
 * // commits nothing — empty tails never become segments:
 * s.mark();     // segments unchanged
 * // message 3 streams, then the request is aborted mid-message:
 * s.discard();  // tail: ""              — partial hidden, `text` intact
 * ```
 *
 * Mid-stream safety: `mark()` / `discard()` drain the pending chunk queue
 * first, so they never observe a half-flushed buffer and never leave chunks
 * stranded on the wrong side of a boundary. All boundary writes happen in
 * one `batch()`, and draining the queue at `mark()` time REPLACES the
 * scheduled flush rather than adding to it — N chunks in a microtask still
 * cost exactly one `text` recompute (the streaming-markdown wake discipline
 * is unaffected).
 *
 * ## Abort semantics
 *
 * `abort()` aborts the in-flight request; status goes to `done` (NOT
 * `errored`), `error` stays clear, and `text` keeps everything that arrived.
 * Idempotent, safe mid-stream, and called automatically when the stream is
 * disposed or superseded by a newer `send()`.
 *
 * ## Conversation state recipe (issue #56 §5)
 *
 * A full chat surface composes the existing primitives around `stream()` —
 * no new machinery needed:
 *
 * 1. **Sessions** are a keyed `resource()` list:
 *    `resource((signal) => api("/sessions", { signal }), { key: resourceKey("chat", "sessions") })`.
 * 2. **Threads are keyed by id**: one `resource()` per `resourceKey("chat", "thread", sessionId)`
 *    holds the loaded messages; a `stream()` buffer per active thread, each
 *    created inside that thread's `effectScope()` so route changes dispose them.
 * 3. **Optimistic append**: the user's message goes in immediately with
 *    `updateResource(threadKey, (msgs) => [...msgs, optimistic])`, then
 *    `stream.send()` grows the assistant reply through `text`. When the
 *    stream ends `errored` (or a `mutation()` wrapping it fails), write the
 *    thread key again to roll the optimistic message back (#13 machinery);
 *    the rollback is just another keyed write, so stale renders self-heal.
 * 4. **History pagination**: older pages fetch under
 *    `resourceKey("chat", "thread", sessionId, "page", n)`; enumerate loaded
 *    pages with `listResourceKeys(["chat", "thread", sessionId, "page"])`
 *    (#14 prefix keys), newest page first, and prepend on scroll-up.
 */

import { getAsyncContext, runWithContext } from "../kernel/async-context.ts";
import { computed, signal, type Computed, type Signal } from "../kernel/signal.ts";
import { batch, schedule } from "../kernel/scheduler.ts";
import { getCurrentScope } from "../kernel/scope.ts";

/** Lifecycle of a streaming buffer — ResourceState's vocabulary, streamed. */
export type StreamStatus = "idle" | "pending" | "streaming" | "done" | "errored";

/** Options for {@link stream} — the test/transport seam. */
export interface StreamOptions {
  /** Injectable fetch (default `globalThis.fetch`), for tests or wrapped clients. */
  fetchImpl?: typeof fetch | undefined;
}

/** An append-only streaming text buffer. */
export interface Stream {
  /** Append-only text so far (computed — batched by the kernel scheduler). */
  readonly text: Computed<string>;
  /** Lifecycle status. */
  readonly status: Computed<StreamStatus>;
  /** Last error; undefined unless `status` is `"errored"`. */
  readonly error: Computed<unknown>;
  /**
   * Start/continue a request; appends transformed chunks into `text`.
   * Resolves when the stream reaches `done` or `errored` — it never rejects
   * (failures land on the `error` channel, like `resource()`). `transform`
   * maps each raw chunk before it is appended (see the module docs for the
   * OpenAI-style `data: {...}` pattern). Chunks are decoded and processed
   * under the async context active at `send()` time. Any request already in
   * flight is aborted first.
   */
  send(input: string | Request, init?: RequestInit & { transform?: (chunk: string) => string }): Promise<void>;
  /** Abort the in-flight request (status → done; text keeps what arrived). Idempotent; safe mid-stream. */
  abort(): void;
  /** Append external chunks (tests, custom transports, local echo). Batched through the scheduler. */
  push(chunk: string): void;
  /**
   * Committed per-message segments (oldest first), produced by `mark()`.
   * Each entry is an immutable snapshot; `text` still holds the whole turn.
   */
  readonly segments: Computed<readonly string[]>;
  /**
   * The live text of the message currently streaming: everything appended
   * since the last `mark()` / `discard()`. Resets to "" on each boundary.
   */
  readonly tail: Computed<string>;
  /**
   * Commit the current tail as a segment (call at a message boundary). An
   * empty tail commits nothing — messages that carry no text (e.g. tool
   * calls) leave `segments` unchanged. Drains pending chunks first, so no
   * text can land on the wrong side of the boundary; the drain replaces the
   * scheduled flush, so chunk batching (one wake per flush) is preserved.
   */
  mark(): void;
  /**
   * Drop the current tail WITHOUT committing it — hide an aborted partial
   * message from the per-message views. The discarded text remains in
   * `text` (the full-turn accumulation). Same drain/batch guarantees as
   * {@link Stream.mark}.
   */
  discard(): void;
  /** Dispose everything (scope-owned; idempotent): aborts inflight requests, drops pending chunks, ignores later writes. */
  dispose(): void;
}

/**
 * Create an append-only streaming text buffer modeled on ResourceState's
 * status vocabulary. `send()` wires fetch → body reader → `push` with abort
 * support; `transform` maps raw chunks (e.g. strip an SSE prefix, unwrap
 * JSON deltas). Created inside an `effectScope()`, it disposes with it.
 */
export function stream(options?: StreamOptions): Stream {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  const textSignal: Signal<string> = signal("");
  const statusSignal: Signal<StreamStatus> = signal("idle");
  const errorSignal: Signal<unknown> = signal(undefined);
  // Per-message segmentation state (issue #97). `markOffset` is the index in
  // the buffer where the current (uncommitted) tail starts; `segments` holds
  // the committed snapshots. Both are only written from mark()/discard().
  const segmentsSignal: Signal<readonly string[]> = signal([]);
  const markOffset: Signal<number> = signal(0);

  let disposed = false;
  let controller: AbortController | undefined;
  // True between send() start and its settle (done/errored).
  let inflight = false;

  // Chunk batching: chunks queue until one scheduler job flushes them as a
  // single write, so N chunks in a microtask = ONE reactive read (one text
  // recompute downstream), never one per token.
  let pendingChunks: string[] = [];
  let flushScheduled = false;

  function scheduleFlush(): void {
    if (flushScheduled) return;
    flushScheduled = true;
    schedule(() => {
      flushScheduled = false;
      if (disposed) {
        pendingChunks = [];
        return;
      }
      const joined = pendingChunks.join("");
      pendingChunks = [];
      if (joined !== "") batch(() => textSignal.update((prev) => prev + joined));
    });
  }

  function setStatus(next: StreamStatus): void {
    if (!disposed) statusSignal.set(next);
  }

  function fail(error: unknown): void {
    inflight = false;
    if (disposed) return;
    errorSignal.set(error);
    statusSignal.set("errored");
  }

  function push(chunk: string): void {
    if (disposed || chunk === "") return;
    pendingChunks.push(chunk);
    scheduleFlush();
  }

  /**
   * Drain the pending chunk queue into `textSignal` right now, wrapped in the
   * caller's batch. The scheduled flush job may still run afterwards, but it
   * finds an empty queue and writes nothing — draining REPLACES the pending
   * flush rather than adding a wake.
   */
  function drainNow(): void {
    if (pendingChunks.length === 0) return;
    const joined = pendingChunks.join("");
    pendingChunks = [];
    if (joined !== "") textSignal.update((prev) => prev + joined);
  }

  function mark(): void {
    if (disposed) return;
    batch(() => {
      drainNow();
      const current = textSignal.peek();
      const start = markOffset.peek();
      if (current.length <= start) return; // empty tail commits nothing
      const tail = current.slice(start);
      segmentsSignal.update((prev) => [...prev, tail]);
      markOffset.set(current.length);
    });
  }

  function discard(): void {
    if (disposed) return;
    batch(() => {
      drainNow();
      markOffset.set(textSignal.peek().length);
    });
  }

  function abort(): void {
    controller?.abort();
    // The read loop resolves to "done" via its abort branch below; setting
    // it here too keeps the status honest even for bodies that ignore abort.
    if (inflight) setStatus("done");
  }

  async function send(
    input: string | Request,
    init?: RequestInit & { transform?: (chunk: string) => string },
  ): Promise<void> {
    if (disposed) return;
    // Supersede any request still in flight (abort ≠ error: it lands on done).
    controller?.abort();

    const transform = init?.transform;
    const { transform: _transform, ...requestInit } = init ?? {};

    const ctrl = new AbortController();
    controller = ctrl;
    inflight = true;
    // The caller's own signal, if any, feeds ours.
    const callerSignal = requestInit.signal ?? null;
    if (callerSignal !== null) {
      if (callerSignal.aborted) ctrl.abort();
      else callerSignal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }

    // The async context active at send() time carries through chunk
    // processing (composition with the #18 carrier).
    const capturedContext = getAsyncContext() ?? undefined;
    const inContext = <T>(fn: () => T): T =>
      capturedContext === undefined ? fn() : runWithContext(capturedContext, fn);

    setStatus("pending");
    errorSignal.set(undefined);

    try {
      const response = await fetchImpl(input, { ...requestInit, signal: ctrl.signal });
      // Superseded by a newer send(), aborted, or disposed: this run is over.
      if (ctrl.signal.aborted || ctrl !== controller || disposed) return;
      if (!response.ok) {
        fail(new Error(`ordito: stream request failed: HTTP ${response.status}`));
        return;
      }
      setStatus("streaming");

      const body = response.body;
      if (body !== null) {
        const decoder = new TextDecoder();
        const reader = body.getReader();
        for (;;) {
          const result = await reader.read();
          if (result.done || ctrl.signal.aborted || disposed) break;
          const value = result.value;
          if (value === undefined || value.byteLength === 0) continue;
          inContext(() => {
            // stream: true holds partial multibyte sequences across chunks.
            const raw = decoder.decode(value, { stream: true });
            const chunk = transform === undefined ? raw : transform(raw);
            push(chunk);
          });
        }
      }
      if (ctrl.signal.aborted || ctrl !== controller || disposed) return;
      inflight = false;
      setStatus("done");
    } catch (error) {
      // abort() is not an error: the aborted branch resolves to done.
      if (ctrl.signal.aborted) {
        inflight = false;
        return;
      }
      if (ctrl !== controller || disposed) return;
      inflight = false;
      fail(error);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    controller?.abort();
    pendingChunks = [];
  }

  getCurrentScope()?.onDispose(dispose);

  const api: Stream = {
    text: computed(() => textSignal()),
    status: computed(() => statusSignal()),
    error: computed(() => errorSignal()),
    segments: computed(() => segmentsSignal()),
    tail: computed(() => {
      const offset = markOffset();
      const full = textSignal();
      return offset === 0 ? full : full.slice(offset);
    }),
    send,
    abort,
    push,
    mark,
    discard,
    dispose,
  };
  return api;
}