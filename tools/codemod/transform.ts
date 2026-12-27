/**
 * tools/codemod/transform.ts — a mechanical React → filament source transform.
 *
 * Parses the input with the TypeScript compiler API (dev tooling only —
 * `src/` stays dependency-free) and applies precise string surgery on the
 * original source text. The safe subset:
 *
 * - `useState` → `signal` (setter calls become `.set()` / `.update()`, reads
 *   become `x()`; shadowed or property-position names are left alone).
 * - `useMemo(fn, deps)` → `computed(fn)` (deps dropped — derivations are
 *   pull-based in filament).
 * - `useCallback(fn, deps)` → `fn` (identity is free).
 * - `React.memo(Comp)` / `forwardRef(Comp)` → `Comp`.
 * - `useEffect(fn, deps)` → `effect(fn)`; a debt entry is recorded whenever a
 *   deps array was present (the effect may rely on React batching subtleties)
 *   or when no deps array was given at all.
 * - `useContext(Ctx)` → `Ctx.get()` with a debt entry (context bridging is
 *   manual).
 *
 * Anything else React-specific is left untouched and reported as a debt
 * (`"line: message"`), including class components, useReducer, useRef,
 * useLayoutEffect, unrecognized `use*` hooks, render props, leftover `React.*`
 * references, and unhandled names in `react` imports. HOCs are not detected
 * (no syntactic marker); JSX itself is out of scope — filament renders with
 * `html` templates instead.
 *
 * The transform is idempotent: running it on its own output is a no-op.
 */
import ts from "typescript";

/** Result of one transform pass. */
export interface TransformResult {
  /** Transformed source code. */
  code: string;
  /** `"line: message"` entries for patterns intentionally left for humans. */
  debts: string[];
}

/** How a name imported from `"react"` is handled. */
type ImportKind = "rename" | "drop" | "keep";

/** React names the transform knows, mapped to their handling. */
const REACT_MAP: Readonly<Record<string, { kind: ImportKind; filament?: string }>> = {
  useState: { kind: "rename", filament: "signal" },
  useMemo: { kind: "rename", filament: "computed" },
  useEffect: { kind: "rename", filament: "effect" },
  useCallback: { kind: "drop" },
  memo: { kind: "drop" },
  forwardRef: { kind: "drop" },
  useContext: { kind: "drop" },
};

const REACT_BASE_CLASSES = new Set(["Component", "PureComponent"]);

const DEPS_DROPPED =
  "useEffect deps dropped — filament effects are dep-free; check the body for React batching subtleties";
const DEPS_ABSENT = "useEffect with no deps array re-ran on every React render; verify the body";
const CONTEXT_DEBT =
  "context bridging is manual: build the context as a signal and read it with .get()";

/** A literal piece of replacement text. */
interface LiteralPart {
  readonly literal: string;
}
/** A piece of replacement text taken from the original source range. */
interface RangePart {
  readonly range: readonly [number, number];
}
type Part = LiteralPart | RangePart;

/**
 * A source replacement: rewrite `[start, end)` of the original text with the
 * concatenation of its parts. A part may reference an original source range,
 * which lets nested edits (renames inside a replaced call) compose.
 */
interface Edit {
  start: number;
  end: number;
  parts: readonly Part[];
}

/** A plain text replacement. */
function lit(text: string): LiteralPart {
  return { literal: text };
}

/**
 * Transforms React source into filament source. Mechanical and defensive:
 * patterns the transform cannot safely rewrite are left byte-for-byte intact
 * and reported in {@link TransformResult.debts} as `"line: message"`.
 */
