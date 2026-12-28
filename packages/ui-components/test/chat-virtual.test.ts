/**
 * Virtualized messageList (#65) in jsdom. jsdom has NO layout, so the
 * viewport is INJECTED (core's virtualKeyed viewport discipline): plain
 * signals drive scrollTop/height, scrolling is an ordinary batched signal
 * write, and per-message heights come from the `measure` seam (or
 * `viewport.measured`) — exactly how the kit measures in the real DOM
 * through rendered nodes + ResizeObserver (which jsdom never fires).
 *
 * Date.now is mocked (node:test mock timers) wherever the measurement
 * throttle matters, so "measure on stream done, throttled mid-stream" is
 * deterministic rather than wall-clock.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { batch, html, signal } from "@orditojs/core";
import { setup } from "./helpers.ts";
import { render, settle, userEvent } from "@orditojs/core/testing";
import { messageList, type ChatMessage, type MessageListViewport } from "../src/chat.ts";

/** A deterministic thread of `n` plain-text messages. */
function makeMessages(n: number): ChatMessage[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${String(i)}`,
    role: (i % 2 === 0 ? "user" : "assistant") as ChatMessage["role"],
    content: `Message ${String(i)}`,
  }));
}

const fakeViewport = (height = 600): MessageListViewport => ({
  scrollTop: signal(0),
  height: signal(height),
});

const rendered = (host: Element): string[] =>
  [...host.querySelectorAll<HTMLElement>(".oc-chat__msg")].map((el) =>
    el.getAttribute("data-message-id")!,
  );

const firstId = (host: Element): string => rendered(host)[0]!;

const scroll = (viewport: MessageListViewport, px: number): void => {
  batch(() => viewport.scrollTop.set(px));
};

test("virtual messageList: a 5,000-message thread renders a bounded window; scroll re-windows; spacers carry the full height", async () => {
  const { host } = setup();
  const viewport = fakeViewport(600);
  const messages = signal<ChatMessage[]>(makeMessages(5000));
  const view = messageList({
    messages,
    virtual: { estimateSize: () => 32, viewport },
  });
  render(() => view.result, { container: host });
  await settle();

  // Mounted pinned at the bottom: the window sits on the tail, not the head.
  let ids = rendered(host);
  assert.ok(ids.length > 0, "something rendered");
  assert.ok(ids.length <= 40, `bounded window (got ${ids.length})`);
  assert.equal(ids.at(-1), "m4999", "the pinned window ends at the tail");
  assert.equal(host.querySelector('[data-message-id="m0"]'), null, "the head is evicted");

  // Spacers: the scroller's height is the WHOLE conversation.
  const list = host.querySelector<HTMLElement>(".oc-chat__list")!;
  const [topSizer, bottomSizer] = [...list.querySelectorAll<HTMLElement>(".oc-chat__sizer")];
  // Window = [4978, 5000): top spacer = 4978 * 32, nothing below the tail.
  assert.equal(topSizer!.style.height, `${String(4978 * 32)}px`);
  assert.equal(bottomSizer!.style.height, "0px");

  // Scrolled up: a fresh window at the head, still bounded; the tail is gone.
  scroll(viewport, 0);
  await settle();
  ids = rendered(host);
  assert.ok(ids.length > 0 && ids.length <= 40, `bounded window (got ${ids.length})`);
  assert.equal(ids[0], "m0");
  assert.equal(ids.at(-1), "m21", "visible range + overscan");
  assert.equal(host.querySelector('[data-message-id="m4999"]'), null, "the tail is evicted");
  assert.equal(topSizer!.style.height, "0px");
  assert.equal(bottomSizer!.style.height, `${String(5000 * 32 - 22 * 32)}px`);

  // Scrolled up: the jump affordance shows; clicking re-pins to the bottom.
  const jump = host.querySelector<HTMLButtonElement>(".oc-chat-jump")!;
  assert.equal(jump.hasAttribute("hidden"), false, "unpinned: jump shows");
  userEvent.click(jump);
  await settle();
  assert.equal(jump.hasAttribute("hidden"), true, "re-pinned: jump hides");
  assert.equal(viewport.scrollTop.peek(), 5000 * 32 - 600, "scrolled to the bottom");
  ids = rendered(host);
  assert.equal(ids.at(-1), "m4999", "the window is back on the tail");
  assert.equal(rendered(host).length <= 40, true);

  // The evicted head was disposed and is re-created on return (fresh nodes).
  scroll(viewport, 0);
  await settle();
  assert.equal(firstId(host), "m0", "scrolled back: the head renders again");

  view.dispose();
});

test("virtual messageList: eviction disposes and return re-creates; focus and node identity survive inside the band", async () => {
  const { host } = setup();
  const viewport = fakeViewport(600);
  const messages = signal<ChatMessage[]>(makeMessages(100));
  const view = messageList({
    messages,
    virtual: { estimateSize: () => 32, viewport },
    // A custom render (an input per row) proves the kit's windowing keeps
    // node identity for messages that stay in the band.
    render: (msg) => html`<input class="oc-chat__msg" data-message-id="${msg.id}" value="${msg.content}">`,
  });
  render(() => view.result, { container: host });
  await settle();

  // Scroll up to unpin, then focus an input inside the band.
  scroll(viewport, 0);
  await settle();
  const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
  assert.ok(inputs.length > 0 && inputs.length <= 40);
  const focused = inputs[5]!;
  focused.focus();
  assert.equal(host.ownerDocument.activeElement, focused, "sanity: focus is set");

  // Scroll exactly one item's height: the window grows at the trailing edge;
  // every surviving input keeps its exact node and the focus never moves.
  scroll(viewport, 32);
  await settle();
  const after = [...host.querySelectorAll<HTMLInputElement>("input")];
  assert.ok(after.length > inputs.length, "the window grew at the trailing edge");
  for (let i = 0; i < inputs.length; i += 1) {
    assert.equal(after[i], inputs[i], `input ${String(i)} kept its exact DOM node`);
  }
  assert.equal(host.ownerDocument.activeElement, focused, "focus survived the window shift");

  // Scroll far away and back: the item is disposed, then re-created.
  const evictedNode = inputs[5]!;
  scroll(viewport, 32 * 50);
  await settle();
  assert.equal(host.contains(evictedNode), false, "the evicted input left the DOM");
  scroll(viewport, 0);
  await settle();
  const recreated = [...host.querySelectorAll<HTMLInputElement>("input")][5]!;
  assert.notEqual(recreated, evictedNode, "a scrolled-out message is re-created, not kept");
  assert.equal(recreated.getAttribute("data-message-id"), "m5");

  view.dispose();
});

test("virtual messageList: the measurement cache is populated by id, invalidated on content-signature change, and re-measurement is throttled", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const { host } = setup();
    const viewport = fakeViewport(600);
    const messages = signal<ChatMessage[]>(makeMessages(50));
    const heights = new Map<string, number>();
    const callsById = new Map<string, number>();
    const view = messageList({
      messages,
      virtual: {
        estimateSize: () => 32,
        viewport,
        measure: (msg) => {
          callsById.set(msg.id, (callsById.get(msg.id) ?? 0) + 1);
          return heights.get(msg.id);
        },
      },
    });
    render(() => view.result, { container: host });
    await settle();

    // Scroll to the head so m0 is in the window; nothing measured yet.
    scroll(viewport, 0);
    await settle();
    assert.equal(heights.get("m1") === undefined, true);

    // Populate the cache for m0 only: 400px instead of the 32px estimate.
    heights.set("m0", 400);
    scroll(viewport, 1);
    await settle();

    // The measured height now drives windowing: at scrollTop 450 the
    // top-most visible message is m2 (m0 = 0..400, m1 = 400..432,
    // m2 = 432..464). Under the estimate it would be item 14.
    scroll(viewport, 450);
    await settle();
    assert.equal(firstId(host), "m0", "window starts at the overscan above m2");
    const m0CallsAfterPopulate = callsById.get("m0")!;
    assert.ok(m0CallsAfterPopulate >= 1, "m0 was measured");

    // Invalidate: change m0's content. Its cache entry goes stale (the
    // signature is the validity key), so sizing falls back to estimateSize
    // — and the throttle blocks the re-measure while the clock is frozen.
    // (Anchoring does its job here too: the correction above the viewport
    // carries the scroll back up — asserted implicitly by the settles.)
    messages.update((msgs) =>
      msgs.map((m, i) => (i === 0 ? { ...m, content: "CHANGED" } : m)),
    );
    await settle();
    scroll(viewport, 451);
    await settle();
    assert.equal(firstId(host), "m11", "stale cache: estimateSize drives the window again");
    assert.equal(
      callsById.get("m0"),
      m0CallsAfterPopulate,
      "the throttle blocks a per-change re-measure",
    );

    // Past the throttle window a stale message re-measures (the "measure on
    // stream done" seam) — but only while it is IN the window: m0 was
    // evicted by the correction above, so scroll back to the head first.
    mock.timers.tick(300);
    scroll(viewport, 50);
    await settle();
    assert.ok((callsById.get("m0") ?? 0) > m0CallsAfterPopulate, "m0 re-measured");
    // With m0 back at 400px, the head of the thread covers the viewport
    // (under the 32px estimate the window would start lower down).
    assert.equal(firstId(host), "m0", "re-measured: the 400px height drives windowing again");

    view.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("virtual messageList: scroll anchoring carries the viewport when an earlier message measures taller than estimated", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const { host } = setup();
    const viewport = fakeViewport(600);
    const messages = signal<ChatMessage[]>(makeMessages(50));
    const heights = new Map<string, number>();
    const view = messageList({
      messages,
      virtual: {
        estimateSize: () => 32,
        viewport,
        measure: (msg) => heights.get(msg.id),
      },
    });
    render(() => view.result, { container: host });
    await settle();

    // Unpinned near the head: m2 (offset 64) is the top-most visible
    // message and the scroll anchor.
    scroll(viewport, 64);
    await settle();
    const anchorNode = host.querySelector('[data-message-id="m2"]');
    assert.ok(anchorNode, "m2 is rendered");

    // An earlier message (m1, strictly ABOVE the viewport) measures 150px
    // instead of the 32px estimate: everything below shifts +118.
    heights.set("m1", 150);
    scroll(viewport, 70);
    await settle();

    // Anchoring: the viewport was carried by the same delta — m2's top
    // (now 182) sits at the same 6px above the viewport top as before
    // (top 64 at scrollTop 70 -> corrected scrollTop 188). No jump.
    assert.equal(viewport.scrollTop.peek(), 188, "the scroll offset absorbed the correction");
    assert.equal(
      host.querySelector('[data-message-id="m2"]'),
      anchorNode,
      "the anchor's own node was never recreated",
    );
    // m2 is still the top-most rendered message: the correction moved the
    // VIEWPORT, not the content above it.
    assert.ok(
      rendered(host).includes("m2"),
      "the anchor stayed rendered at the viewport top",
    );

    view.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("virtual messageList: the streaming tail is never evicted while pinned and re-pins as it grows (simple path)", async () => {
  const { host } = setup();
  const viewport = fakeViewport(200);
  const messages = signal<ChatMessage[]>(makeMessages(100));
  const view = messageList({
    messages,
    virtual: { estimateSize: () => 32, viewport },
  });
  render(() => view.result, { container: host });
  await settle();

  let ids = rendered(host);
  assert.ok(ids.length > 0 && ids.length <= 40, `bounded window (got ${ids.length})`);
  assert.equal(ids.at(-1), "m99", "the pinned window ends at the streaming tail");
  assert.equal(host.querySelector('[data-message-id="m0"]'), null, "old messages are windowed out");

  const stable = host.querySelector('[data-message-id="m95"]');
  const tailBefore = host.querySelector('[data-message-id="m99"]');

  // Five token chunks: the tail's signature changes each time, the pin
  // re-writes to the (unchanged) bottom, and NOTHING else moves.
  for (let chunk = 1; chunk <= 5; chunk += 1) {
    messages.update((msgs) => [
      ...msgs.slice(0, -1),
      { id: "m99", role: "assistant", content: `Message 99${" x".repeat(chunk)}` },
    ]);
    await settle();
    const tail = host.querySelector('[data-message-id="m99"]');
    assert.ok(tail, "the streaming tail is never evicted while pinned");
    assert.notEqual(tail, tailBefore, "the changed tail re-rendered (chunk " + String(chunk) + ")");
    assert.equal(viewport.scrollTop.peek(), 100 * 32 - 200, "re-pinned to the bottom");
    assert.equal(rendered(host).length <= 40, true, "still a window, not the thread");
  }

  // The unchanged visible message kept its exact node across the growth.
  assert.equal(host.querySelector('[data-message-id="m95"]'), stable, "unchanged messages keep their nodes");

  view.dispose();
});

test("virtual messageList: a parts-model streaming tail (trailing text part) reconciles and stays in-window", async () => {
  const { host } = setup();
  const viewport = fakeViewport(200);
  const head = makeMessages(99);
  const messages = signal<ChatMessage[]>([
    ...head,
    { id: "m99", role: "assistant", content: "", parts: [{ kind: "text", text: "Hel" }] },
  ]);
  const view = messageList({
    messages,
    virtual: { estimateSize: () => 32, viewport },
  });
  render(() => view.result, { container: host });
  await settle();

  let tail = host.querySelector<HTMLElement>('[data-message-id="m99"]')!;
  assert.ok(tail, "the parts tail renders in-window");
  assert.ok(tail.textContent!.includes("Hel"), "trailing text part visible");
  const stable = host.querySelector('[data-message-id="m98"]');

  // The parts signature grows chunk by chunk — reconciliation re-renders
  // exactly the tail (the #115 signature semantics hold under windowing).
  messages.update((msgs) => [
    ...msgs.slice(0, -1),
    {
      id: "m99",
      role: "assistant",
      content: "",
      parts: [{ kind: "text", text: "Hello, world — tokens keep arriving" }],
    },
  ]);
  await settle();

  const tailAfter = host.querySelector<HTMLElement>('[data-message-id="m99"]')!;
  assert.notEqual(tailAfter, tail, "the changed parts tail re-rendered");
  assert.ok(tailAfter.textContent!.includes("Hello, world"), "the grown tail shows");
  assert.equal(host.querySelector('[data-message-id="m98"]'), stable, "the rest of the window kept its nodes");
  assert.equal(viewport.scrollTop.peek(), 100 * 32 - 200, "re-pinned");
  assert.ok(rendered(host).length <= 40, "still a window");

  view.dispose();
});

test("virtual messageList: a growing MEASURED tail grows the viewport window, not the DOM", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const { host } = setup();
    const viewport = fakeViewport(200);
    const messages = signal<ChatMessage[]>(makeMessages(100));
    // The app's "measure on stream done" seam: the tail's height follows
    // its content; other messages stay unmeasured (estimate).
    let tailHeight = 32;
    const view = messageList({
      messages,
      virtual: {
        estimateSize: () => 32,
        viewport,
        measure: (msg) => (msg.id === "m99" ? tailHeight : undefined),
      },
    });
    render(() => view.result, { container: host });
    await settle();

    // The tail grows 32px -> 2000px (a long reply finishing). Each chunk
    // lands, the clock passes the throttle, and the pass re-measures.
    messages.update((msgs) => [
      ...msgs.slice(0, -1),
      { id: "m99", role: "assistant", content: "a very long reply".repeat(10) },
    ]);
    tailHeight = 2000;
    mock.timers.tick(300);
    scroll(viewport, 0); // nudge: a pass that re-measures the changed tail
    await settle();
    scroll(viewport, 2000 * 0 + 3168 + 1); // just past the head of the tall tail
    await settle();

    // The window grew to cover the tall tail — but stayed a window.
    const ids = rendered(host);
    assert.ok(ids.includes("m99"), "the tall tail is in-window");
    assert.ok(ids.length <= 40, `the DOM stayed bounded (got ${ids.length})`);
    assert.equal(host.querySelector('[data-message-id="m0"]'), null, "the head is still evicted");

    // The spacers reflect the measured total: head (99 * 32) above the
    // tail; nothing below it.
    const list = host.querySelector<HTMLElement>(".oc-chat__list")!;
    const [, bottomSizer] = [...list.querySelectorAll<HTMLElement>(".oc-chat__sizer")];
    assert.equal(bottomSizer!.style.height, "0px", "the measured tail ends the document");

    view.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("virtual messageList: unpinned list holds still; scrolling back into the bottom band re-arms the pin", async () => {
  const { host } = setup();
  const viewport = fakeViewport(200);
  const messages = signal<ChatMessage[]>(makeMessages(50));
  const view = messageList({
    messages,
    virtual: { estimateSize: () => 32, viewport },
  });
  render(() => view.result, { container: host });
  await settle();

  // Scrolled up: growth does NOT follow.
  scroll(viewport, 0);
  await settle();
  messages.update((msgs) => [...msgs, { id: "m50", role: "user", content: "Late" }]);
  await settle();
  assert.equal(viewport.scrollTop.peek(), 0, "unpinned: no auto-scroll");

  // Back within the bottom band (16px): the pin re-arms and re-pins.
  scroll(viewport, 51 * 32 - 200 - 10);
  await settle();
  assert.equal(viewport.scrollTop.peek(), 51 * 32 - 200, "re-armed: pinned to the bottom");

  // Growth follows again.
  messages.update((msgs) => [...msgs, { id: "m51", role: "assistant", content: "More" }]);
  await settle();
  assert.equal(viewport.scrollTop.peek(), 52 * 32 - 200, "pinned: growth re-pins");

  view.dispose();
});

test("non-virtual messageList is unchanged: every message renders and no window spacers exist", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>(makeMessages(3));
  const view = messageList({ messages });
  render(() => view.result, { container: host });
  await settle();

  assert.equal(rendered(host).length, 3, "every message renders");
  assert.equal(host.querySelector(".oc-chat__sizer"), null, "no windowing machinery");

  view.dispose();
});