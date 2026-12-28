/**
 * barrel.test.ts — cross-package barrel-drift guard for @orditojs/ui-components.
 *
 * Guards the #77 class of bug: a type that appears in the declared
 * parameter/return position of a barrel-exported function (or is part of
 * the package's intended public type surface) but is missing from the
 * package barrel — consumers typecheck against @orditojs/ui-components and get
 * TS2305 with no legal deep-import workaround (the exports map only
 * exposes "."). Same class as core's #66 (value export), #71 (type
 * export) and this package's #77.
 *
 * Two checks, both requiring a prior build (the repo's `pnpm test` runs
 * `pnpm -r build` first; fails loudly if dist is absent):
 *
 * 1. Derived check: every type declared in this package's dist *.d.ts
 *    that appears in the declared parameter/return position of a
 *    barrel-exported function must itself be exported from the top-level
 *    dist/index.d.ts. Functions exported by non-barrel modules are
 *    internal and skipped — only the barrel's own signature surface is
 *    audited.
 * 2. Pinned check: REQUIRED_TYPE_EXPORTS pins this package's public type
 *    names (mirroring core's REQUIRED_TYPE_EXPORTS from the #75 fix), so
 *    any later silent removal or rename of a public type fails the
 *    build. Removing or renaming a public type is allowed — it must then
 *    be a deliberate edit to this list.
 *
 * The parser here is a deliberate copy of the pattern in
 * packages/core/test/barrel.test.ts: test code stays self-contained per
 * package, and a shared test-util would couple packages that must not
 * depend on each other. Duplication is fine for test code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const DIST_DIR = new URL("../dist/", import.meta.url);
const DIST_DTS = new URL("../dist/index.d.ts", import.meta.url);

/**
 * The public type surface of @orditojs/ui-components as of the #65 change
 * (the virtualized messageList — MessageListViewport and
 * MessageListVirtualOptions joined the barrel; before that, the chat parts
 * model from #115 — ChatMessagePart and its four part variants — joined the
 * barrel; earlier still, FieldControlAttributes from #94 joined alongside
 * the chat-kit handle types from #77). Deletions and renames of these names
 * must update this list on purpose.
 */
const REQUIRED_TYPE_EXPORTS = [
  "BadgeOptions",
  "BadgeTone",
  "ButtonOptions",
  "ButtonVariant",
  "ChatImagePart",
  "ChatKitHandle",
  "ChatMessage",
  "ChatMessagePart",
  "ChatTextPart",
  "ChatThinkingPart",
  "ChatToolPart",
  "ComposerHandle",
  "ComposerOptions",
  "DropdownItem",
  "DropdownOptions",
  "FieldControlAttributes",
  "FieldOptions",
  "FieldType",
  "MessageListViewport",
  "MessageListVirtualOptions",
  "ModalOptions",
  "NavbarItem",
  "NavbarOptions",
  "PopoverOptions",
  "StreamingIndicatorOptions",
  "Tab",
  "TabsOptions",
  "ToolCardOptions",
  "ToolStatus",
];

/** Regex group accessor: match groups are `string | undefined` under noUncheckedIndexedAccess. */
function group(m: RegExpMatchArray, i: number): string {
  return m[i] ?? "";
}

/** Strip comments so doc examples can't confuse the parsers. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Extract the exported name from an `export { ... }` clause entry. */
function clauseNames(body: string): string[] {
  return body
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      // Accepts "Foo", "type Foo", "Foo as Bar", "type Foo as Bar".
      const m = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
      return m ? (m[2] ?? m[1]) : null;
    })
    .filter((n): n is string => n !== null);
}

interface DtsSurface {
  /** Names exported as values — re-exported or declared at top level. */
  values: string[];
  /** Names exported type-only. */
  types: string[];
}

/** Parse the export surface of a declaration file. */
function parseDts(source: string): DtsSurface {
  const values = new Set<string>();
  const types = new Set<string>();
  const code = stripComments(source);

  // `export { ... } [from "..."]` — names prefixed with `type` are
  // type-only; a name in `export type { ... }` is always type-only.
  for (const m of code.matchAll(/\bexport\s+(type\s+)?\{([^}]*)\}/g)) {
    const typeOnly = group(m, 1) !== "";
    for (const entry of group(m, 2).split(",").map((s) => s.trim()).filter(Boolean)) {
      const names = clauseNames(entry);
      const name = names[0];
      if (names.length !== 1 || name === undefined) continue;
      const isType = typeOnly || /^type\s+/.test(entry);
      if (isType) {
        types.add(name);
        values.delete(name);
      } else {
        values.add(name);
        types.delete(name);
      }
    }
  }

  // Top-level declaration forms in a .d.ts.
  for (const m of code.matchAll(
    /\bexport\s+declare\s+(?:async\s+)?(?:function|class|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)/g
  )) {
    const name = group(m, 1);
    if (name === "") continue;
    values.add(name);
    types.delete(name);
  }
  for (const m of code.matchAll(/\bexport\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g)) {
    const name = group(m, 1);
    if (name === "") continue;
    values.add(name);
    types.delete(name);
  }
  for (const m of code.matchAll(/\bexport\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)/g)) {
    const name = group(m, 1);
    if (name === "") continue;
    types.add(name);
    values.delete(name);
  }

  return { values: [...values].sort(), types: [...types].sort() };
}

