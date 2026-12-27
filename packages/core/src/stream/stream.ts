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
    send,
    abort,
    push,
    dispose,
  };
  return api;
}