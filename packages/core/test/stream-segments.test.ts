/**
 * stream-segments.test.ts: per-message segmentation on `stream()` (#97).
 *
 * Covers the text → tool-call → text turn shape, mid-stream `mark()` /
 * `discard()` (with chunks still pending in the batch queue), hiding an
 * aborted partial without corrupting the full-turn buffer, and the wake
 * discipline the streaming-markdown renderer depends on: segmentation must
 * never add an extra `text` recompute per flush.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { stream } from "../src/stream/stream.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { onEffectRun } from "../src/kernel/trace.ts";
import { settle } from "../src/testing/async.ts";

const enc = new TextEncoder();

/** A Response-ish whose body the test drives chunk by chunk. */
function controllableResponse(): {
  response: Response;
  write(text: string): void;
  end(): void;
} {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
  });
  return {
    response: { ok: true, status: 200, body } as unknown as Response,
    write: (text: string) => ctrl.enqueue(enc.encode(text)),
    end: () => ctrl.close(),
  };
}

test("segments: text → tool-call → text turn shape accumulates per message", async () => {
  const s = stream();
  const seen: Array<{ segments: readonly string[]; tail: string }> = [];
  effect(() => {
    seen.push({ segments: s.segments(), tail: s.tail() });
  });

  // Message 1: an assistant text message streams, then its boundary arrives.
  s.push("Hello ");
  s.push("world");
  await settle();
  s.mark();

  // Message 2: a tool call carries no text — its boundary commits nothing.
  s.mark();

  // Message 3: the final text message streams.
  s.push("! Done");
  await settle();

  assert.deepEqual(s.segments(), ["Hello world"]);
  assert.equal(s.tail(), "! Done");
  assert.equal(s.text.peek(), "Hello world! Done", "full-turn buffer is intact");
  // The effect saw: initial, message-1 chunks, mark (tail → ""), message-3
  // chunks — one wake per state change, never one per chunk.
  assert.equal(seen.at(-1)?.tail, "! Done");
  assert.deepEqual(
    seen.map((r) => r.tail),
    ["", "Hello world", "", "! Done"],
    "tail resets to empty exactly at the mark, then regrows",
  );
});

test("segments: mark() mid-flush drains pending chunks — no text lands on the wrong side", async () => {
  const s = stream();
  // Push WITHOUT settling, then mark immediately: the chunks are still in
  // the batch queue. The mark must drain them into the segment.
  s.push("first ");
  s.push("message");
  s.mark();
  assert.deepEqual(s.segments(), ["first message"], "pending chunks drained into the segment");
  assert.equal(s.tail(), "");

  s.push("second");
  await settle();
  s.mark();
  assert.deepEqual(s.segments(), ["first message", "second"]);
  assert.equal(s.text.peek(), "first messagesecond");
});

test("segments: discard() hides an aborted partial without corrupting the buffer", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const done = s.send("http://test/chat");
  await settle();

  ctrl.write("good answer part one");
  await settle();
  s.mark(); // message 1 committed

  ctrl.write("aborted partial ");
  await settle();
  s.discard(); // the request dies here; the partial must not render
  assert.equal(s.tail(), "");
  assert.deepEqual(s.segments(), ["good answer part one"]);

  // A later send continues the same full-turn buffer.
  ctrl.end();
  await done;
  s.push(" — retried answer");
  await settle();
  assert.equal(s.tail(), " — retried answer");
  assert.equal(
    s.text.peek(),
    "good answer part oneaborted partial  — retried answer",
    "discarded text REMAINS in the full-turn accumulation",
  );
  assert.deepEqual(s.segments(), ["good answer part one"], "discard commits nothing");
});

test("segments: repeated mark/discard compose across many messages in one stream", async () => {
  const s = stream();
  for (let i = 1; i <= 5; i += 1) {
    s.push(`m${i} `);
    await settle();
    if (i % 2 === 0) s.discard();
    else s.mark();
  }
  assert.deepEqual(s.segments(), ["m1 ", "m3 ", "m5 "]);
  assert.equal(s.tail(), "");
  assert.equal(s.text.peek(), "m1 m2 m3 m4 m5 ");
});

test("segments: mark() on an empty tail is a no-op (no wake, no empty segment)", async () => {
  const s = stream();
  let renders = 0;
  effect(() => {
    s.tail();
    renders += 1;
  });
  await settle();
  const before = renders;
  s.mark();
  s.mark();
  await settle();
  assert.deepEqual(s.segments(), []);
  assert.equal(renders, before, "empty marks must not wake tail consumers");
});

test("segments: wake discipline — segmentation adds no extra text recomputes", async () => {
  const s = stream();
  const runsByEffect = new Map<number, number>();
  const off = onEffectRun(({ id }) => {
    runsByEffect.set(id, (runsByEffect.get(id) ?? 0) + 1);
  });
  try {
    effect(() => {
      s.text();
    });
    effect(() => {
      s.tail();
    });
    // Five chunks in one microtask, then a mark before the flush runs:
    // exactly ONE text recompute for the batch (the drain replaces the
    // scheduled flush), never one per chunk or per mark.
    for (let i = 0; i < 5; i += 1) s.push("tok");
    s.mark();
    await settle();
    const counts = [...runsByEffect.values()];
    assert.deepEqual(counts, [2, 2], "initial run + exactly one re-run per effect");
    assert.equal(s.text.peek(), "toktoktoktoktok");
    assert.deepEqual(s.segments(), ["toktoktoktoktok"]);

    // Same inside an explicit batch(): the mark drains the pre-mark chunks
    // into the running batch (ONE recompute for "ab" — mark itself adds no
    // wake), and the post-mark chunk flushes once more. Two state changes,
    // two recomputes — never one per chunk.
    batch(() => {
      s.push("a");
      s.push("b");
      s.mark();
      s.push("c");
    });
    await settle();
    assert.deepEqual(
      [...runsByEffect.values()],
      [4, 4],
      "mark inside a batch costs no extra wake: one recompute per state change",
    );
    assert.equal(s.text.peek(), "toktoktoktoktokabc");
    assert.deepEqual(s.segments(), ["toktoktoktoktok", "ab"]);
    assert.equal(s.tail(), "c");
  } finally {
    off();
  }
});

test("segments: send() transform chunks segment correctly end-to-end", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const done = s.send("http://test/chat", {
    transform: (chunk) => chunk.replace(/^event: message_end\n?/, ""),
  });
  await settle();

  ctrl.write("answer one");
  await settle();
  s.mark(); // the app saw a message_end event here
  ctrl.write("answer two");
  await settle();
  s.mark();
  ctrl.end();
  await done;

  assert.deepEqual(s.segments(), ["answer one", "answer two"]);
  assert.equal(s.tail(), "");
  assert.equal(s.text.peek(), "answer oneanswer two");
  assert.equal(s.status.peek(), "done");
});

test("segments: mark/discard after dispose are ignored", async () => {
  const s = stream();
  s.push("kept");
  await settle();
  s.dispose();
  s.mark();
  s.discard();
  await settle();
  assert.deepEqual(s.segments(), []);
  assert.equal(s.tail(), "kept");
  assert.equal(s.text.peek(), "kept");
});