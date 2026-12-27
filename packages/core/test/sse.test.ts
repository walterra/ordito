import { test } from "node:test";
import assert from "node:assert/strict";
import { createSSEParser, eventStream, type SSEvent } from "../src/stream/sse.ts";

const enc = new TextEncoder();

/** Let pending microtasks (fetch settle + reader loop) run. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Collect events from a fresh parser. */
function parserCollector(): { events: SSEvent[]; feed(text: string): void } {
  const events: SSEvent[] = [];
  const parser = createSSEParser((e) => events.push(e));
  return {
    events,
    feed: (text: string) => parser.feed(enc.encode(text)),
  };
}

/** A Response-ish whose body the test drives chunk by chunk. */
function controllableResponse(
  opts: { ok?: boolean; status?: number; withBody?: boolean } = {},
): {
  response: Response;
  write(text: string): void;
  end(): void;
  fail(error: unknown): void;
} {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
  });
  const withBody = opts.withBody !== false;
  const response = {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    body: withBody ? body : null,
  } as unknown as Response;
  return {
    response,
    write: (text: string) => ctrl.enqueue(enc.encode(text)),
    end: () => ctrl.close(),
    fail: (error: unknown) => ctrl.error(error),
  };
}

test("sse parser: simple event, default event type, multi-line data", () => {
  const c = parserCollector();
  c.feed("data: hello\n\n");
  c.feed("event: answer\ndata: line one\ndata: line two\n\n");
  assert.deepEqual(c.events, [
    { event: "message", data: "hello" },
    { event: "answer", data: "line one\nline two" },
  ]);
});

test("sse parser: CRLF and bare-CR line endings", () => {
  const crlf = parserCollector();
  crlf.feed("data: a\r\ndata: b\r\n\r\n");
  assert.deepEqual(crlf.events, [{ event: "message", data: "a\nb" }]);

  const cr = parserCollector();
  cr.feed("data: a\rdata: b\r\r\n");
  assert.deepEqual(cr.events, [{ event: "message", data: "a\nb" }]);
});

test("sse parser: comments (keepalives) are ignored; empty data dispatches nothing", () => {
  const c = parserCollector();
  c.feed(": keepalive\n\ndata: real\n\n: another\n");
  assert.deepEqual(c.events, [{ event: "message", data: "real" }]);
});

test("sse parser: id and retry fields ride along on the event", () => {
  const c = parserCollector();
  c.feed("retry: 3000\nevent: ping\ndata: 1\nid: 42\n\n");
  assert.deepEqual(c.events, [
    { event: "ping", data: "1", id: "42", retry: 3000 },
  ]);
});

test("sse parser: one leading space after the colon is stripped, more are kept", () => {
  const c = parserCollector();
  c.feed("data:  two spaces\n\n");
  assert.equal(c.events[0]?.data, " two spaces");
});

test("sse parser: events split across chunk boundaries", () => {
  const c = parserCollector();
  c.feed("data: hel");
  c.feed("lo wo");
  c.feed("rld\nda");
  c.feed("ta: again\n");
  assert.deepEqual(c.events, []); // no blank line yet
  c.feed("\n");
  assert.deepEqual(c.events, [{ event: "message", data: "hello world\nagain" }]);
});

test("sse parser: CRLF split across chunks (\\r at end, \\n next) is one terminator", () => {
  const c = parserCollector();
  c.feed("data: x\r");
  assert.deepEqual(c.events, []); // trailing CR must wait
  c.feed("\n\r\n");
  assert.deepEqual(c.events, [{ event: "message", data: "x" }]);
});

test("sse parser: UTF-8 multibyte sequence split across chunks", () => {
  const bytes = enc.encode("data: ✅🎉 done\n\n");
  const events: SSEvent[] = [];
  const parser = createSSEParser((e) => events.push(e));
  // Feed one byte at a time — every multibyte sequence is split.
  for (const b of bytes) parser.feed(new Uint8Array([b]));
  assert.deepEqual(events, [{ event: "message", data: "✅🎉 done" }]);
});

test("eventStream: onopen then events in order; close() is idempotent and stops parsing", async () => {
  const ctrl = controllableResponse();
  const seen: string[] = [];
  const fetchImpl: typeof fetch = async () => ctrl.response;

  const handle = await eventStream(
    "http://test/events",
    {
      onopen: () => seen.push("open"),
      onEvent: (e) => seen.push(`event:${e.event}:${e.data}`),
    },
    undefined,
    { fetchImpl },
  );
  await tick();
  assert.deepEqual(seen, ["open"]);

  ctrl.write("data: first\n\nevent: answer\ndata: second\n\n");
  await tick();
  assert.deepEqual(seen, ["open", "event:message:first", "event:answer:second"]);

  handle.close();
  handle.close(); // idempotent — must not throw
  ctrl.write("data: ignored\n\n");
  ctrl.end();
  await tick();
  assert.deepEqual(seen, ["open", "event:message:first", "event:answer:second"]);
});

test("eventStream: feed() seam drives the parser without a body", async () => {
  const ctrl = controllableResponse({ withBody: false });
  const events: SSEvent[] = [];
  const handle = await eventStream(
    "http://test/events",
    { onEvent: (e) => events.push(e) },
    undefined,
    { fetchImpl: async () => ctrl.response },
  );
  handle.feed(enc.encode("data: via feed\n\n"));
  handle.close();
  handle.feed(enc.encode("data: after close\n\n")); // ignored after close
  assert.deepEqual(events, [{ event: "message", data: "via feed" }]);
});

test("eventStream: body reader drives the parser end to end", async () => {
  const ctrl = controllableResponse();
  const events: SSEvent[] = [];
  await eventStream(
    "http://test/events",
    { onEvent: (e) => events.push(e) },
    undefined,
    { fetchImpl: async () => ctrl.response },
  );
  await tick();
  ctrl.write("data: streamed ");
  ctrl.write("chunk\n\n");
  ctrl.end();
  await tick();
  assert.deepEqual(events, [{ event: "message", data: "streamed chunk" }]);
});

test("eventStream: non-2xx rejects; fetch failure rejects", async () => {
  const ctrl = controllableResponse({ ok: false, status: 503, withBody: false });
  await assert.rejects(
    eventStream("http://test/events", undefined, undefined, {
      fetchImpl: async () => ctrl.response,
    }),
    /HTTP 503/,
  );

  await assert.rejects(
    eventStream("http://test/events", undefined, undefined, {
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    }),
    /network down/,
  );
});

test("eventStream: body-read failure goes to onerror and closes", async () => {
  const ctrl = controllableResponse();
  const errors: unknown[] = [];
  let closedSeen = false;
  await eventStream(
    "http://test/events",
    {
      onerror: (e) => {
        errors.push(e);
        closedSeen = true;
      },
    },
    undefined,
    { fetchImpl: async () => ctrl.response },
  );
  await tick();
  ctrl.fail(new Error("body exploded"));
  await tick();
  assert.equal(errors.length, 1);
  assert.match(String((errors[0] as Error).message), /body exploded/);
  assert.equal(closedSeen, true); // handle already closed when onerror ran
});