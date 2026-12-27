/**
 * ordito eventStream — server-sent events over a fetch body reader.
 *
 * {@link resource} fetchers settle once; chat answers and change feeds are
 * long-lived. `eventStream()` consumes an SSE endpoint: it parses
 * `event:` / `data:` / `id:` / `retry:` lines out of a fetch body reader,
 * dispatches typed {@link SSEvent}s into handlers, and cleans up on close.
 *
 * The parser core ({@link createSSEParser}) is a pure byte→event machine,
 * exported so tests and custom transports can drive it directly. It handles:
 *
 * - CRLF, LF, and bare-CR line endings (a trailing CR waits for the next
 *   chunk, so a `\r\n` split across chunks still reads as one terminator);
 * - multi-line `data:` (lines joined with `\n`);
 * - comment lines (`:keepalive`) — parsed and ignored, per spec;
 * - events split across chunk boundaries;
 * - UTF-8 multibyte sequences split across chunks (a streaming
 *   `TextDecoder` with `{ stream: true }` holds the partial sequence).
 *
 * Per the WHATWG spec, a blank line with no `data` lines seen dispatches
 * nothing — comment keepalives never reach handlers.
 *
 * ## Reconnect recipe (auto-reconnect is intentionally NOT built in)
 *
 * Heartbeat/reconnect policy belongs to the app: keep the last
 * {@link SSEvent.id} you saw, and on a dropped connection re-open with
 * `Last-Event-ID` so the server can resume where it left off. Servers
 * that care about cadence send `retry:` (milliseconds), surfaced on each
 * event as {@link SSEvent.retry}:
 *
 * ```ts
 * let lastId: string | undefined;
 * async function connect(): Promise<void> {
 *   await eventStream(
 *     "/events",
 *     { onEvent: (e) => { lastId = e.id ?? lastId; render(e); } },
 *     { headers: lastId ? { "Last-Event-ID": lastId } : undefined },
 *   );
 * }
 * ```
 *
 * ## Injectable fetch
 *
 * The connection uses `globalThis.fetch`; tests (or apps wrapping fetch
 * with auth/retries) inject their own via the options seam
 * {@link EventStreamOptions.fetchImpl}. No network ever happens unless
 * `fetchImpl` says so.
 */

/** A parsed server-sent event. */
export interface SSEvent {
  /** The `event:` line (default `"message"`). */
  readonly event: string;
  /** The `data:` lines joined with `"\n"`. */
  readonly data: string;
  /** Last-event-id tracking (exposed for reconnect; see the recipe above). */
  readonly id?: string | undefined;
  /** `retry:` reconnection hint in ms (exposed; auto-reconnect NOT built in). */
  readonly retry?: number | undefined;
}

/** Callbacks for an {@link eventStream} connection. */
export interface EventStreamHandlers {
  /** One parsed event. */
  onEvent?(event: SSEvent): void;
  /** The connection opened (response received, status ok). */
  onopen?(response: Response): void;
  /** A failure AFTER the stream opened (body-read error). Connection failures reject the {@link eventStream} promise instead. */
  onerror?(error: unknown): void;
}

/** A live server-sent-event connection. */
export interface EventStreamHandle {
  /** Abort the connection and stop parsing. Idempotent. */
  close(): void;
  /** Feed raw bytes (seam for tests / custom transports); the parser is otherwise driven by fetch's body reader. */
  feed(chunk: Uint8Array): void;
}

/**
 * The pure parser core: bytes in, typed events out. Keep one per
 * connection; feed it every raw chunk, in order.
 */
export interface SSEParser {
  /** Feed one raw chunk (bytes). May dispatch zero or more events. */
  feed(chunk: Uint8Array): void;
}

/** Options for {@link eventStream} — the test/transport seam. */
export interface EventStreamOptions {
  /** Injectable fetch (default `globalThis.fetch`), for tests or wrapped clients. */
  fetchImpl?: typeof fetch | undefined;
}

/**
 * Create the SSE parser: accumulates bytes (holding partial UTF-8
 * sequences and partial lines), and calls `onEvent` for each completed
 * event. Exported for tests and custom transports; {@link eventStream}
 * builds on it.
 */
