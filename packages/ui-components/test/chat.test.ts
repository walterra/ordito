/**
 * chat kit: messageList ordering + stick-to-bottom (scroll simulation),
 * composer Enter/Shift+Enter/pending/value, toolCard collapse + status
 * badge + JSON renderers, and streamingIndicator driven by a REAL
 * core stream() (injected fetch, no network).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computed, html, signal, stream } from "@orditojs/core";
import { setup } from "./helpers.ts";
import { render, settle, userEvent } from "@orditojs/core/testing";
import { composer, messageList, streamingIndicator, toolCard, type ChatMessage } from "../src/chat.ts";

/** Give an element simulated scroll metrics (jsdom has no layout). */
function metrics(el: Element, scrollHeight: { value: number }): void {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight.value });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 100 });
}

test("messageList: renders messages in order, default render shows content as text", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    { id: "m1", role: "user", content: "Hello" },
    { id: "m2", role: "assistant", content: "Hi there" },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const msgs = [...host.querySelectorAll<HTMLElement>(".oc-chat__msg")];
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0]?.getAttribute("data-message-id"), "m1");
  assert.ok(msgs[0]?.classList.contains("oc-chat__msg--user"));
  assert.equal(msgs[1]?.getAttribute("data-message-id"), "m2");
  assert.ok(msgs[1]?.classList.contains("oc-chat__msg--assistant"));
  assert.equal(msgs[0]?.querySelector(".oc-chat__content")?.textContent, "Hello");
  assert.equal(msgs[1]?.querySelector(".oc-chat__content")?.textContent, "Hi there");

  view.dispose();
});

test("messageList: stick-to-bottom follows list growth and the last message extending", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([{ id: "m1", role: "user", content: "One" }]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const list = host.querySelector<HTMLElement>(".oc-chat__list")!;
  const height = { value: 0 };
  metrics(list, height);
  list.scrollTop = 0;

  // List growth while pinned: re-pins to the new bottom.
  height.value = 250;
  messages.update((msgs) => [...msgs, { id: "m2", role: "assistant", content: "Two" }]);
  await settle();
  assert.equal(list.scrollTop, 250);

  // The LAST message's text extends (the streaming case): still pinned.
  height.value = 320;
  messages.update((msgs) => [
    ...msgs.slice(0, -1),
    { id: "m2", role: "assistant", content: "Two, and more words arriving" },
  ]);
  await settle();
  assert.equal(list.scrollTop, 320);
  assert.equal(
    list.querySelectorAll(".oc-chat__msg").length,
    2,
    "unchanged message keeps its node",
  );

  view.dispose();
});

test("messageList: stops following when scrolled up; jump button re-pins", async () => {
  const { host, window, fire } = setup();
  const messages = signal<ChatMessage[]>([
    { id: "m1", role: "user", content: "One" },
    { id: "m2", role: "assistant", content: "Two" },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const list = host.querySelector<HTMLElement>(".oc-chat__list")!;
  const jump = host.querySelector<HTMLButtonElement>(".oc-chat-jump")!;
  assert.equal(jump.hasAttribute("hidden"), true, "pinned: no jump affordance");

  const height = { value: 400 };
  metrics(list, height);

  // User scrolls up: the pin breaks and the affordance shows.
  list.scrollTop = 0;
  fire(list, new window.Event("scroll"));
  await settle();
  assert.equal(jump.hasAttribute("hidden"), false, "scrolled up: jump affordance shows");

  // Growth while unpinned: the list does NOT follow.
  height.value = 520;
  messages.update((msgs) => [...msgs, { id: "m3", role: "user", content: "Three" }]);
  await settle();
  assert.equal(list.scrollTop, 0, "unpinned: no auto-scroll");

  // The jump button re-pins and scrolls to the bottom.
  userEvent.click(jump);
  await settle();
  assert.equal(list.scrollTop, 520);
  assert.equal(jump.hasAttribute("hidden"), true);

  // Follows again after re-pinning.
  height.value = 600;
  messages.update((msgs) => [...msgs, { id: "m4", role: "assistant", content: "Four" }]);
  await settle();
  assert.equal(list.scrollTop, 600);

  view.dispose();
});

test("messageList: render override (TemplateResult and string) replaces the default message", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([{ id: "m1", role: "assistant", content: "Hello" }]);

  const templated = messageList({
    messages,
    render: (msg) => html`<span class="custom-msg">${msg.content.toUpperCase()}</span>`,
  });
  render(() => templated.result, { container: host });
  assert.equal(host.querySelector(".custom-msg")?.textContent, "HELLO");
  assert.equal(host.querySelector(".oc-chat__msg"), null, "default wrapper not used");

  const stringy = messageList({
    messages,
    render: (msg) => `text:${msg.content}`,
  });
  render(() => stringy.result, { container: host });
  assert.equal(
    [...host.querySelectorAll<HTMLElement>(".oc-chat__msg")].at(-1)?.textContent,
    "text:Hello",
  );

  templated.dispose();
  stringy.dispose();
});

test("messageList: leaving messages are removed", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    { id: "m1", role: "user", content: "One" },
    { id: "m2", role: "assistant", content: "Two" },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  messages.set([{ id: "m1", role: "user", content: "One" }]);
  await settle();
  const msgs = [...host.querySelectorAll(".oc-chat__msg")];
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]?.getAttribute("data-message-id"), "m1");

  view.dispose();
});

