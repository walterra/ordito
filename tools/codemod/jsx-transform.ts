/**
 * tools/codemod/jsx-transform.ts — the mechanical JSX → html-template transform.
 *
 * Companion to transform.ts (the hooks pass): parses TSX with the TypeScript
 * compiler API (dev tooling only — `src/` stays dependency-free) and rewrites
 * JSX into ordito `html` tagged templates via precise string surgery on the
 * original source text. Composition order (as the CLI wires it): the hooks
 * pass runs first, the JSX pass after, so hook renames inside handlers and
 * children are already applied when the templates are emitted (and both
 * passes share a single `"@orditojs/core"` import).
 *
 * Mechanical mappings (the whole contract):
 *
 * | JSX                                  | ordito                                        |
 * | ------------------------------------ | --------------------------------------------- |
 * | `<div>…</div>` (static, nested)      | `` html`<div>…</div>` `` (fragment roots too) |
 * | `<br/>`, `<input/>` (self-closing)   | `` html`<br />` `` — void/self-closing markup |
 * | `{expr}` child                       | `${expr}` template substitution               |
 * | `{<el/>}` child (pure element)       | inlined directly into the template text       |
 * | `{cond && <el/>}` child              | `` ${cond ? html`…` : ""} ``                  |
 * | `className` / `htmlFor`              | `class` / `for`                               |
 * | `onClick={fn}`                       | `onclick=${fn}` (plain function → listener)   |
 * | `<input value={sig}>` / textarea     | `value=${sig}` — two-way per the binding rules|
 * | `checked={x}` / `disabled={x}`       | attribute bindings; shorthand → `${true}`     |
 * | `style={{ color: "red" }}`           | static object → `style="color: red;"`         |
 * | `items.map((i) => <el key={i.id} …>)`| `keyed(items, { key: (i) => i.id }, (i) => html`…`)` |
 *
 * Debt (reported as `"line: message"`, marked in code with an
 * `// ordito-debt:` comment above the enclosing statement):
 *
 * - `{...spread}` attributes — not mechanically mappable; removed.
 * - `ref=`, `dangerouslySetInnerHTML=`, stray `key=` — removed.
 * - dynamic `style=` expressions — removed (static objects are converted).
 * - `on*Capture` props — no html equivalent; removed.
 * - `<Ctx.Consumer>` context consumers — left untouched (context bridging is
 *   manual, consistent with the hooks pass).
 * - `createPortal(...)` subtrees — left untouched.
 * - component usages (uppercase or dotted tags): left untouched at root and
 *   expression positions, removed at child positions.
 * - keyed `.map(…)` shapes that don't match `(item) => <el key={…} …>` with a
 *   single identifier parameter — left untouched.
 * - controlled inputs: `value` + `onChange` on input/textarea — transformed
 *   (two-way binding + listener), but flagged for manual review.
 *
 * The transform is idempotent: running it on its own output is a no-op (debt
 * shapes re-report the same debt, transformed shapes no longer match).
 */
import ts from "typescript";
import type { TransformResult } from "./transform.ts";

// ---------------------------------------------------------------- messages

const SPREAD_DEBT =
  "spread attribute cannot be mapped mechanically; removed — write the attributes out explicitly";
const REF_DEBT = "ref={...} removed; wiring refs into the DOM is manual work";
const DANGEROUS_DEBT =
  "dangerouslySetInnerHTML removed; set innerHTML manually inside an effect";
const KEY_DEBT = "key={...} removed; use keyed(...) for lists that reconcile by identity";
const STYLE_DEBT = "dynamic style= removed; convert the style object to CSS text manually";
const CAPTURE_DEBT = "on*Capture props have no html-template equivalent; removed";
const CONTEXT_CONSUMER_DEBT =
  "context consumer left untouched; build the context as a signal and read it with .get()";
const PORTAL_DEBT = "createPortal left untouched; portalling outside the template tree is manual work";
const CONTROLLED_DEBT =
  "controlled input: ordito value bindings are two-way; check the onChange handler against it";