/** All dist/*.d.ts files, recursively. */
function collectDts(dir: URL): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const next = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) out.push(...collectDts(next));
    else if (entry.name.endsWith(".d.ts")) out.push(fileURLToPath(next));
  }
  return out.sort();
}

/**
 * Every `export declare function` in a .d.ts with the identifiers named
 * in its declared parameter and return positions. tsc emits these on one
 * logical signature; we scan to the matching ")" and take the return up
 * to the next ";" or newline.
 */
function functionSignatures(code: string): Array<{ name: string; types: string[] }> {
  const out: Array<{ name: string; types: string[] }> = [];
  const re = /\bexport\s+declare\s+function\s+([A-Za-z_$][\w$]*)/g;
  for (const m of code.matchAll(re)) {
    const name = group(m, 1);
    let i = (m.index ?? 0) + m[0].length;
    while (i < code.length && code[i] !== "(") i++;
    if (i >= code.length) continue;
    let depth = 0;
    for (; i < code.length; i++) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    const params = code.slice((m.index ?? 0) + m[0].length, i);
    let ret = "";
    const rest = code.slice(i + 1);
    if (/^\s*:/.test(rest)) {
      const end = rest.search(/[;\n]/);
      ret = end === -1 ? rest : rest.slice(0, end);
    }
    const types = [...new Set((params + " " + ret).match(/[A-Za-z_$][\w$]*/g) ?? [])];
    out.push({ name, types });
  }
  return out;
}

test("type-drift guard: every type in a barrel-exported signature is barrel-exported", () => {
  assert.ok(
    existsSync(DIST_DTS),
    "dist/index.d.ts must exist — run the build first " +
      "(`pnpm --filter @orditojs/ui-components build`, or `pnpm test` from the repo root)"
  );

  const barrel = parseDts(readFileSync(DIST_DTS, "utf8"));
  assert.ok(
    barrel.values.length > 0,
    "parsed no value exports from dist/index.d.ts — did the build output change shape?"
  );
  const barrelTypes = new Set(barrel.types);
  const barrelValues = new Set(barrel.values);

  const files = collectDts(DIST_DIR);
  // Every interface/type declared anywhere in the package's dist surface,
  // exported or not: a signature naming one of these must be nameable by
  // consumers through the barrel.
  const declared = new Set<string>();
  const contents = new Map<string, string>();
  for (const file of files) {
    const code = stripComments(readFileSync(file, "utf8"));
    contents.set(file, code);
    for (const m of code.matchAll(/^\s*(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/gm)) {
      declared.add(group(m, 1));
    }
  }

  const missing: string[] = [];
  for (const file of files) {
    const rel = relative(fileURLToPath(DIST_DIR), file);
    for (const sig of functionSignatures(contents.get(file) ?? "")) {
      // Functions of non-barrel modules are internal; only the barrel's
      // own signature surface is audited.
      if (!barrelValues.has(sig.name)) continue;
      for (const t of sig.types) {
        if (declared.has(t) && !barrelTypes.has(t)) missing.push(`${rel}: ${t}`);
      }
    }
  }
  assert.deepEqual(
    [...new Set(missing)],
    [],
    "signature type drift: " +
      [...new Set(missing)].join(", ") +
      " named in the parameter/return position of a barrel-exported " +
      "function but not exported from dist/index.d.ts. Consumers cannot name " +
      "the type they must hold (TS2305, and the exports map exposes no legal " +
      "deep import) — this is the #77 failure mode. Add the `type X` to the " +
      "matching export clause in src/index.ts."
  );
});

test("type-drift guard: the pinned public type surface is all exported from dist/index.d.ts", () => {
  assert.ok(
    existsSync(DIST_DTS),
    "dist/index.d.ts must exist — run the build first " +
      "(`pnpm --filter @orditojs/ui-components build`, or `pnpm test` from the repo root)"
  );

  const { types } = parseDts(readFileSync(DIST_DTS, "utf8"));
  const missing = REQUIRED_TYPE_EXPORTS.filter((name) => !types.includes(name));
  assert.deepEqual(
    missing,
    [],
    "public type-surface regression: " +
      missing.join(", ") +
      " missing from the type exports of dist/index.d.ts. Consumers cannot " +
      "name a type the barrel does not re-export (TS2305, and the exports " +
      "map exposes no legal deep import) — this is the #71 failure mode. If " +
      "this removal is intentional, update REQUIRED_TYPE_EXPORTS in " +
      "test/barrel.test.ts; otherwise add the `type X` to the matching " +
      "export clause in src/index.ts."
  );
});