test("composer: Enter sends the trimmed value and clears; Shift+Enter does not", async () => {
  const { host, fire, key } = setup();
  const sent: string[] = [];
  const view = composer({ onSend: (text) => void sent.push(text) });
  render(() => view.result, { container: host });

  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  userEvent.type(textarea, "  hi there  ");
  await settle();
  assert.equal(view.value.peek(), "  hi there  ", "value tracks typing");

  fire(textarea, key("Enter"));
  await settle();
  assert.deepEqual(sent, ["hi there"], "trimmed value sent");
  assert.equal(textarea.value, "", "draft cleared after send");
  assert.equal(view.value.peek(), "");

  // Shift+Enter is a newline, not a send.
  userEvent.type(textarea, "line one");
  await settle();
  fire(textarea, key("Enter", { shiftKey: true }));
  await settle();
  assert.deepEqual(sent, ["hi there"], "Shift+Enter does not send");
  assert.equal(view.value.peek(), "line one");

  // Empty (trimmed) drafts never send.
  userEvent.clear(textarea);
  await settle();
  fire(textarea, key("Enter"));
  await settle();
  assert.deepEqual(sent, ["hi there"]);

  view.dispose();
});

test("composer: pending disables sending; send button reflects canSend", async () => {
  const { host, fire, key } = setup();
  const sent: string[] = [];
  const pending = signal(false);
  const view = composer({ onSend: (text) => void sent.push(text), pending });
  render(() => view.result, { container: host });

  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  const send = host.querySelector<HTMLButtonElement>(".oc-composer__send")!;

  userEvent.type(textarea, "hello");
  await settle();
  assert.equal(send.hasAttribute("disabled"), false, "sendable while idle");

  pending.set(true);
  await settle();
  assert.equal(send.hasAttribute("disabled"), true, "disabled while pending");
  assert.equal(send.getAttribute("aria-disabled"), "true");

  fire(textarea, key("Enter"));
  userEvent.click(send);
  await settle();
  assert.deepEqual(sent, [], "pending swallows Enter and clicks");

  pending.set(false);
  userEvent.click(send);
  await settle();
  assert.deepEqual(sent, ["hello"], "sends again once idle");

  view.dispose();
});

test("composer: textarea auto-grows and the slot receives the container", async () => {
  const { host } = setup();
  let slotted: Element | undefined;
  const view = composer({
    onSend: () => {},
    placeholder: "Say something",
    slot: (node) => {
      slotted = node;
    },
  });
  render(() => view.result, { container: host });

  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  assert.equal(textarea.getAttribute("placeholder"), "Say something");
  assert.ok(slotted, "slot called");
  assert.ok(slotted?.classList.contains("oc-composer"), "slot gets the container");
  assert.equal(slotted?.querySelector("textarea"), textarea, "container is the textarea's parent");

  Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 88 });
  userEvent.type(textarea, "grow");
  await settle();
  assert.equal(textarea.style.height, "88px", "height follows scrollHeight");

  view.dispose();
});