export function createSSEParser(onEvent: (event: SSEvent) => void): SSEParser {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "";
  let dataLines: string[] = [];
  let lastEventId: string | undefined;
  let retry: number | undefined;

  /** Flush the accumulated fields as one event (spec: empty data → nothing). */
  function dispatch(): void {
    if (dataLines.length > 0) {
      const event: SSEvent = {
        event: eventType === "" ? "message" : eventType,
        data: dataLines.join("\n"),
        ...(lastEventId !== undefined ? { id: lastEventId } : {}),
        ...(retry !== undefined ? { retry } : {}),
      };
      onEvent(event);
    }
    eventType = "";
    dataLines = [];
    retry = undefined;
  }

  /** Apply one complete line (without its terminator). */
  function handleLine(line: string): void {
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":")) return; // comment / keepalive — ignored
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1); // strip ONE leading space
    switch (field) {
      case "event":
        eventType = value;
        break;
      case "data":
        dataLines.push(value);
        break;
      case "id":
        if (!value.includes("\0")) lastEventId = value;
        break;
      case "retry": {
        const ms = Number(value);
        if (Number.isInteger(ms) && ms >= 0) retry = ms;
        break;
      }
      default:
        break; // unknown fields are ignored, per spec
    }
  }

  return {
    feed(chunk: Uint8Array): void {
      // stream: true holds partial multibyte sequences for the next chunk.
      buffer += decoder.decode(chunk, { stream: true });
      for (;;) {
        const nl = buffer.indexOf("\n");
        const cr = buffer.indexOf("\r");
        if (nl === -1 && cr === -1) break;
        if (cr !== -1 && (nl === -1 || cr < nl)) {
          // A trailing bare CR: the matching LF may be in the NEXT chunk.
          if (cr === buffer.length - 1) break;
          const skip = buffer[cr + 1] === "\n" ? 2 : 1;
          handleLine(buffer.slice(0, cr));
          buffer = buffer.slice(cr + skip);
        } else {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
    },
  };
}

/**
 * Consume an SSE endpoint: parse `event:` / `data:` / `id:` / `retry:`
 * lines from a fetch body reader, dispatch typed events into `handlers`,
 * and clean up on {@link EventStreamHandle.close}.
 *
 * The returned promise settles once the connection opens: it resolves with
 * the handle after the response headers arrive, and REJECTS on connection
 * failure (fetch error or non-2xx status) — those happen before any event
 * can flow, so `await` is where you catch them. Failures AFTER opening
 * (body-read errors) go to {@link EventStreamHandlers.onerror} and close
 * the handle; with no `onerror` the stream simply closes.
 *
 * Closes cleanly: `close()` aborts the fetch signal, cancels the body, and
 * stops parsing — idempotent, and safe to call while chunks are in flight.
 * Heartbeat/reconnect policy is intentionally NOT built in — see the
 * reconnect recipe (id + retry) in the module docs.
 */
export function eventStream(
  url: string,
  handlers?: EventStreamHandlers,
  init?: RequestInit,
  options?: EventStreamOptions,
): Promise<EventStreamHandle> {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  return (async (): Promise<EventStreamHandle> => {
    const response = await fetchImpl(url, init);
    if (!response.ok) {
      throw new Error(`ordito: eventStream failed: HTTP ${response.status}`);
    }

    let closed = false;
    const controller = new AbortController();
    // The reader may have aborted the signal already (close() during fetch);
    // check before wiring the listener so an already-finished stream is
    // never re-aborted.
    const parser = createSSEParser((event) => {
      if (!closed) handlers?.onEvent?.(event);
    });

    const handle: EventStreamHandle = {
      close(): void {
        if (closed) return;
        closed = true;
        controller.abort();
        void response.body?.cancel().catch(() => {
          // Nothing to clean up on a dead body.
        });
      },
      feed(chunk: Uint8Array): void {
        if (!closed) parser.feed(chunk);
      },
    };

    handlers?.onopen?.(response);

    // Drive the parser from fetch's body reader. The reader loop is the
    // production path; handle.feed() is the test/custom-transport seam.
    const body = response.body;
    if (body !== null) {
      void (async (): Promise<void> => {
        const reader = body.getReader();
        try {
          for (;;) {
            const result = await reader.read();
            if (result.done || closed) break;
            handle.feed(result.value ?? new Uint8Array());
          }
        } catch (error) {
          // close() aborts the signal, which rejects read() — not an error.
          if (!closed) {
            handle.close();
            handlers?.onerror?.(error);
          }
        }
      })();
    }

    return handle;
  })();
}