/**
 * Compiler tests — parse.ts is pure string processing, so these run in
 * plain Node with no DOM. Rendering/equivalence lives in compile-dom.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseMarkup,
  type Program,
  type ElementNode,
} from "../src/compiler/parse.ts";

const S = "\uE000";

/** Narrow a node to an element with the expected tag. */
function element(node: Program[number] | undefined, tag: string): ElementNode {
  assert.ok(node !== undefined, `expected a <${tag}> node`);
  assert.equal(node.kind, "element", `expected <${tag}>, got ${node.kind}`);
  const el = node as ElementNode;
  assert.equal(el.tag, tag);
  return el;
}

test("empty markup parses to an empty program", () => {
  assert.deepEqual(parseMarkup(""), []);
});

test("parses a rich fixture: nesting, attrs, slots, void and self-closing", () => {
  const markup =
    `<section class="${S}0${S}" data-mode='dark' id=outer>` +
    `<h1>hello ${S}1${S}, world</h1> ` +
    `<input value="${S}2${S}" disabled />` +
    `<br>` +
    `<ul><li>${S}3${S}</li></ul>` +
    `</section>`;
  const program = parseMarkup(markup);

  assert.equal(program.length, 1);
  const section = element(program[0], "section");
  assert.deepEqual(section.attrs, [
    ["class", `${S}0${S}`],
    ["data-mode", "dark"],
    ["id", "outer"],
  ]);
  // children: <h1>, text " ", <input>, <br>, <ul>
  assert.equal(section.children.length, 5);

  const h1 = element(section.children[0], "h1");
  assert.deepEqual(h1.children, [
    { kind: "text", text: "hello " },
    { kind: "slot", index: 1 },
    { kind: "text", text: ", world" },
  ]);

  const input = element(section.children[2], "input");
  assert.deepEqual(input.attrs, [
    ["value", `${S}2${S}`],
    ["disabled", ""], // boolean attribute
  ]);
  assert.deepEqual(input.children, []);

  const br = element(section.children[3], "br");
  assert.deepEqual(br.children, []); // void element

  const ul = element(section.children[4], "ul");
  const li = element(ul.children[0], "li");
  assert.deepEqual(li.children, [{ kind: "slot", index: 3 }]);
});

test("self-closing tags produce childless elements", () => {
  const [span] = parseMarkup(`<div><span/></div>`);
  const div = element(span, "div");
  const inner = element(div.children[0], "span");
  assert.deepEqual(inner.children, []);
});

test("entity-laden text is left as-is (no decoding in v0.2)", () => {
  const [p] = parseMarkup(`<p>a &amp; b &copy; &lt;tag&gt;</p>`);
  const para = element(p, "p");
  assert.deepEqual(para.children, [
    { kind: "text", text: "a &amp; b &copy; &lt;tag&gt;" },
  ]);
});

test("attribute values may contain quotes of the other kind", () => {
  const [div] = parseMarkup(`<div title="he said 'hi'" data-x='say "bye"'>x</div>`);
  const el = element(div, "div");
  assert.deepEqual(el.attrs, [
    ["title", "he said 'hi'"],
    ["data-x", 'say "bye"'],
  ]);
});

test("sentinel indices are literal, not ordered by position", () => {
  const program = parseMarkup(`<p>${S}5${S} then ${S}1${S}</p>`);
  const [p] = program;
  const para = element(p, "p");
  assert.deepEqual(para.children, [
    { kind: "slot", index: 5 },
    { kind: "text", text: " then " },
    { kind: "slot", index: 1 },
  ]);
});

test("multiple top-level roots are kept in order", () => {
  const program = parseMarkup(`<b>bold</b> middle <i>italic</i>`);
  assert.deepEqual(
    program.map((n) => (n.kind === "element" ? `<${n.tag}>` : n.kind)),
    ["<b>", "text", "<i>"],
  );
});

test("unclosed tag throws", () => {
  assert.throws(() => parseMarkup(`<div><span>x</span>`), /unclosed tag <div>/);
});

test("mismatched closing tag throws", () => {
  assert.throws(
    () => parseMarkup(`<div><span>x</div>`),
    /mismatched closing tag <\/div> \(open tag is <span>\)/,
  );
});

test("stray closing tag throws", () => {
  assert.throws(() => parseMarkup(`<p>hi</p></p>`), /stray closing tag/);
});

test("unterminated attribute value throws", () => {
  assert.throws(
    () => parseMarkup(`<div class="oops></div>`),
    /unterminated attribute value for "class"/,
  );
});

test("partial attribute interpolation throws", () => {
  assert.throws(
    () => parseMarkup(`<div class="a${S}0${S}b">x</div>`),
    /only whole-attribute interpolations/,
  );
  // unquoted values too
  assert.throws(
    () => parseMarkup(`<div class=${S}0${S}b>x</div>`),
    /only whole-attribute interpolations/,
  );
});

test("attribute-name interpolation throws", () => {
  assert.throws(
    () => parseMarkup(`<div ${S}0${S}>x</div>`),
    /interpolating an attribute name/,
  );
});

test("tag interpolation throws", () => {
  assert.throws(
    () => parseMarkup(`<${S}0${S}>x</${S}0${S}>`),
    /interpolating a tag\/element/,
  );
});

test("malformed (unpaired) sentinel in text throws", () => {
  assert.throws(
    () => parseMarkup(`<p>${S}nope${S}</p>`),
    /malformed interpolation marker/,
  );
});

test("comments and doctypes are rejected", () => {
  assert.throws(() => parseMarkup(`<!-- note -->`), /comments and doctypes/);
  assert.throws(() => parseMarkup(`<!doctype html>`), /comments and doctypes/);
});