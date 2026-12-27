import { test } from "node:test";
import assert from "node:assert/strict";
import { stream } from "../src/stream/stream.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { effectScope } from "../src/kernel/scope.ts";
import {
  runWithContext,
  getAsyncContext,
} from "../src/kernel/async-context.ts";
import { onEffectRun } from "../src/kernel/trace.ts";
import { settle } from "../src/testing/async.ts";

const enc = new TextEncoder();

/** A Response-ish whose body the test drives chunk by chunk. */
function controllableResponse(
  opts: { ok?: boolean; status?: number } = {},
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
  return {
    response: {
      ok: opts.ok ?? true,
      status: opts.status ?? 200,
      body,
    } as unknown as Response,
    write: (text: string) => ctrl.enqueue(enc.encode(text)),
    end: () => ctrl.close(),
    fail: (error: unknown) => ctrl.error(error),
  };
}

test("stream: push batches — N pushes in one microtask = 1 text recompute", async () => {
  const s = stream();
  let renders = 0;
  effect(() => {
    s.text();
    renders += 1;
  });
  assert.equal(renders, 1); // initial run

  // Five chunks landing synchronously (one microtask's worth of tokens):
  for (let i = 0; i < 5; i += 1) s.push("tok");
  await settle();
  assert.equal(renders, 2, "one recompute per flush, not per token");
  assert.equal(s.text.peek(), "toktoktoktoktok");

  // A second flush batches again: 3 pushes → exactly one more recompute.
  for (let i = 0; i < 3; i += 1) s.push("!");
  await settle();
  assert.equal(renders, 3);
  assert.equal(s.text.peek(), "toktoktoktoktok!!!");
});

test("stream: trace counter observes exactly one effect wake per flush", async () => {
  const s = stream();
  const runsByEffect = new Map<number, number>();
  const off = onEffectRun(({ id }) => {
    runsByEffect.set(id, (runsByEffect.get(id) ?? 0) + 1);
  });
  try {
    effect(() => {
      s.text();
    });
    for (let i = 0; i < 4; i += 1) s.push("a");
    await settle();
    const counts = [...runsByEffect.values()];
    // Initial run + exactly one re-run for the whole batch of pushes.
    assert.deepEqual(counts, [2]);
  } finally {
    off();
  }
});

test("stream: send() walks pending → streaming → done; chunks append", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const seen: string[] = [];
  effect(() => {
    seen.push(s.status());
  });

  const done = s.send("http://test/chat");
  assert.equal(s.status.peek(), "pending");
  await settle();
  assert.equal(s.status.peek(), "streaming");

  ctrl.write("Hel");
  ctrl.write("lo");
  await settle();
  assert.equal(s.text.peek(), "Hello");

  ctrl.end();
  await done;
  assert.equal(s.status.peek(), "done");
  assert.equal(s.error.peek(), undefined);
  assert.deepEqual(seen, ["idle", "pending", "streaming", "done"]);
});

test("stream: transform maps raw chunks (OpenAI-style data: lines)", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const done = s.send("http://test/chat", {
    transform: (chunk) =>
      chunk
        .split("\n")
        .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
        .map((line) => line.slice(6))
        .join(""),
  });
  await settle();
  ctrl.write('data: to\n\ndata: ken\n\ndata: [DONE]\n\n');
  ctrl.end();
  await done;
  assert.equal(s.text.peek(), "token");
  assert.equal(s.status.peek(), "done");
});

test("stream: abort mid-stream keeps text, status is done (not errored)", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const done = s.send("http://test/chat");
  await settle();
  ctrl.write("partial answer");
  await settle();

  s.abort();
  s.abort(); // idempotent
  assert.equal(s.status.peek(), "done");
  ctrl.end(); // let the reader loop finish
  await done;
  assert.equal(s.status.peek(), "done");
  assert.equal(s.error.peek(), undefined, "abort is not an error");
  assert.equal(s.text.peek(), "partial answer");
});

test("stream: non-2xx → errored with the status in the error channel", async () => {
  const ctrl = controllableResponse({ ok: false, status: 500 });
  const s = stream({ fetchImpl: async () => ctrl.response });
  await s.send("http://test/chat");
  assert.equal(s.status.peek(), "errored");
  assert.match(String((s.error.peek() as Error).message), /HTTP 500/);
  assert.equal(s.text.peek(), "");
});

test("stream: body-read failure → errored; error channel carries the error", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const boom = new Error("connection reset");
  const done = s.send("http://test/chat");
  await settle();
  ctrl.write("some ");
  await settle();
  ctrl.fail(boom);
  await done;
  assert.equal(s.status.peek(), "errored");
  assert.equal(s.error.peek(), boom);
  assert.equal(s.text.peek(), "some ", "text keeps what arrived before the failure");
});

test("stream: send() resolves even when fetch itself rejects", async () => {
  const s = stream({
    fetchImpl: (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch,
  });
  await s.send("http://test/chat");
  assert.equal(s.status.peek(), "errored");
  assert.match(String((s.error.peek() as Error).message), /network down/);
});

test("stream: chunks are processed under the context active at send() time", async () => {
  const ctrl = controllableResponse();
  const s = stream({ fetchImpl: async () => ctrl.response });
  const ctx = { traceId: "send-1" };
  const seenContexts: unknown[] = [];

  runWithContext(ctx, () => {
    void s.send("http://test/chat", {
      transform: (chunk) => {
        seenContexts.push(getAsyncContext());
        return chunk;
      },
    });
  });
  await settle();
  ctrl.write("a");
  ctrl.write("b");
  await settle();
  ctrl.end();

  assert.ok(seenContexts.length >= 1);
  for (const seen of seenContexts) assert.equal(seen, ctx);
  assert.equal(s.text.peek(), "ab");
});

test("stream: created in an effectScope, disposes with it (cascade + idempotent)", async () => {
  const scope = effectScope();
  let s: ReturnType<typeof stream> | undefined;
  scope.run(() => {
    s = stream();
    s.push("kept");
  });
  await settle();
  assert.equal(s?.text.peek(), "kept");

  scope.dispose();
  s?.push("after dispose"); // ignored
  s?.dispose(); // dispose() itself is idempotent
  await settle();
  assert.equal(s?.text.peek(), "kept");
});

test("stream: scope disposal aborts an in-flight send (which resolves, not errors)", async () => {
  const ctrl = controllableResponse();
  let aborted = false;
  const scope = effectScope();
  let s: ReturnType<typeof stream> | undefined;
  let done: Promise<void> | undefined;
  scope.run(() => {
    s = stream({
      fetchImpl: async (_url, init) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        return ctrl.response;
      },
    });
    done = s.send("http://test/chat");
  });
  await settle();
  assert.equal(s?.status.peek(), "streaming");

  scope.dispose();
  assert.equal(aborted, true);
  ctrl.end();
  await done; // disposal must not leave the send hanging
  assert.equal(s?.text.peek(), "");
});

test("stream: batching composes with batch() — writes inside a batch drain once", async () => {
  const s = stream();
  let renders = 0;
  effect(() => {
    s.text();
    renders += 1;
  });
  await settle();
  batch(() => {
    s.push("a");
    s.push("b");
  });
  await settle();
  assert.equal(renders, 2);
  assert.equal(s.text.peek(), "ab");
});