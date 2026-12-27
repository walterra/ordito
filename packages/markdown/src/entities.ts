/**
 * Entity decoding for serialized HTML.
 *
 * `rehype-stringify` escapes `&`, `<`, `>` in text and `&`, `"` in attribute
 * values as character references. Core's compiler keeps text and attribute
 * values verbatim (it does not decode entities — documented in its parser),
 * so the escaped forms would otherwise land in the DOM exactly as written.
 * The compiled fragment is therefore walked once per invocation and every
 * text node and attribute value is decoded here.
 *
 * The decoder covers the references the serializer emits (`&amp;`, `&lt;`,
 * `&gt;`, `&quot;`) plus `&apos;` and `&nbsp;` for hand-written markup, and
 * numeric references (`&#38;`, `&#x26;`). Unknown references are left
 * verbatim. Decoding is not recursive: one pass, no re-scanning, so
 * `&amp;amp;` (an escaped literal `&amp;`) decodes to `&amp;`, once.
 */

/** Named references handled here; everything else falls through. */
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/** Matches a character reference: named, decimal numeric, or hex numeric. */
const REFERENCE_RE = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

function decodeNumeric(body: string): string {
  const isHex = body[1] === "x" || body[1] === "X";
  const code = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    // Lone surrogates and invalid code points produce no character.
    return "";
  }
}

/**
 * Decode HTML character references in one pass. Text with no `&` is returned
 * unchanged (the common case: cached lookups skip the regex entirely).
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(REFERENCE_RE, (match, body: string) => {
    if (body.startsWith("#")) {
      const decoded = decodeNumeric(body);
      return decoded === "" ? match : decoded;
    }
    const named = NAMED[body];
    return named === undefined ? match : named;
  });
}

/**
 * Decode character references in a freshly compiled fragment: every text
 * node's content and every attribute value of every element. Runs on the
 * result of a compiled factory invocation (the nodes are always fresh), so
 * the single decode pass is exactly correct.
 */
export function decodeFragment(fragment: DocumentFragment): void {
  const visit = (node: Node): void => {
    if (node.nodeType === 3 /* TEXT */) {
      const text = node.nodeValue;
      if (text !== null && text.includes("&")) node.nodeValue = decodeEntities(text);
    } else if (node.nodeType === 1 /* ELEMENT */) {
      const element = node as Element;
      for (const name of element.getAttributeNames()) {
        const value = element.getAttribute(name);
        if (value !== null && value.includes("&")) {
          element.setAttribute(name, decodeEntities(value));
        }
      }
    }
    for (const child of Array.from(node.childNodes)) visit(child);
  };
  for (const child of Array.from(fragment.childNodes)) visit(child);
}