test("toolCard: toggle collapses/expands; the status badge flips with the computed", async () => {
  const { host } = setup();
  const status = signal<"running" | "done" | "errored">("running");
  const view = toolCard({
    name: "web_search",
    status,
    args: { query: "ordito" },
    result: { hits: 2 },
  });
  render(() => view.result, { container: host });

  const toggle = host.querySelector<HTMLButtonElement>(".oc-tool__toggle")!;
  const body = host.querySelector<HTMLElement>(".oc-tool__body")!;
  const badge = host.querySelector<HTMLElement>(".oc-tool__badge")!;
  assert.equal(host.querySelector(".oc-tool__name")?.textContent, "web_search");

  // Default JSON renderers.
  assert.ok(body.textContent?.includes('"query": "ordito"'), "args render as JSON text");
  assert.ok(body.textContent?.includes('"hits": 2'), "result renders as JSON text");

  // Badge follows the status computed.
  assert.equal(badge.textContent, "Running");
  assert.ok(badge.classList.contains("oc-tool__badge--running"));
  status.set("done");
  await settle();
  assert.equal(badge.textContent, "Done");
  assert.ok(badge.classList.contains("oc-tool__badge--done"));
  status.set("errored");
  await settle();
  assert.equal(badge.textContent, "Error");
  assert.ok(badge.classList.contains("oc-tool__badge--errored"));

  // Collapse and expand.
  assert.equal(body.hasAttribute("hidden"), false, "starts expanded");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  userEvent.click(toggle);
  await settle();
  assert.equal(body.hasAttribute("hidden"), true, "collapsed");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  userEvent.click(toggle);
  await settle();
  assert.equal(body.hasAttribute("hidden"), false, "expanded again");

  view.dispose();
});

test("toolCard: custom renderArguments/renderResult overrides", async () => {
  const { host } = setup();
  const view = toolCard({
    name: "read_file",
    status: computed(() => "done" as const),
    args: { path: "/tmp/x" },
    result: "contents",
    renderArguments: (args) => html`<em class="custom-args">${String((args as { path: string }).path)}</em>`,
    renderResult: () => "OK",
  });
  render(() => view.result, { container: host });

  assert.equal(host.querySelector(".custom-args")?.textContent, "/tmp/x");
  const payloads = [...host.querySelectorAll(".oc-tool__payload")];
  assert.equal(payloads.length, 2);
  assert.ok(payloads[1]?.textContent?.includes("OK"), "custom result renderer used");
  assert.ok(!host.querySelector(".oc-tool__body")?.textContent?.includes('"path"'), "JSON default replaced");

  view.dispose();
});

test("streamingIndicator: real stream() — pending/streaming labels, cancel mid-stream, done hides", async () => {
  const { host } = setup();

  // A real core stream() over an injected fetch — no network. The fetch
  // settles on a gate the test controls (so "pending" is observable), and
  // the body is a ReadableStream the test drives chunk by chunk.
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      controller = c;
    },
  });
  let releaseFetch!: (response: Response) => void;
  const s = stream({
    fetchImpl: () =>
      new Promise<Response>((resolve) => {
        releaseFetch = resolve;
      }),
  });

  let cancelled = 0;
  const view = streamingIndicator({
    stream: s,
    onCancel: (): void => {
      cancelled += 1;
      s.abort();
    },
  });
  render(() => view.result, { container: host });

  const surface = host.querySelector<HTMLElement>(".oc-stream")!;
  const label = surface.querySelector(".oc-stream__label")!;
  const cancel = host.querySelector<HTMLButtonElement>(".oc-stream__cancel")!;
  assert.equal(surface.hasAttribute("hidden"), true, "idle: nothing shown");

  const sending = s.send("/chat");
  await settle();
  assert.equal(surface.hasAttribute("hidden"), false, "pending shows the indicator");
  assert.equal(label.textContent, "Thinking…", "pending label");
  assert.equal(cancel.hasAttribute("hidden"), false, "cancel visible while pending");

  // The fetch settles: status moves pending → streaming.
  releaseFetch(new Response(body, { status: 200 }));
  await settle();
  controller.enqueue(new TextEncoder().encode("Hello"));
  await settle();
  assert.equal(label.textContent, "Responding…", "streaming label");
  assert.equal(s.text.peek(), "Hello", "chunk flowed through the real stream");

  userEvent.click(cancel);
  await settle();
  assert.equal(cancelled, 1);
  controller.close();
  await sending;
  await settle();
  assert.equal(s.status.peek(), "done", "abort lands on done");
  assert.equal(surface.hasAttribute("hidden"), true, "done hides the indicator");

  view.dispose();
  s.dispose();
});