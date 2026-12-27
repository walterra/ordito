/**
 * filament ssr — server-side serialization of rendered templates.
 *
 * {@link renderToString} turns a {@link TemplateResult}'s fragment into an
 * HTML string. It makes no assumptions about script execution: event
 * listeners are never serialized, and the output is safe to insert via
 * innerHTML or DOMParser (script content is data, not executable code).
 */

import type { TemplateResult } from "../dom/template.ts";

/** Node kinds used here (DOM constants, spelled locally — no DOM access). */
const ELEMENT = 1;
const TEXT = 3;
const COMMENT = 8;

/** HTML void elements: serialized without a closing tag. */
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttrValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Serialize one element, via `outerHTML` when the platform provides it. */
function serializeElement(element: Element): string {
  // jsdom and browsers expose outerHTML on Element; duck-type so runtimes
  // without it fall through to the manual path below.
  const maybeHtml = (element as Element & { outerHTML?: unknown }).outerHTML;
  if (typeof maybeHtml === "string") return maybeHtml;

  const tag = element.tagName.toLowerCase();
  let out = `<${tag}`;
  for (const name of element.getAttributeNames()) {
    out += ` ${name}="${escapeAttrValue(element.getAttribute(name) ?? "")}"`;
  }
  if (VOID_ELEMENTS.has(tag)) return `${out}>`;
  out += ">";
  for (const child of Array.from(element.childNodes)) out += serializeChild(child);
  return `${out}</${tag}>`;
}

function serializeChild(node: Node): string {
  if (node.nodeType === TEXT) return escapeText(node.textContent ?? "");
  if (node.nodeType === COMMENT) return `<!--${node.textContent ?? ""}-->`;
  if (node.nodeType === ELEMENT) return serializeElement(node as Element);
  return ""; // doctype and other node kinds never occur inside a fragment
}

/**
 * Serialize a rendered template to an HTML string: the fragment's children
 * are concatenated, attributes and text are escaped (via `Element.outerHTML`
 * where available, manual serialization otherwise). Does not mutate the
 * fragment and does not dispose it — the result stays live and interactive.
 *
 * Note: DOM properties set by bindings (e.g. `<input value=signal>` writes
 * the property, not the attribute) are not reflected in the output; only the
 * attribute state of the tree is serialized.
 */
export function renderToString(result: TemplateResult): string {
  let out = "";
  for (const child of Array.from(result.fragment.childNodes)) {
    out += serializeChild(child);
  }
  return out;
}