const KEYED_SHAPE_DEBT =
  "keyed .map(...) left untouched; keyed() needs (item) => <el key={...} …> with one identifier parameter";
const KEYED_INDEX_DEBT =
  "keyed .map(...) callback uses extra parameters; left untouched — keyed() passes only the item";

/** Debt for a component left byte-for-byte intact (root / expression position). */
function componentLeaveDebt(name: string): string {
  return `component <${name}> left untouched; convert manually to component() + html`;
}

/** Debt for a component sitting in a child position of a transformed element. */
function componentChildDebt(name: string): string {
  return `component <${name}> as child cannot be inlined into an html template; removed`;
}

/** CSS properties React does not append "px" to for numeric values. */
const UNITLESS_PROPS = new Set([
  "columnCount",
  "fillOpacity",
  "flex",
  "flexGrow",
  "flexShrink",
  "fontWeight",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "widows",
  "zIndex",
  "zoom",
]);

/** HTML elements whose `value` attribute binds two-way in ordito. */
const TWO_WAY_TAGS = new Set(["input", "textarea"]);

// ----------------------------------------------------------------- result

/** A `.map(…)` plan: rewrite to `keyed(…)`, or leave the subtree untouched. */
type KeyedPlan = { readonly kind: "keyed"; readonly text: string } | { readonly kind: "leave" };

/** A pending source replacement (or zero-width insertion when start === end). */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Transforms JSX source into ordito `html` templates. Mechanical and
 * defensive: patterns the transform cannot safely rewrite are left
 * byte-for-byte intact (or the offending attribute removed) and reported in
 * {@link TransformResult.debts} as `"line: message"`.
 */
