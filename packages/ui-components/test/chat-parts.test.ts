/**
 * chat kit rich content parts (#115): the default parts render
 * (thinking → collapsed <details>, image → <img>, tool → renderTool slot
 * feeding toolCard(), text → text), parts-present-wins-over-content, the
 * content-only path staying byte-identical, the streaming tail (a growing
 * trailing text part) reconciling, and a custom `render` still overriding.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { html, signal } from "@orditojs/core";
import { setup } from "./helpers.ts";
import { render, settle } from "@orditojs/core/testing";
import {
  messageList,
  toolCard,
  type ChatMessage,
} from "../src/chat.ts";

/** Give an element simulated scroll metrics (jsdom has no layout). */
function metrics(el: Element, scrollHeight: { value: number }): void {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight.value });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
}

test("messageList parts: thinking renders as a collapsed <details>; collapsed:false opens it", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [
        { kind: "thinking", text: "pondering the answer" },
        { kind: "thinking", text: "shown expanded", collapsed: false },
      ],
    },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const blocks = [...host.querySelectorAll<HTMLElement>("details.oc-chat__thinking")];
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.hasAttribute("open"), false, "collapsed by default");
  assert.equal(blocks[0]?.textContent?.includes("pondering the answer"), true);
  assert.equal(blocks[1]?.hasAttribute("open"), true, "collapsed:false renders open");
  assert.equal(blocks[1]?.textContent?.includes("shown expanded"), true);

  view.dispose();
});

test("messageList parts: image renders as <img> with src/alt through attribute slots", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [
        { kind: "image", src: "https://example.com/a.png", alt: "a chart" },
        { kind: "image", src: "https://example.com/b.png" },
      ],
    },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const imgs = [...host.querySelectorAll<HTMLImageElement>("img.oc-chat__image")];
  assert.equal(imgs.length, 2);
  assert.equal(imgs[0]?.getAttribute("src"), "https://example.com/a.png");
  assert.equal(imgs[0]?.getAttribute("alt"), "a chart");
  assert.equal(imgs[1]?.hasAttribute("alt"), false, "no alt: the attribute is stripped, not empty");

  view.dispose();
});

test("messageList parts: text part renders as text; the full parts sequence keeps order", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [
        { kind: "thinking", text: "first think" },
        { kind: "text", text: "hello " },
        { kind: "image", src: "/x.png", alt: "x" },
        { kind: "text", text: "world" },
      ],
    },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const content = host.querySelector(".oc-chat__content")!;
  const spans = [...content.querySelectorAll<HTMLElement>("span.oc-chat__text")];
  assert.equal(spans.length, 2);
  assert.equal(spans[0]?.textContent, "hello ");
  assert.equal(spans[1]?.textContent, "world");
  // Order: thinking, text, image, text — as children of the content box.
  const kinds = [...content.children].map((el) => el.tagName.toLowerCase() === "details" ? "thinking" : el.tagName === "IMG" ? "image" : "text");
  assert.deepEqual(kinds, ["thinking", "text", "image", "text"]);
  // Text is inserted as text, never parsed as HTML.
  assert.equal(content.querySelector("b, script"), null);

  view.dispose();
});

test("messageList parts: tool renders via the renderTool slot feeding toolCard()", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [
        { kind: "tool", call: { name: "web_search", args: { query: "ordito" } }, result: { hits: 2 } },
      ],
    },
  ]);
  const view = messageList({
    messages,
    renderTool: (part) => {
      const call = part.call as { name: string; args: unknown };
      return toolCard({
        name: call.name,
        status: part.result === undefined ? signal("running") : signal("done"),
        args: call.args,
        result: part.result,
      }).result;
    },
  });
  render(() => view.result, { container: host });

  assert.ok(host.querySelector(".oc-tool")!, "the slot fed the kit's toolCard");
  assert.equal(host.querySelector(".oc-tool__name")?.textContent, "web_search");
  const payloads = [...host.querySelectorAll(".oc-tool__payload")].map((el) => el.textContent ?? "");
  assert.ok(payloads.some((t) => t.includes('"query": "ordito"')), "args rendered");
  assert.ok(payloads.some((t) => t.includes('"hits": 2')), "result rendered");
  assert.equal(host.querySelector("details.oc-chat__tool"), null, "default fallback not used");

  view.dispose();
});