export function transformSource(source: string, fileName = "input.tsx"): TransformResult {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits: Edit[] = [];
  const debts: { line: number; message: string }[] = [];
  const debtKeys = new Set<string>();
  const commentedLines = new Set<number>();
  const pairs: { name: string; setter: string; selfStart: number; selfEnd: number }[] = [];
  /** local names of `react` namespace imports still referenced elsewhere. */
  const usedNamespaces = new Set<string>();
  /** qualifier identifiers (e.g. `React` in `React.useMemo`) consumed by a transform. */
  const consumedQualifiers = new Set<number>();

  /** Marks `expr` as the consumed qualifier of a rewritten qualified call. */
  function consumeQualifier(call: ts.CallExpression): void {
    const e = call.expression;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      consumedQualifiers.add(e.expression.getStart(sf));
    }
  }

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

  /** Records a debt and inserts a `// filament-debt:` comment above the enclosing statement. */
  function addDebtComment(node: ts.Node, message: string): void {
    addDebt(node, message);
    const start = topStatement(node).getStart(sf);
    const pos = sf.getPositionOfLineAndCharacter(lineOf(start) - 1, 0);
    if (commentedLines.has(pos)) return;
    commentedLines.add(pos);
    const prefix = source.slice(pos, start);
    const indent = /^\s*$/.test(prefix) ? prefix : "";
    edits.push({ start: pos, end: pos, parts: [lit(`${indent}// filament-debt: ${message}\n`)] });
  }

  /** Records a debt with an inline (no comment) marker — for untouched code. */
  function debtLeft(node: ts.Node, message: string): void {
    addDebt(node, message);
  }

  // ---------------------------------------------------------------- imports

  /** local name → original react export name, for names imported from "react". */
  const localClass = new Map<string, string>();
  /** local names of `import React...` / `import * as React...` bindings. */
  const namespaceLocals = new Set<string>();
  const reactImports: ts.ImportDeclaration[] = [];

  function isReactSpecifier(spec: ts.Expression): boolean {
    return ts.isStringLiteral(spec) && spec.text === "react";
  }

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !isReactSpecifier(stmt.moduleSpecifier)) continue;
    reactImports.push(stmt);
    const clause = stmt.importClause;
    if (!clause) continue;
    if (clause.name) namespaceLocals.add(clause.name.text);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        localClass.set(el.name.text, el.propertyName?.text ?? el.name.text);
      }
    }
  }

  // ------------------------------------------------------------ call handling

  /** Resolves a call's callee to the original react export name, if any. */
  function resolveCallName(call: ts.CallExpression): string | null {
    const e = call.expression;
    if (ts.isIdentifier(e)) {
      const imported = localClass.get(e.text);
      if (imported) return imported;
      return REACT_MAP[e.text] || /^use[A-Z]/.test(e.text) ? e.text : null;
    }
    if (
      ts.isPropertyAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      (e.expression.text === "React" || namespaceLocals.has(e.expression.text))
    ) {
      return REACT_MAP[e.name.text] ? e.name.text : null;
    }
    return null;
  }

  /** Replaces the callee text (`useState`, `React.useMemo`, …) with a filament name. */
  function renameCallee(call: ts.CallExpression, newName: string): void {
    edits.push({ start: call.expression.getStart(sf), end: call.expression.getEnd(), parts: [lit(newName)] });
  }

  function isFunctionLike(node: ts.Expression): boolean {
    return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
  }

  /** Replaces the whole call with its first argument; extra args (deps) are dropped. */
  function unwrapCall(call: ts.CallExpression, what: string, allowRest = false): void {
    const args = call.arguments;
    if (args.length < 1 || ts.isSpreadElement(args[0]!) || (!allowRest && args.length > 1)) {
      debtLeft(call, `${what}(...) left untouched (unexpected shape)`);
      return;
    }
    const parts: Part[] = isFunctionLike(args[0]!) ? [lit("(")] : [];
    parts.push({ range: [args[0]!.getStart(sf), args[0]!.getEnd()] });
    if (isFunctionLike(args[0]!)) parts.push(lit(")"));
    edits.push({ start: call.getStart(sf), end: call.getEnd(), parts });
    consumeQualifier(call);
  }

  function handleUseState(call: ts.CallExpression): void {
    const args = call.arguments;
    const badShape = "useState call has unexpected shape; left untouched";
    if (args.length !== 1 || ts.isSpreadElement(args[0]!)) {
      debtLeft(call, badShape);
      return;
    }
    if (isFunctionLike(args[0]!)) {
      debtLeft(call, "useState lazy initializer needs a manual conversion; left untouched");
      return;
    }
    const vd = ts.isVariableDeclaration(call.parent) ? call.parent : undefined;
    if (
      !vd ||
      vd.initializer !== call ||
      !ts.isVariableDeclarationList(vd.parent) ||
      vd.parent.declarations.length !== 1
    ) {
      debtLeft(
        call,
        "useState result must destructure as `const [a, setA] = useState(...)`; left untouched",
      );
      return;
    }
    if (vd.type !== undefined) {
      debtLeft(call, "useState declaration has a type annotation; left untouched");
      return;
    }
    const bindings = vd.name;
    const a = ts.isArrayBindingPattern(bindings) ? bindings.elements[0] : undefined;
    const b = ts.isArrayBindingPattern(bindings) ? bindings.elements[1] : undefined;
    if (
      !ts.isArrayBindingPattern(bindings) ||
      bindings.elements.length !== 2 ||
      !a ||
      !b ||
      !ts.isBindingElement(a) ||
      !ts.isBindingElement(b) ||
      !ts.isIdentifier(a.name) ||
      !ts.isIdentifier(b.name) ||
      a.dotDotDotToken ||
      b.dotDotDotToken ||
      a.initializer ||
      b.initializer
    ) {
      debtLeft(call, "useState destructuring must be exactly `[value, setter]`; left untouched");
      return;
    }
    renameCallee(call, "signal");
    consumeQualifier(call);
    edits.push({ start: bindings.getStart(sf), end: bindings.getEnd(), parts: [lit(a.name.text)] });
    const selfStmt =
      ts.isStatement(vd.parent.parent) ? vd.parent.parent : (vd.parent as ts.Node);
    pairs.push({
      name: a.name.text,
      setter: b.name.text,
      selfStart: selfStmt.getStart(sf),
      selfEnd: selfStmt.getEnd(),
    });
  }

  /** Drops everything after the first argument: `name(a, rest...)` → `name(a)`. */
  function keepOnlyFirstArg(call: ts.CallExpression): void {
    const args = call.arguments;
    const last = args[args.length - 1]!;
    if (last.getStart(sf) > args[0]!.getEnd()) {
      edits.push({ start: args[0]!.getEnd(), end: last.getEnd(), parts: [] });
    }
  }

  function handleUseMemo(call: ts.CallExpression): void {
    const args = call.arguments;
    if (args.length < 1 || ts.isSpreadElement(args[0]!)) {
      debtLeft(call, "useMemo call has unexpected shape; left untouched");
      return;
    }
    renameCallee(call, "computed");
    consumeQualifier(call);
    keepOnlyFirstArg(call);
  }

  function handleUseEffect(call: ts.CallExpression): void {
    const args = call.arguments;
    if (args.length < 1 || ts.isSpreadElement(args[0]!)) {
      debtLeft(call, "useEffect call has unexpected shape; left untouched");
      return;
    }
    renameCallee(call, "effect");
    consumeQualifier(call);
    if (args.length === 1) {
      addDebtComment(call, DEPS_ABSENT);
      return;
    }
    keepOnlyFirstArg(call);
    const deps = args[1]!;
    const emptyArray = ts.isArrayLiteralExpression(deps) && deps.elements.length === 0;
    if (!emptyArray) addDebtComment(call, DEPS_DROPPED);
  }

  function handleUseContext(call: ts.CallExpression): void {
    const args = call.arguments;
    if (args.length !== 1 || ts.isSpreadElement(args[0]!)) {
      debtLeft(call, "useContext(Ctx) left untouched (unexpected shape)");
      return;
    }
    edits.push({
      start: call.getStart(sf),
      end: call.getEnd(),
      parts: [{ range: [args[0]!.getStart(sf), args[0]!.getEnd()] }, lit(".get()")],
    });
    consumeQualifier(call);
    addDebtComment(call, CONTEXT_DEBT);
  }

  // ------------------------------------------------------------------ walk

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const original = resolveCallName(node);
      switch (original) {
        case "useState":
          handleUseState(node);
          break;
        case "useMemo":
          handleUseMemo(node);
          break;
        case "useEffect":
          handleUseEffect(node);
          break;
        case "useContext":
          handleUseContext(node);
          break;
        case "useCallback":
          unwrapCall(node, "useCallback", true);
          break;
        case "memo":
        case "forwardRef":
          unwrapCall(node, original);
          break;
        case "useReducer":
          debtLeft(node, "useReducer left untouched; model state as signal/computed manually");
          break;
        case "useRef":
          debtLeft(node, "useRef left untouched; refs into third-party components need manual work");
          break;
        case "useLayoutEffect":
          debtLeft(node, "useLayoutEffect left untouched; use effect() and verify timing");
          break;
        default:
          if (original && /^use[A-Z]/.test(original)) {
            debtLeft(node, `unrecognized hook ${original}(...) left untouched`);
          }
          break;
      }
    }
    if (
      (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
      node.heritageClauses &&
      isReactComponentBase(node.heritageClauses)
    ) {
      debtLeft(node, "class component left untouched; convert to component() + html manually");
    }
    if (ts.isJsxAttribute(node) && isRenderProp(node)) {
      debtLeft(node, "render prop left untouched; convert to a callback or slot");
    }
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(sf, visit);

  function isReactComponentBase(clauses: ts.NodeArray<ts.HeritageClause>): boolean {
    for (const clause of clauses) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const t of clause.types) {
        const expr = t.expression;
        const name = ts.isIdentifier(expr)
          ? localClass.get(expr.text)
          : ts.isPropertyAccessExpression(expr) &&
              ts.isIdentifier(expr.expression) &&
              (expr.expression.text === "React" || namespaceLocals.has(expr.expression.text))
            ? expr.name.text
            : undefined;
        if (name && REACT_BASE_CLASSES.has(name)) return true;
      }
    }
    return false;
  }

  function isRenderProp(attr: ts.JsxAttribute): boolean {
    const name = attr.name.getText();
    if (name !== "render" && name !== "children") return false;
    const expr = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
    return expr !== undefined && isFunctionLike(expr);
  }

  // ------------------------------------------- useState rename propagation

  function isFunctionScope(node: ts.Node): boolean {
    return (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isClassStaticBlockDeclaration(node)
    );
  }

  /** The identifier a node declares as a binding, if any. */
  function bindingIdentifier(node: ts.Node): ts.Identifier | undefined {
    if (
      (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    ) {
      return node.name;
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      return node.name;
    }
    if (
      ts.isCatchClause(node) &&
      node.variableDeclaration &&
      ts.isIdentifier(node.variableDeclaration.name)
    ) {
      return node.variableDeclaration.name;
    }
    return undefined;
  }

  /** True when some other binding of `name` in a scope containing the reference shadows it. */
  function isShadowed(
    id: ts.Identifier,
    name: string,
    selfStart: number,
    selfEnd: number,
  ): boolean {
    const rStart = id.getStart(sf);
    const rEnd = id.getEnd();
    if (rStart >= selfStart && rEnd <= selfEnd) return false; // the declaration itself
    let shadowed = false;
    const walk = (node: ts.Node): void => {
      if (shadowed) return;
      const bind = bindingIdentifier(node);
      if (!bind || bind.text !== name) {
        ts.forEachChild(node, walk);
        return;
      }
      const pos = bind.getStart(sf);
      if (pos >= selfStart && pos < selfEnd) return; // the pair's own binding
      // the scope this binding lives in: nearest enclosing function or the file
      let p: ts.Node | undefined = node.parent;
      let scope: ts.Node = node;
      while (p && !ts.isSourceFile(p) && !isFunctionScope(p)) {
        scope = p;
        p = p.parent;
      }
      if (p) scope = p;
      if (rStart >= scope.getStart(sf) && rEnd <= scope.getEnd()) shadowed = true;
    };
    walk(sf);
    return shadowed;
  }

  /** Identifier positions where the name is a declaration key or non-value slot. */
  function isNonValuePosition(id: ts.Identifier): boolean {
    const p = id.parent;
    if (!p) return true;
    if (insideAnyImport(id)) return true;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return true; // obj.x — not a read of x
    if (ts.isJsxOpeningElement(p) || ts.isJsxClosingElement(p) || ts.isJsxSelfClosingElement(p)) {
      return p.tagName === id; // <Foo>
    }
    const keyed = p as { name?: ts.Node; propertyName?: ts.Node };
    if ((keyed.name === id && "name" in keyed) || (keyed.propertyName === id && "propertyName" in keyed)) {
      return true;
    }
    return false;
  }

  function isObjectShorthand(id: ts.Identifier): boolean {
    const p = id.parent;
    return (
      !!p &&
      ts.isObjectLiteralExpression(p) &&
      p.properties.some(
        (prop) => ts.isShorthandPropertyAssignment(prop) && prop.name === id,
      )
    );
  }

  for (const { name, setter, selfStart, selfEnd } of pairs) {
    // Setter calls: setX(v) -> x.set(v); setX(v => ...) -> x.update(v => ...).
    const visitCalls = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === setter
      ) {
        const arg = node.arguments[0];
        const method = arg && isFunctionLike(arg) ? "update" : "set";
        edits.push({
          start: node.expression.getStart(sf),
          end: node.expression.getEnd(),
          parts: [lit(`${name}.${method}`)],
        });
      } else if (
        ts.isIdentifier(node) &&
        node.text === setter &&
        node.parent &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node
      ) {
        // handled above
      } else if (ts.isIdentifier(node) && node.text === setter && !isNonValuePosition(node)) {
        debtLeft(node, `setter ${setter} passed as a value; left untouched`);
      }
      ts.forEachChild(node, visitCalls);
    };
    ts.forEachChild(sf, visitCalls);

    // Reads: x -> x().
    const visitReads = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) &&
        node.text === name &&
        !isNonValuePosition(node) &&
        !isObjectShorthand(node) &&
        !(node.parent && ts.isVariableDeclaration(node.parent) && node.parent.name === node)
      ) {
        if (isShadowed(node, name, selfStart, selfEnd)) {
          debtLeft(node, `${name} is shadowed here; left untouched`);
        } else {
          edits.push({ start: node.getStart(sf), end: node.getEnd(), parts: [lit(`${name}()`)] });
        }
      }
      if (ts.isIdentifier(node) && isObjectShorthand(node) && node.text === name) {
        debtLeft(node, `object shorthand { ${name} } left untouched; write { ${name}: ${name}() }`);
      }
      ts.forEachChild(node, visitReads);
    };
    ts.forEachChild(sf, visitReads);
  }

  // ------------------------------------------------- leftover React.* uses

  function insideAnyImport(node: ts.Node): boolean {
    const pos = node.getStart(sf);
    return reactImports.some((imp) => pos >= imp.getStart(sf) && pos < imp.getEnd());
  }

  const visitNamespaceRefs = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      namespaceLocals.has(node.text) &&
      !insideAnyImport(node) &&
      !consumedQualifiers.has(node.getStart(sf))
    ) {
      usedNamespaces.add(node.text);
      addDebt(node, "React namespace still referenced here; left untouched");
    }
    ts.forEachChild(node, visitNamespaceRefs);
  };
  ts.forEachChild(sf, visitNamespaceRefs);

  // -------------------------------------------------------- import rewrite

  for (const stmt of reactImports) {
    const clause = stmt.importClause;
    const typeKw = clause?.isTypeOnly ? "type " : "";
    const renamed: string[] = [];
    const kept: string[] = [];
    const namespaceLocal = clause?.name?.text;
    const namespaceUsed = namespaceLocal !== undefined && usedNamespaces.has(namespaceLocal);

    if (clause && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        const original = el.propertyName?.text ?? el.name.text;
        const alias = el.propertyName ? ` as ${el.name.text}` : "";
        const entry = REACT_MAP[original];
        if (entry?.kind === "rename" && entry.filament) {
          renamed.push(entry.filament);
        } else if (entry?.kind === "drop") {
          // call sites were rewritten; the binding can go
        } else {
          kept.push(`${original}${alias}`);
        }
      }
    }

    if (kept.length > 0) {
      addDebt(
        stmt,
        `unhandled react import(s) ${kept.map((k) => k.split(" as ")[0]).join(", ")} left untouched`,
      );
    }
    if (namespaceUsed) {
      // the original import must stay as-is (React.* references remain);
      // renamed bindings still need their filament import on a new line
      if (renamed.length > 0) {
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getStart(sf),
          parts: [lit(`import ${typeKw}{ ${renamed.join(", ")} } from "filament";\n`)],
        });
      }
      continue;
    }
    if (renamed.length === 0 && kept.length === 0) {
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), parts: [] });
      continue;
    }
    const parts: string[] = [];
    if (renamed.length > 0) parts.push(`import ${typeKw}{ ${renamed.join(", ")} } from "filament";`);
    if (kept.length > 0) parts.push(`import ${typeKw}{ ${kept.join(", ")} } from "react";`);
    edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), parts: [lit(parts.join("\n"))] });
  }

  // ------------------------------------------------------------ apply edits

  // Edits may nest (e.g. a setter rename inside the callback that `useCallback`
  // gets replaced by). Parts referencing original source ranges are rendered
  // recursively, so nested edits compose; maximal edits then apply right-to-left.
  function renderRange(s: number, e: number): string {
    const inner = edits
      .filter((x) => x.start >= s && x.end <= e && (x.start !== s || x.end !== e))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    let out = "";
    let cursor = s;
    let last = s;
    for (const x of inner) {
      if (x.start < last) continue; // overlapping children: first one wins
      out += source.slice(cursor, x.start) + renderEdit(x);
      cursor = x.end;
      last = x.end;
    }
    out += source.slice(cursor, e);
    return out;
  }

  function renderEdit(x: Edit): string {
    return x.parts
      .map((p) => ("literal" in p ? p.literal : renderRange(p.range[0], p.range[1])))
      .join("");
  }

  const top = edits.filter(
    (e) =>
      // zero-length insertions (debt comments) always survive; other edits
      // that are strictly contained in another edit are rendered by it.
      e.start === e.end ||
      !edits.some(
        (o) => o !== e && o.start < e.start && o.end > e.end && o.start !== o.end,
      ),
  );
  top.sort((a, b) => b.start - a.start || b.end - a.end);
  let code = source;
  let appliedThrough = Number.POSITIVE_INFINITY;
  for (const e of top) {
    if (e.end > appliedThrough) continue; // defensive: partial overlaps
    code = code.slice(0, e.start) + renderEdit(e) + code.slice(e.end);
    appliedThrough = e.start;
  }
  debts.sort((a, b) => a.line - b.line || a.message.localeCompare(b.message));
  return { code, debts: debts.map((d) => `${d.line}: ${d.message}`) };
}