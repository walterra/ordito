/**
 * filament compiler — a minimal HTML parser for template markup.
 *
 * Pure string processing: no DOM, no DOMParser. The output is a program IR
 * that {@link compile.ts} instantiates into DOM nodes.
 *
 * Scope (v0.2):
 * - Well-formed markup only: tags, quoted (or unquoted) attributes and text.
 *   No implicit tag closing (`<div><span>x` is an error), no comments or
 *   doctypes, and a `<` in text that does not start a tag is an error.
 * - Void elements (`br`, `img`, `input`, ...) and explicit self-closing
 *   tags (`<span/>`) produce childless elements.
 * - Text is kept verbatim: HTML entities are NOT decoded in v0.2 (documented;
 *   they survive into the DOM exactly as written).
 * - Interpolation markers are the same sentinels the runtime uses:
 *   `\uE000N\uE000`. In text they become {@link SlotNode} markers; a whole
 *   attribute value made of a sentinel stays as the attribute's value (a
 *   slot the compiler resolves against the values array). Partial attribute
 *   interpolation and tag/attribute-name interpolation throw.
 */

/** Private-use sentinel wrapping each interpolation index (same as the runtime). */
const SENTINEL = "\uE000";
const SENTINEL_RE = /\uE000(\d+)\uE000/g;
const SENTINEL_FULL_RE = /^\uE000(\d+)\uE000$/;

/** A parsed element: its tag, attributes, and nested program. */
export interface ElementNode {
  kind: "element";
  tag: string;
  attrs: Array<[name: string, value: string]>;
  children: Program;
}

/** A run of literal text (entities are not decoded). */
export interface TextNode {
  kind: "text";
  text: string;
}

/** An interpolation point; `index` is the position in the values array. */
export interface SlotNode {
  kind: "slot";
  index: number;
}

/**
 * A parsed document body: elements and text at any level. Slots appear
 * among the children; an attribute slot is an attribute whose whole value is
 * the sentinel (see {@link ElementNode.attrs}).
 */
export type Program = Array<ElementNode | TextNode | SlotNode>;

/** Elements the HTML spec allows without a closing tag. */
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const TAG_NAME_CHAR = /[A-Za-z0-9-]/;
const ATTR_NAME_STOP = /[\s=/>]/;
const UNQUOTED_VALUE_STOP = /[\s>]/;
const IS_SPACE = /\s/;

/** Append literal text, splitting out any interpolation markers as slots. */
function appendText(target: Program, raw: string): void {
  if (raw.length === 0) return;
  let last = 0;
  let match: RegExpExecArray | null;
  SENTINEL_RE.lastIndex = 0;
  while ((match = SENTINEL_RE.exec(raw)) !== null) {
    pushTextPiece(target, raw.slice(last, match.index));
    target.push({ kind: "slot", index: Number(match[1]) });
    last = match.index + match[0].length;
  }
  if (last < raw.length) pushTextPiece(target, raw.slice(last));
}

/** Push one literal text piece, rejecting unpaired sentinels. */
function pushTextPiece(target: Program, piece: string): void {
  if (piece.length === 0) return;
  if (piece.includes(SENTINEL)) {
    throw new Error(
      "filament: malformed interpolation marker in text (unpaired \\uE000)",
    );
  }
  target.push({ kind: "text", text: piece });
}

/** Validate a non-slot attribute value: whole sentinels only. */
function checkAttrValue(name: string, tag: string, value: string): void {
  if (SENTINEL_FULL_RE.test(value)) return;
  if (value.includes(SENTINEL)) {
    throw new Error(
      `filament: only whole-attribute interpolations are supported (got a partial one in "${name}" of <${tag}>)`,
    );
  }
}

/**
 * Parse `markup` into a {@link Program}. Throws on malformed markup:
 * unclosed or mismatched tags, stray closing tags, unterminated attribute
 * values, and any interpolation that is not a whole value or whole text
 * position. Never touches the DOM.
 */