export function transformJsx(source: string, fileName = "input.tsx"): TransformResult {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits: Edit[] = [];
  const debts: { line: number; message: string }[] = [];
  const debtKeys = new Set<string>();
  const commentedLines = new Set<number>();
  /** Nodes consumed by an enclosing keyed-map rewrite (skipped as roots). */
  const handled = new Set<ts.Node>();
  let usedHtml = false;
  let usedKeyed = false;

  // ------------------------------------------------------------ debt basics

  const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;

  function addDebt(node: ts.Node, message: string): void {
    const line = lineOf(node.getStart(sf));
    const key = `${line}: ${message}`;
    if (!debtKeys.has(key)) {
      debtKeys.add(key);
      debts.push({ line, message });
    }
  }

  function topStatement(node: ts.Node): ts.Node {
    let cur: ts.Node = node;
    while (cur.parent && !ts.isStatement(cur.parent)) cur = cur.parent;
    return cur.parent ?? cur;
  }

  /**
   * True when the lines directly above `statementStart` already carry this
   * exact debt marker (idempotence: a previous pass marked the statement).
   */
  function alreadyMarked(statementStart: number, message: string): boolean {
    let end = statementStart;
    for (let i = 0; i < 4 && end > 0; i++) {
      const nl = source.lastIndexOf("\n", end - 1);
      const lineStart = nl < 0 ? 0 : source.lastIndexOf("\n", nl - 1) + 1;
      const line = source.slice(lineStart, nl < 0 ? end : nl).trim();
      if (line.startsWith("// ordito-debt:") && line.includes(message)) return true;
      if (line !== "") return false;
      end = lineStart;
    }
    return false;
  }

  /** Records a debt and inserts a `// ordito-debt:` comment above the statement. */
  function addDebtComment(node: ts.Node, message: string): void {
    addDebt(node, message);
    const start = topStatement(node).getStart(sf);
    const pos = sf.getPositionOfLineAndCharacter(lineOf(start) - 1, 0);
    if (commentedLines.has(pos)) return;
    // Idempotence: a previous pass already marked this statement.
    if (alreadyMarked(start, message)) {
      commentedLines.add(pos);
      return;
    }
    commentedLines.add(pos);
    const prefix = source.slice(pos, start);
    const indent = /^\s*$/.test(prefix) ? prefix : "";
    edits.push({ start: pos, end: pos, text: `${indent}// ordito-debt: ${message}\n` });
  }

  // ------------------------------------------------------------ JSX queries

  /** True for element, fragment and self-closing JSX nodes. */
  function isJsxRenderable(
    node: ts.Node,
  ): node is ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement {
    return (
      ts.isJsxElement(node) || ts.isJsxFragment(node) || ts.isJsxSelfClosingElement(node)
    );
  }

  /** The written tag expression, or null for fragments. */
  function tagExpression(
    node: ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement,
  ): ts.JsxTagNameExpression | null {
    if (ts.isJsxFragment(node)) return null;
    return ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
  }

  /** The written tag name (`<div>`, `<Foo.Bar>`; fragments as `<>`). */
  function tagNameText(node: ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement): string {
    const tag = tagExpression(node);
    return tag === null ? "<>" : tag.getText();
  }

  /** Component-like tags: uppercase identifiers and any dotted/member name. */
  function isComponentLike(node: ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement): boolean {
    const tag = tagExpression(node);
    if (tag === null) return false; // fragments are never components
    if (!ts.isIdentifier(tag)) return true; // member name (<Foo.Bar>)
    return /^[A-Z]/.test(tag.text);
  }

  /** True when `node` sits inside a `createPortal(…)` call. */
  function insideCreatePortal(node: ts.Node): boolean {
    let p: ts.Node | undefined = node.parent;
    while (p !== undefined && !ts.isSourceFile(p)) {
      if (ts.isCallExpression(p)) {
        const callee = p.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : "";
        if (name === "createPortal") return true;
      }
      p = p.parent;
    }
    return false;
  }

  /** Consumer-aware debt for a component-like tag in "leave" position. */
  function leaveDebtFor(tagText: string): string {
    return tagText.endsWith(".Consumer") ? CONTEXT_CONSUMER_DEBT : componentLeaveDebt(tagText);
  }

  /** Consumer-aware debt for a component in a child position. */
  function childDebtFor(tagText: string): string {
    return tagText.endsWith(".Consumer") ? CONTEXT_CONSUMER_DEBT : componentChildDebt(tagText);
  }

  // ---------------------------------------------------------- text escaping

  /** Strips transparent parentheses around an expression. */
  function unparenthesize(node: ts.Node): ts.Node {
    let cur = node;
    while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
    return cur;
  }

  /** Escapes literal template text: backslashes, backticks and `${`. */
  function escapeTemplateText(text: string): string {
    return text
      .replace(/\\/g, () => "\\\\")
      .replace(/`/g, () => "\\`")
      .replace(/\$\{/g, () => "\\${");
  }

  /** Converts a static style object to CSS text; null when not static-safe. */
  function styleObjectToCss(obj: ts.ObjectLiteralExpression): string | null {
    const parts: string[] = [];
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) return null;
      const name = ts.isStringLiteral(prop.name) || ts.isIdentifier(prop.name) ? prop.name.text : null;
      if (name === null) return null;
      const init = prop.initializer;
      let value: string | null = null;
      if (ts.isStringLiteral(init)) value = init.text;
      else if (ts.isNumericLiteral(init)) {
        value = UNITLESS_PROPS.has(name) ? init.text : `${init.text}px`;
      }
      if (value === null) return null;
      const cssName = name.includes("-") ? name : name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      parts.push(`${cssName}: ${value}`);
    }
    return parts.length > 0 ? `${parts.join("; ")};` : null;
  }

  // ------------------------------------------------------------ rendering

  /**
   * Renders one element's attributes as template text (` name=${expr}` pieces,
   * recording debts for unmappable ones). `consumeKey` marks the keyed-map
   * body, whose `key` attribute becomes KeyOptions instead of a debt.
   */
  function renderAttributes(
    el: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    consumeKey: boolean,
  ): string {
    const parts: string[] = [];
    let hasValue = false;
    let hasOnChange = false;
    for (const attr of el.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr)) {
        addDebtComment(attr, SPREAD_DEBT);
        continue;
      }
      const name = attr.name.getText();
      if (name === "key") {
        if (!consumeKey) addDebtComment(attr, KEY_DEBT);
        continue;
      }
      if (name === "ref") {
        addDebtComment(attr, REF_DEBT);
        continue;
      }
      if (name === "dangerouslySetInnerHTML") {
        addDebtComment(attr, DANGEROUS_DEBT);
        continue;
      }
      if (name === "style") {
        const init = attr.initializer;
        if (init !== undefined && ts.isStringLiteral(init)) {
          parts.push(` style="${init.text}"`);
          continue;
        }
        const expr = init !== undefined && ts.isJsxExpression(init) ? init.expression : undefined;
        const css = expr !== undefined && ts.isObjectLiteralExpression(expr) ? styleObjectToCss(expr) : null;
        if (css !== null) {
          parts.push(` style="${css}"`);
          continue;
        }
        addDebtComment(attr, STYLE_DEBT);
        continue;
      }
      let mapped = name;
      if (name === "className") mapped = "class";
      else if (name === "htmlFor") mapped = "for";
      else if (/^on[A-Z]/.test(name)) {
        if (name.endsWith("Capture")) {
          addDebtComment(attr, CAPTURE_DEBT);
          continue;
        }
        mapped = name.slice(0, 2) + name.slice(2).toLowerCase();
      }
      if (mapped === "value") hasValue = true;
      if (mapped === "onchange") hasOnChange = true;
      const init = attr.initializer;
      if (init === undefined) {
        parts.push(" ", mapped, "=${true}");
      } else if (ts.isStringLiteral(init)) {
        const raw = init.text;
        const quote = raw.includes('"') ? "'" : '"';
        parts.push(` ${mapped}=${quote}${raw}${quote}`);
      } else if (isJsxRenderable(init)) {
        // legal-but-unusual JSX: an element as the attribute initializer
        parts.push(` ${mapped}=`, "${", transformExpressionText(init), "}");
      } else {
        if (init.expression === undefined) continue; // `{}` — invalid JSX, ignore
        parts.push(` ${mapped}=`, "${", transformExpressionText(init.expression), "}");
      }
    }
    const tag = ts.isIdentifier(el.tagName) ? el.tagName.text : "";
    if (hasValue && hasOnChange && TWO_WAY_TAGS.has(tag)) {
      addDebtComment(el, CONTROLLED_DEBT);
    }
    return parts.join("");
  }

  /** Renders one element's children as template text. */
  function renderChildren(children: ts.NodeArray<ts.JsxChild>): string {
    const parts: string[] = [];
    for (const child of children) {
      if (ts.isJsxText(child)) {
        parts.push(escapeTemplateText(child.text));
        continue;
      }
      // A child is a bare element, `{expr}`, or a JSX comment.
      const rawExpr = isJsxRenderable(child)
        ? child
        : ts.isJsxExpression(child)
          ? child.expression
          : undefined;
      if (rawExpr === undefined) continue; // {/* comment */}
      const expr = unparenthesize(rawExpr);
      if (ts.isCallExpression(expr)) {
        const plan = keyedPlanFor(expr);
        if (plan !== null) {
          if (plan.kind === "keyed") {
            // the keyed() result carries html`…` backticks: it must travel as a
            // substitution, never as raw template text
            parts.push("${", plan.text, "}");
            usedKeyed = true;
          } else {
            // "leave": keep the original expression (with its JSX) intact.
            parts.push("${", expr.getText(), "}");
          }
          continue;
        }
      }
      if (isJsxRenderable(expr)) {
        if (isComponentLike(expr)) {
          addDebtComment(expr, childDebtFor(tagNameText(expr)));
          continue;
        }
        parts.push(renderJsxInner(expr));
        continue;
      }
      if (
        ts.isBinaryExpression(expr) &&
        expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        isJsxRenderable(unparenthesize(expr.right))
      ) {
        const rhs = unparenthesize(expr.right) as ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement;
        if (isComponentLike(rhs)) {
          addDebtComment(child, childDebtFor(tagNameText(rhs)));
          continue;
        }
        // React's `cond && <el/>` must not stringify to "false" in ordito.
        parts.push(
          "${" + transformExpressionText(expr.left) + " ? " + renderJsxFull(rhs) + " : \"\"}",
        );
        continue;
      }
      parts.push("${", transformExpressionText(expr), "}");
    }
    return parts.join("");
  }

  /**
   * Renders a JSX node's inner template text (no `html` wrapper). Callers
   * have already excluded component-like nodes.
   */
  function renderJsxInner(
    node: ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement,
    consumeKey = false,
  ): string {
    if (ts.isJsxFragment(node)) return renderChildren(node.children);
    if (ts.isJsxSelfClosingElement(node)) {
      const attrs = renderAttributes(node, consumeKey);
      return `<${node.tagName.getText()}${attrs} />`;
    }
    const tag = node.openingElement.tagName.getText();
    const attrs = renderAttributes(node.openingElement, consumeKey);
    return `<${tag}${attrs}>${renderChildren(node.children)}</${tag}>`;
  }

  /** Renders a JSX node as a full `` html`…` `` expression. */
  function renderJsxFull(
    node: ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement,
  ): string {
    usedHtml = true;
    return `html\`${renderJsxInner(node)}\``;
  }

  /** Renders a keyed-map callback parameter, preserving its type annotation. */
  function renderParam(param: ts.ParameterDeclaration): string {
    const name = param.name.getText();
    return param.type !== undefined ? `${name}: ${param.type.getText()}` : name;
  }

  /**
   * Plans `X.map((item) => <el key={…} …/>)` into a `keyed(…)` call. Returns
   * null when the expression is not a keyed-map candidate (plain `.map` calls
   * fall through to the generic list rendering); records a debt and returns a
   * "leave" plan for candidates whose shape keyed() cannot take.
   */
  function keyedPlanFor(call: ts.CallExpression): KeyedPlan | null {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "map") return null;
    if (call.arguments.length !== 1) return null;
    const cb = call.arguments[0];
    if (cb === undefined || !ts.isArrowFunction(cb)) return null;
    const body = unparenthesize(cb.body);
    if (!ts.isJsxElement(body)) return null;
    const keyAttr = body.openingElement.attributes.properties.find(
      (attr): attr is ts.JsxAttribute =>
        !ts.isJsxSpreadAttribute(attr) && attr.name.getText() === "key",
    );
    if (keyAttr === undefined) return null; // unkeyed map: generic list rendering
    // A keyed candidate from here on: every failure is a debt + "leave".
    if (cb.parameters.length !== 1) {
      addDebtComment(call, KEYED_INDEX_DEBT);
      return { kind: "leave" };
    }
    const param = cb.parameters[0]!;
    if (!ts.isIdentifier(param.name)) {
      addDebtComment(call, KEYED_SHAPE_DEBT);
      return { kind: "leave" };
    }
    const keyInit = keyAttr.initializer;
    const keyExpr =
      keyInit !== undefined && ts.isJsxExpression(keyInit) ? keyInit.expression : undefined;
    if (keyExpr === undefined) {
      addDebtComment(keyAttr, KEYED_SHAPE_DEBT);
      return { kind: "leave" };
    }
    const paramText = renderParam(param);
    const receiver = transformExpressionText(callee.expression);
    const keyText = transformExpressionText(keyExpr);
    const inner = renderJsxInner(body, true); // the key is consumed by KeyOptions
    usedHtml = true;
    return {
      kind: "keyed",
      text: `keyed(${receiver}, { key: (${paramText}) => ${keyText} }, (${paramText}) => html\`${inner}\`)`,
    };
  }

  // ------------------------------------------------- expression rewriting

  /**
   * Renders an arbitrary expression's source, transforming JSX roots inside
   * it (ternary branches, array literals, attribute expressions) to `html`
   * templates. Non-JSX expressions come back unchanged.
   */
  function transformExpressionText(expr: ts.Node): string {
    const base = expr.getStart(sf);
    const replacements: { start: number; end: number; text: string }[] = [];
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const plan = keyedPlanFor(node);
        if (plan !== null) {
          if (plan.kind === "keyed") {
            replacements.push({ start: node.getStart(sf), end: node.getEnd(), text: plan.text });
            usedKeyed = true;
          }
          return; // keyed or left: the subtree is decided
        }
      }
      if (isJsxRenderable(node)) {
        if (isComponentLike(node)) {
          addDebtComment(node, leaveDebtFor(tagNameText(node)));
          return;
        }
        if (insideCreatePortal(node)) {
          addDebtComment(node, PORTAL_DEBT);
          return;
        }
        replacements.push({ start: node.getStart(sf), end: node.getEnd(), text: renderJsxFull(node) });
        return; // renderJsxFull covers the subtree
      }
      ts.forEachChild(node, walk);
    };
    walk(expr);
    let text = expr.getText();
    replacements.sort((a, b) => b.start - a.start || b.end - a.end);
    for (const r of replacements) {
      text = text.slice(0, r.start - base) + r.text + text.slice(r.end - base);
    }
    return text;
  }

  // ---------------------------------------------------------- root rewrite

  function isHandled(node: ts.Node): boolean {
    let p: ts.Node | undefined = node;
    while (p !== undefined) {
      if (handled.has(p)) return true;
      p = p.parent;
    }
    return false;
  }

  function walkRoots(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const plan = keyedPlanFor(node);
      if (plan !== null) {
        if (plan.kind === "keyed") {
          edits.push({ start: node.getStart(sf), end: node.getEnd(), text: plan.text });
          usedKeyed = true;
        }
        handled.add(node); // inner JSX is decided by the plan, not a root
        return;
      }
    }
    if (isJsxRenderable(node)) {
      if (isHandled(node)) return;
      if (isComponentLike(node)) {
        addDebtComment(node, leaveDebtFor(tagNameText(node)));
        return;
      }
      if (insideCreatePortal(node)) {
        addDebtComment(node, PORTAL_DEBT);
        return;
      }
      edits.push({ start: node.getStart(sf), end: node.getEnd(), text: renderJsxFull(node) });
      return; // renderJsxFull covers the subtree
    }
    ts.forEachChild(node, walkRoots);
  }

  ts.forEachChild(sf, walkRoots);

  // ----------------------------------------------------- import management

  /** Ensures `html` / `keyed` are imported from "@orditojs/core". */
  function ensureCoreImport(): void {
    const needed: string[] = [];
    if (usedHtml) needed.push("html");
    if (usedKeyed) needed.push("keyed");
    if (needed.length === 0) return;
    for (const stmt of sf.statements) {
      if (
        !ts.isImportDeclaration(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier) ||
        stmt.moduleSpecifier.text !== "@orditojs/core"
      ) {
        continue;
      }
      const clause = stmt.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        const existing = clause.namedBindings.elements.map((el) => el.name.text);
        const missing = needed.filter((name) => !existing.includes(name));
        if (missing.length > 0) {
          const names = [...existing, ...missing].join(", ");
          edits.push({
            start: stmt.getStart(sf),
            end: stmt.getEnd(),
            text: `import { ${names} } from "@orditojs/core";`,
          });
        }
        return;
      }
      break; // default/namespace clause: don't touch, add a separate import
    }
    const first = sf.statements[0];
    const pos = first !== undefined ? first.getStart(sf) : 0;
    edits.push({ start: pos, end: pos, text: `import { ${needed.join(", ")} } from "@orditojs/core";\n` });
  }

  ensureCoreImport();

  // ---------------------------------------------------------- apply edits

  // All edits use original-source coordinates. Applied right-to-left in one
  // pass (later positions shift only earlier-processed regions); insertions
  // strictly inside a replacement range are dropped (the debt is still
  // reported in the list).
  const replacementRanges = edits
    .filter((e) => e.start !== e.end)
    .map((e): [number, number] => [e.start, e.end]);
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let code = source;
  for (const e of edits) {
    if (e.start === e.end && replacementRanges.some(([s, end]) => e.start > s && e.start < end)) {
      continue;
    }
    code = code.slice(0, e.start) + e.text + code.slice(e.end);
  }

  debts.sort((a, b) => a.line - b.line || a.message.localeCompare(b.message));
  return { code, debts: debts.map((d) => `${d.line}: ${d.message}`) };
}