test("messageList parts: tool without a renderTool slot falls back to JSON <details>", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [{ kind: "tool", call: { name: "f", args: 1 }, result: "ok" }],
    },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const details = host.querySelector<HTMLDetailsElement>("details.oc-chat__tool")!;
  assert.ok(details, "fallback details rendered");
  assert.equal(details.hasAttribute("open"), false, "collapsed");
  assert.ok(details.textContent?.includes('"name": "f"'), "call pretty-printed");
  assert.ok(details.textContent?.includes("ok"), "result present");

  view.dispose();
});

test("messageList parts: parts win over content; content-only path is unchanged", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    { id: "m1", role: "user", content: "plain old message" },
    {
      id: "m2",
      role: "assistant",
      content: "THIS TEXT MUST NOT RENDER",
      parts: [{ kind: "text", text: "the parts render instead" }],
    },
  ]);
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const msgs = [...host.querySelectorAll<HTMLElement>(".oc-chat__msg")];
  assert.equal(msgs.length, 2);
  // Content-only: exactly the old shape — one text-bearing content box.
  assert.equal(msgs[0]?.querySelector(".oc-chat__content")?.textContent, "plain old message");
  assert.equal(msgs[0]?.querySelector("details, img, .oc-chat__text"), null, "no parts markup");
  // Parts present: the parts win; the content string is not rendered.
  assert.equal(msgs[1]?.querySelector(".oc-chat__text")?.textContent, "the parts render instead");
  assert.equal(host.textContent?.includes("THIS TEXT MUST NOT RENDER"), false);

  view.dispose();
});

test("messageList parts: the streaming tail (growing trailing text part) reconciles and re-pins", async () => {
  const { host } = setup();
  const tail = (text: string): ChatMessage[] => [
    { id: "m1", role: "user", content: "question" },
    {
      id: "m2",
      role: "assistant",
      content: "",
      parts: [
        { kind: "thinking", text: "settled reasoning" },
        { kind: "text", text },
      ],
    },
  ];
  const messages = signal<ChatMessage[]>(tail("Hel"));
  const view = messageList({ messages });
  render(() => view.result, { container: host });

  const list = host.querySelector<HTMLElement>(".oc-chat__list")!;
  const height = { value: 0 };
  metrics(list, height);
  list.scrollTop = 0;
  assert.equal(host.querySelector(".oc-chat__text")?.textContent, "Hel");

  // Stream tick: only the trailing text part grows; the entry re-renders
  // and the pinned list follows to the new bottom.
  height.value = 250;
  messages.set(tail("Hello, world"));
  await settle();
  assert.equal(host.querySelector(".oc-chat__text")?.textContent, "Hello, world", "tail re-rendered");
  assert.equal(list.scrollTop, 250, "stick-to-bottom follows the tail");

  // The thinking part is unchanged: after the re-render it still shows the
  // settled text (whole-entry re-render keeps every part intact).
  assert.equal(host.querySelector("details.oc-chat__thinking")?.textContent?.includes("settled reasoning"), true);

  // An identical parts array (same strings) is a no-op: reconciliation
  // keeps the entry (node identity preserved).
  const before = host.querySelector(".oc-chat__msg--assistant");
  messages.set(tail("Hello, world"));
  await settle();
  assert.equal(host.querySelector(".oc-chat__msg--assistant"), before, "unchanged parts keep the node");

  view.dispose();
});

test("messageList parts: a custom render still overrides the parts default", async () => {
  const { host } = setup();
  const messages = signal<ChatMessage[]>([
    {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [
        { kind: "thinking", text: "hidden by the custom render" },
        { kind: "text", text: "kept" },
      ],
    },
  ]);
  const view = messageList({
    messages,
    render: (msg) => html`<span class="custom-parts">${
      (msg.parts ?? [])
        .filter((p): p is { kind: "text"; text: string } => p.kind === "text")
        .map((p) => p.text)
        .join("")
    }</span>`,
    renderTool: () => {
      throw new Error("renderTool must not run when render overrides");
    },
  });
  render(() => view.result, { container: host });

  assert.equal(host.querySelector(".custom-parts")?.textContent, "kept");
  assert.equal(host.querySelector("details.oc-chat__thinking"), null, "default parts render bypassed");
  assert.equal(host.querySelector(".oc-chat__msg"), null, "default wrapper not used");

  view.dispose();
});