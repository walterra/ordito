import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { transformSource } from "../tools/codemod/transform.ts";

/** The output must be syntactically valid TypeScript (conceptual "compiles"). */
function expectParses(code: string, fileName = "out.tsx"): void {
  const out = ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
    },
    fileName,
  });
  const errors = (out.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  assert.equal(
    errors.length,
    0,
    errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"),
  );
}

test("useState -> signal with setter and read renames", () => {
  const { code, debts } = transformSource(
    `import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
    "Counter.tsx",
  );
  assert.match(code, /import \{ signal \} from "@orditojs\/core";/);
  assert.match(code, /const count = signal\(0\);/);
  assert.match(code, /onClick=\{\(\) => count\.set\(count\(\) \+ 1\)\}/);
  assert.match(code, />\{count\(\)\}/);
  assert.doesNotMatch(code, /useState|setCount/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("useState with updater function -> .update()", () => {
  const { code } = transformSource(
    `import { useState } from "react";
const [n, setN] = useState(0);
setN((v) => v + 1);
`,
    "updater.tsx",
  );
  assert.match(code, /n\.update\(\(v\) => v \+ 1\);/);
});

test("useState with lazy initializer is left untouched with a debt", () => {
  const { code, debts } = transformSource(
    `import { useState } from "react";
const [big, setBig] = useState(() => expensive());
`,
    "lazy.tsx",
  );
  assert.match(code, /useState\(\(\) => expensive\(\)\)/);
  assert.equal(debts.length, 1);
  assert.match(debts[0]!, /: useState lazy initializer/);
  expectParses(code);
});

test("useMemo -> computed with deps dropped", () => {
  const { code, debts } = transformSource(
    `import { useMemo } from "react";
const total = useMemo(() => items.reduce((a, b) => a + b, 0), [items]);
`,
    "memo.tsx",
  );
  assert.match(code, /import \{ computed \} from "@orditojs\/core";/);
  assert.match(
    code,
    /const total = computed\(\(\) => items\.reduce\(\(a, b\) => a \+ b, 0\)\);/,
  );
  assert.doesNotMatch(code, /\[items\]|deps/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("useCallback -> the callback itself (identity is free)", () => {
  const { code } = transformSource(
    `import { useCallback } from "react";
const onClick = useCallback(() => save(), [save]);
const label = useCallback(makeLabel, []);
`,
    "callback.tsx",
  );
  assert.match(code, /const onClick = \(\(\) => save\(\)\);/);
  assert.match(code, /const label = makeLabel;/);
  assert.doesNotMatch(code, /useCallback/);
  expectParses(code);
});

test("memo and forwardRef unwrap to the wrapped component", () => {
  const { code } = transformSource(
    `import React, { memo, forwardRef } from "react";
const Row = memo(RowImpl);
const Input = forwardRef(InputImpl);
`,
    "unwrap.tsx",
  );
  assert.match(code, /const Row = RowImpl;/);
  assert.match(code, /const Input = InputImpl;/);
  assert.doesNotMatch(code, /from "react"/);
  assert.doesNotMatch(code, /memo\(|forwardRef\(/);
  expectParses(code);
});

test("useEffect -> effect; deps dropped with a debt comment", () => {
  const { code, debts } = transformSource(
    `import { useEffect } from "react";
useEffect(() => {
  const onCleanup = () => stop();
  connect(onCleanup);
  return onCleanup;
}, [id]);
`,
    "effect.tsx",
  );
  assert.match(code, /import \{ effect \} from "@orditojs\/core";/);
  assert.match(code, /effect\(\(\) => \{/);
  assert.doesNotMatch(code, /\[id\]/);
  assert.match(code, /\/\/ ordito-debt: useEffect deps dropped/);
  assert.equal(debts.length, 1);
  assert.match(debts[0]!, /: useEffect deps dropped/);
  expectParses(code);
});

test("useEffect with empty deps: no debt; without deps: debt", () => {
  const empty = transformSource(
    `import { useEffect } from "react";
useEffect(() => connect(), []);
`,
    "empty.tsx",
  );
  assert.deepEqual(empty.debts, []);
  const none = transformSource(
    `import { useEffect } from "react";
useEffect(() => connect());
`,
    "none.tsx",
  );
  assert.equal(none.debts.length, 1);
  assert.match(none.debts[0]!, /no deps array/);
  expectParses(none.code);
});

test("useContext -> Ctx.get() with a debt", () => {
  const { code, debts } = transformSource(
    `import { useContext } from "react";
const theme = useContext(ThemeCtx);
`,
    "ctx.tsx",
  );
  assert.match(code, /const theme = ThemeCtx\.get\(\);/);
  assert.match(code, /\/\/ ordito-debt: context bridging is manual/);
  assert.equal(debts.length, 1);
  assert.match(debts[0]!, /context bridging is manual/);
  expectParses(code);
});

test("class components, useReducer, useRef, useLayoutEffect, render props: debts only", () => {
  const source = `import React, { useReducer, useRef, useLayoutEffect } from "react";
class Legacy extends React.Component {
  render() { return null; }
}
function Widget() {
  const [state, dispatch] = useReducer(reducer, 0);
  const box = useRef(null);
  useLayoutEffect(() => measure(), []);
  return <List render={(item) => <Row item={item} />} />;
}
`;
  const { code, debts } = transformSource(source, "legacy.tsx");
  assert.equal(code, source); // untouched
  assert.equal(debts.length, 7);
  assert.match(debts.join("\n"), /unhandled react import\(s\) useReducer, useRef, useLayoutEffect/);
  assert.match(debts.join("\n"), /React namespace still referenced/);
  assert.match(debts.join("\n"), /class component left untouched/);
  assert.match(debts.join("\n"), /useReducer left untouched/);
  assert.match(debts.join("\n"), /useRef left untouched/);
  assert.match(debts.join("\n"), /useLayoutEffect left untouched/);
  assert.match(debts.join("\n"), /render prop left untouched/);
  expectParses(code);
});

test("messy fixture: several transforms plus debts at once", () => {
  const source = `import React, { useState, useMemo, useCallback, useEffect, useContext, useReducer } from "react";

export function Dashboard() {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const filtered = useMemo(() => items.filter((i) => i.name.includes(query)), [items, query]);
  const onSearch = useCallback((q: string) => setQuery(q), []);
  useEffect(() => {
    load(setItems, query);
  }, [query]);
  const locale = useContext(LocaleCtx);
  const [legacy, dispatch] = useReducer(reducer, init);

  return (
    <main>
      <SearchBox value={query} onChange={onSearch} />
      <p>{filtered.length} of {items.length} ({locale})</p>
    </main>
  );
}
`;
  const { code, debts } = transformSource(source, "Dashboard.tsx");
  // imports rewritten, useReducer kept with a debt
  assert.match(code, /import \{ signal, computed, effect \} from "@orditojs\/core";/);
  assert.match(code, /import \{ useReducer \} from "react";/);
  // signals + renames
  assert.match(code, /const query = signal\(""\);/);
  assert.match(code, /const items = signal<Item\[\]>\(\[\]\);/);
  assert.match(code, /query\.set\(q\)/);
  assert.match(code, /\{filtered\.length\}/);
  assert.match(code, /\(\{locale\}\)/);
  // derivations and effects
  assert.match(code, /const filtered = computed\(\(\) => items\(\)\.filter/);
  assert.match(code, /const onSearch = \(\(q: string\) => query\.set\(q\)\);/);
  assert.match(code, /effect\(\(\) => \{/);
  // debts: deps dropped (effect), context manual, useReducer, unhandled import
  assert.match(debts.join("\n"), /useEffect deps dropped/);
  assert.match(debts.join("\n"), /context bridging is manual/);
  assert.match(debts.join("\n"), /useReducer left untouched/);
  assert.match(debts.join("\n"), /unhandled react import\(s\) useReducer/);
  // debt comments in code
  assert.match(code, /\/\/ ordito-debt: useEffect deps dropped/);
  assert.match(code, /\/\/ ordito-debt: context bridging/);
  expectParses(code);
});

test("shadowed state name is left untouched with a debt", () => {
  const { code, debts } = transformSource(
    `import { useState } from "react";
const [count, setCount] = useState(0);
function local() {
  const count = 1; // shadows the signal
  return count;
}
return count;
`,
    "shadow.tsx",
  );
  assert.match(code, /return count;/); // untouched inside the shadowing scope
  assert.match(code, /^return count\(\);$/m); // read outside is transformed
  assert.match(debts.join("\n"), /shadowed here/);
  expectParses(code);
});

test("qualified React.useMemo / React.useContext transform and drop the React import", () => {
  const { code, debts } = transformSource(
    `import React from "react";
const x = React.useMemo(() => compute(), [deps]);
const y = React.useContext(Ctx);
`,
    "qualified.tsx",
  );
  assert.match(code, /const x = computed\(\(\) => compute\(\)\);/);
  assert.match(code, /const y = Ctx\.get\(\);/);
  assert.doesNotMatch(code, /React/); // import dropped: every reference was transformed
  assert.equal(debts.length, 1);
  assert.match(debts[0]!, /context bridging is manual/);
  expectParses(code);
});

test("idempotent: transforming twice yields identical code and no new debts", () => {
  const once = transformSource(
    `import { useState, useMemo, useEffect, useContext } from "react";
const [n, setN] = useState(1);
const d = useMemo(() => n * 2, [n]);
useEffect(() => console.log(n), [n]);
const ctx = useContext(C);
setN(n + 1);
`,
    "twice.tsx",
  );
  const twice = transformSource(once.code, "twice.tsx");
  assert.equal(twice.code, once.code);
  assert.deepEqual(twice.debts, []);
});