export function parseMarkup(markup: string): Program {
  const root: Program = [];
  /** Open elements, outermost first; each owns its children array. */
  const stack: Array<{ tag: string; children: Program }> = [];
  let text = "";
  let i = 0;

  const at = (index: number): string => markup[index] ?? "";
  const current = (): Program => {
    const top = stack[stack.length - 1];
    return top === undefined ? root : top.children;
  };
  const flushText = (): void => {
    if (text.length > 0) {
      appendText(current(), text);
      text = "";
    }
  };
  const skipSpace = (j: number): number => {
    let next = j;
    while (next < markup.length && IS_SPACE.test(at(next))) next += 1;
    return next;
  };

  /** Parse the tag starting at `lt` (the `<`); return the index after it. */
  const readTag = (lt: number): number => {
    const next = at(lt + 1);

    if (next === SENTINEL) {
      throw new Error(
        "filament: interpolating a tag/element is not supported in v0.2",
      );
    }

    if (next === "/") {
      let j = lt + 2;
      let name = "";
      while (j < markup.length && TAG_NAME_CHAR.test(at(j))) {
        name += at(j);
        j += 1;
      }
      if (name.length === 0) {
        throw new Error("filament: expected a tag name after '</'");
      }
      j = skipSpace(j);
      if (at(j) !== ">") {
        throw new Error(`filament: malformed closing tag </${name}>`);
      }
      flushText(); // text before </tag> belongs to the element being closed
      const top = stack[stack.length - 1];
      if (top === undefined) {
        throw new Error(`filament: stray closing tag </${name}> (no matching open tag)`);
      }
      if (top.tag !== name) {
        throw new Error(
          `filament: mismatched closing tag </${name}> (open tag is <${top.tag}>)`,
        );
      }
      stack.pop();
      return j + 1;
    }

    if (!/[A-Za-z]/.test(next)) {
      if (next === "!" || next === "?") {
        throw new Error(
          "filament: comments and doctypes are not supported in v0.2 (provide well-formed markup)",
        );
      }
      throw new Error(
        `filament: invalid markup at position ${lt} (expected a tag name after '<')`,
      );
    }

    let j = lt + 1;
    let tag = "";
    while (j < markup.length && TAG_NAME_CHAR.test(at(j))) {
      tag += at(j);
      j += 1;
    }

    const attrs: Array<[name: string, value: string]> = [];
    let selfClosing = false;
    let closed = false;

    while (j < markup.length) {
      j = skipSpace(j);
      if (j >= markup.length) break;
      const c = at(j);
      if (c === ">") {
        j += 1;
        closed = true;
        break;
      }
      if (c === "/") {
        if (at(j + 1) === ">") {
          selfClosing = true;
          j += 2;
          closed = true;
          break;
        }
        j += 1; // stray slash inside a tag
        continue;
      }

      // Attribute name.
      let name = "";
      while (j < markup.length && !ATTR_NAME_STOP.test(at(j))) {
        name += at(j);
        j += 1;
      }
      if (name.includes(SENTINEL)) {
        throw new Error(
          "filament: interpolating an attribute name is not supported in v0.2",
        );
      }
      if (name.length === 0) {
        throw new Error(`filament: invalid attribute in <${tag}> at position ${j}`);
      }

      // Optional value: quoted, unquoted, or a boolean attribute ("").
      let value = "";
      j = skipSpace(j);
      if (at(j) === "=") {
        j = skipSpace(j + 1);
        const quote = at(j);
        if (quote === '"' || quote === "'") {
          j += 1;
          let raw = "";
          while (j < markup.length && at(j) !== quote) {
            raw += at(j);
            j += 1;
          }
          if (j >= markup.length) {
            throw new Error(
              `filament: unterminated attribute value for "${name}" in <${tag}>`,
            );
          }
          j += 1;
          value = raw;
        } else {
          while (j < markup.length && !UNQUOTED_VALUE_STOP.test(at(j))) {
            value += at(j);
            j += 1;
          }
        }
      }
      checkAttrValue(name, tag, value);
      attrs.push([name, value]);
    }

    if (!closed) {
      throw new Error(
        `filament: unexpected end of markup inside <${tag}> (missing '>')`,
      );
    }

    flushText();
    const element: ElementNode = { kind: "element", tag, attrs, children: [] };
    current().push(element);
    if (!selfClosing && !VOID_TAGS.has(tag)) {
      stack.push({ tag, children: element.children });
    }
    return j;
  };

  while (i < markup.length) {
    const lt = markup.indexOf("<", i);
    if (lt === -1) {
      text += markup.slice(i);
      break;
    }
    text += markup.slice(i, lt);
    i = readTag(lt);
  }
  flushText();

  const unclosed = stack[0];
  if (unclosed !== undefined) {
    throw new Error(
      `filament: unclosed tag <${unclosed.tag}> at end of markup`,
    );
  }
  return root;
}