import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { transformJsx } from "../tools/codemod/jsx-transform.ts";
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

// ------------------------------------------------------- mechanical cases

test("static element: className → class, self-closing tags, import added", () => {
  const { code, debts } = transformJsx(
    `const banner = <div className="banner"><img src={logo} alt="" /></div>;`,
    "banner.tsx",
  );
  assert.equal(code, 'import { html } from "@orditojs/core";\nconst banner = html`<div class="banner"><img src=${logo} alt="" /></div>`;');
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("expression children and text interpolation become ${} bindings", () => {
  const { code, debts } = transformJsx(
    `const greet = <p>Hello {name}, you have {1 + 2} messages!</p>;`,
    "greet.tsx",
  );
  assert.match(code, /html`<p>Hello \$\{name\}, you have \$\{1 \+ 2\} messages!<\/p>`/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("pure element children inline into the template; nesting works", () => {
  const { code, debts } = transformJsx(
    `const list = <ul><li className="a">one</li><li>two</li></ul>;`,
    "list.tsx",
  );
  assert.match(code, /html`<ul><li class="a">one<\/li><li>two<\/li><\/ul>`/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("htmlFor → for; on* handlers become lowercase listener bindings", () => {
  const { code, debts } = transformJsx(
    `const field = <label htmlFor="email">Email</label>;
const go = <button onClick={() => save()} onMouseOver={enter}>Go</button>;`,
    "events.tsx",
  );
  assert.match(code, /html`<label for="email">Email<\/label>`/);
  assert.match(code, /onclick=\$\{\(\) => save\(\)\}/);
  assert.match(code, /onmouseover=\$\{enter\}/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("input/textarea value is a two-way binding; checked/disabled map to bindings; shorthand → ${true}", () => {
  const { code, debts } = transformJsx(
    `const box = <input value={query} />;
const box2 = <textarea value={body} />;
const flags = <input checked disabled />;
const cond = <input checked={ok} disabled={busy} />;`,
    "inputs.tsx",
  );
  assert.match(code, /html`<input value=\$\{query\} \/>`/);
  assert.match(code, /html`<textarea value=\$\{body\} \/>`/);
  assert.match(code, /checked=\$\{true\} disabled=\$\{true\}/);
  assert.match(code, /checked=\$\{ok\} disabled=\$\{busy\}/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("fragments become html templates (multi-root is fine)", () => {
  const { code, debts } = transformJsx(
    `const pair = <>a{"b"}{c}</>;`,
    "fragment.tsx",
  );
  assert.match(code, /html`a\$\{"b"\}\$\{c\}`/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("{cond && <el/>} children become ternaries with \"\" (no \"false\" text)", () => {
  const { code, debts } = transformJsx(
    `const tip = <div>{open && <p className="tip">hi</p>}<span>always</span></div>;`,
    "cond.tsx",
  );
  assert.match(code, /\$\{open \? html`<p class="tip">hi<\/p>` : ""\}/);
  assert.doesNotMatch(code, /&&/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("ternary branches with elements become html templates", () => {
  const { code, debts } = transformJsx(
    `const view = <main>{open ? <span>open</span> : <b>closed</b>}</main>;`,
    "ternary.tsx",
  );
  assert.match(code, /\$\{open \? html`<span>open<\/span>` : html`<b>closed<\/b>`\}/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("static style objects become CSS text; numeric values get px (unitless-aware)", () => {
  const { code, debts } = transformJsx(
    `const card = <div style={{ color: "red", fontSize: 12, zIndex: 3, lineHeight: 1.5 }}>x</div>;`,
    "style.tsx",
  );
  assert.match(code, /style="color: red; font-size: 12px; z-index: 3; line-height: 1\.5;"/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("keyed .map → keyed(source, { key }, render) with annotations preserved", () => {
  const { code, debts } = transformJsx(
    `const rows = items.map((item: Item) => <li key={item.id} className="row">{item.name}</li>);`,
    "rows.tsx",
  );
  assert.equal(
    code,
    'import { html, keyed } from "@orditojs/core";\nconst rows = keyed(items, { key: (item: Item) => item.id }, (item: Item) => html`<li class="row">${item.name}</li>`);',
  );
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("unkeyed .map stays a list interpolation with html items", () => {
  const { code, debts } = transformJsx(
    `const view = <ul>{items.map((it) => <li>{it.name}</li>)}</ul>;`,
    "unkeyed.tsx",
  );
  assert.match(code, /\$\{items\.map\(\(it\) => html`<li>\$\{it\.name\}<\/li>`\)\}/);
  assert.doesNotMatch(code, /keyed/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

test("literal text is escaped for the template (backticks, backslashes)", () => {
  const { code, debts } = transformJsx(
    "const raw = <p>a `tick` b \\c</p>;",
    "raw.tsx",
  );
  // file text: backticks and backslashes are escaped for the template literal
  assert.match(code, /html`<p>a \\`tick\\` b \\\\c<\/p>`/);
  assert.deepEqual(debts, []);
  expectParses(code);
});

// ----------------------------------------------------------- debt markers

test("spread attributes are a debt marker (removed, not mappable)", () => {
  const { code, debts } = transformJsx(
    `const el = <div {...props} id="keep">hi</div>;`,
    "spread.tsx",
  );
  assert.match(code, /html`<div id="keep">hi<\/div>`/);
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "1: spread attribute cannot be mapped mechanically; removed — write the attributes out explicitly",
  );
  assert.match(code, /\/\/ ordito-debt: spread attribute cannot be mapped mechanically/);
  expectParses(code);
});

test("ref and dangerouslySetInnerHTML are debt markers", () => {
  const { code, debts } = transformJsx(
    `const el = <div ref={box} dangerouslySetInnerHTML={{ __html: html }} />;`,
    "ref.tsx",
  );
  assert.match(code, /html`<div \/>`/);
  assert.equal(debts.length, 2);
  assert.match(debts.join("\n"), /ref=\{\.\.\.\} removed; wiring refs into the DOM is manual work/);
  assert.match(debts.join("\n"), /dangerouslySetInnerHTML removed; set innerHTML manually inside an effect/);
  assert.match(code, /\/\/ ordito-debt: ref=\{\.\.\.\} removed/);
  expectParses(code);
});

test("stray key= outside a keyed map is a debt marker and is removed", () => {
  const { code, debts } = transformJsx(
    `const el = <li key={item.id}>one</li>;`,
    "key.tsx",
  );
  assert.match(code, /html`<li>one<\/li>`/);
  assert.equal(debts.length, 1);
  assert.equal(debts[0], "1: key={...} removed; use keyed(...) for lists that reconcile by identity");
  expectParses(code);
});

test("dynamic style= is a debt marker; the attribute is removed", () => {
  const { code, debts } = transformJsx(
    `const el = <div style={themeStyles}>x</div>;`,
    "dynstyle.tsx",
  );
  assert.match(code, /html`<div>x<\/div>`/);
  assert.equal(debts.length, 1);
  assert.equal(debts[0], "1: dynamic style= removed; convert the style object to CSS text manually");
  expectParses(code);
});

test("on*Capture props are debt markers", () => {
  const { code, debts } = transformJsx(
    `const el = <div onClickCapture={fn}>x</div>;`,
    "capture.tsx",
  );
  assert.match(code, /html`<div>x<\/div>`/);
  assert.equal(debts.length, 1);
  assert.equal(debts[0], "1: on*Capture props have no html-template equivalent; removed");
  expectParses(code);
});

test("value + onChange on input/textarea is a controlled-input debt marker", () => {
  const { code, debts } = transformJsx(
    `const el = <input value={q} onChange={(e) => setQ(e.target.value)} />;`,
    "controlled.tsx",
  );
  // transformed (two-way binding + listener), but flagged
  assert.match(code, /value=\$\{q\} onchange=\$\{\(e\) => setQ\(e\.target\.value\)\}/);
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "1: controlled input: ordito value bindings are two-way; check the onChange handler against it",
  );
  assert.match(code, /\/\/ ordito-debt: controlled input/);
  expectParses(code);
});

test("keyed .map with extra parameters is left untouched with a debt", () => {
  const source = `const rows = items.map((it, i) => <li key={it.id}>{it.name}</li>);`;
  const { code, debts } = transformJsx(source, "index.tsx");
  // the expression is byte-for-byte intact; the debt marker sits above it
  assert.equal(code, `// ordito-debt: keyed .map(...) callback uses extra parameters; left untouched — keyed() passes only the item\n${source}`);
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "1: keyed .map(...) callback uses extra parameters; left untouched — keyed() passes only the item",
  );
  assert.match(code, /\/\/ ordito-debt: keyed \.map\(\.\.\.\) callback uses extra parameters/);
  expectParses(code);
});

test("context consumers are left untouched with a debt (context bridging is manual)", () => {
  const source = `const el = <ThemeCtx.Consumer>{(theme) => <span>{theme}</span>}</ThemeCtx.Consumer>;`;
  const { code, debts } = transformJsx(source, "consumer.tsx");
  assert.equal(code, `// ordito-debt: context consumer left untouched; build the context as a signal and read it with .get()\n${source}`);
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "1: context consumer left untouched; build the context as a signal and read it with .get()",
  );
  assert.match(code, /\/\/ ordito-debt: context consumer left untouched/);
  expectParses(code);
});

test("createPortal subtrees are left untouched with a debt", () => {
  const source = `const el = createPortal(<div className="modal">m</div>, document.body);`;
  const { code, debts } = transformJsx(source, "portal.tsx");
  assert.equal(code, `// ordito-debt: createPortal left untouched; portalling outside the template tree is manual work\n${source}`);
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "1: createPortal left untouched; portalling outside the template tree is manual work",
  );
  expectParses(code);
});

test("component usages: root left untouched, child removed — both debts", () => {
  const rootSource = `const el = <Widget count={3} />;`;
  const root = transformJsx(rootSource, "widget.tsx");
  assert.equal(root.code, `// ordito-debt: component <Widget> left untouched; convert manually to component() + html\n${rootSource}`);
  assert.equal(root.debts.length, 1);
  assert.equal(
    root.debts[0],
    "1: component <Widget> left untouched; convert manually to component() + html",
  );
  assert.match(root.code, /\/\/ ordito-debt: component <Widget> left untouched/);

  const child = transformJsx(`const el = <div><Widget /><p>ok</p></div>;`, "child.tsx");
  assert.match(child.code, /html`<div><p>ok<\/p><\/div>`/);
  assert.equal(child.debts.length, 1);
  assert.equal(
    child.debts[0],
    "1: component <Widget> as child cannot be inlined into an html template; removed",
  );
  expectParses(child.code);
});

// -------------------------------------------------- fixture: eddo-sized

const FIXTURE = `import { useState } from "react";

interface Todo {
  id: string;
  title: string;
  done: boolean;
}

export function TodoBoard() {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  const addTodo = () => {
    setTodos([...todos, { id: crypto.randomUUID(), title: query, done: false }]);
    setQuery("");
  };

  return (
    <form className="todo-board" onSubmit={(event) => { event.preventDefault(); addTodo(); }}>
      <label htmlFor="todo-title">Title</label>
      <input
        id="todo-title"
        className="todo-title"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        disabled={busy}
      />
      <button type="submit" disabled={busy}>
        Add
      </button>
      <ul className="todo-list">
        {todos.map((todo) => (
          <li
            key={todo.id}
            className={todo.done ? "todo done" : "todo"}
            onClick={() => setOpenId(openId === todo.id ? null : todo.id)}
          >
            <span className="todo-name">{todo.title}</span>
            <button className="todo-more" onClick={() => setOpenId(todo.id)}>
              ⋯
            </button>
            {openId === todo.id && (
              <div className="popover">
                <h4>{todo.title}</h4>
                <p>{todo.done ? "Done" : "Open"}</p>
              </div>
            )}
          </li>
        ))}
      </ul>
    </form>
  );
}
`;

test("eddo-sized fixture (form + keyed list + popover) transforms with a bounded debt list", () => {
  const { code, debts } = transformJsx(FIXTURE, "TodoBoard.tsx");
  // one shared ordito import; no JSX attribute syntax left (class=/for=/key)
  assert.match(code, /import \{ html, keyed \} from "@orditojs\/core";/);
  assert.doesNotMatch(code, /className=|htmlFor=|\bkey=/);
  // form wiring
  assert.match(code, /html`<form class="todo-board" onsubmit=\$\{\(event\) => \{ event\.preventDefault\(\); addTodo\(\); \}\}>/);
  assert.match(code, /<label for="todo-title">Title<\/label>/);
  assert.match(code, /value=\$\{query\}/);
  assert.match(code, /disabled=\$\{busy\}/);
  // keyed list with annotations-free param, nested popover element
  assert.match(code, /keyed\(todos, \{ key: \(todo\) => todo\.id \}, \(todo\) => html`<li /);
  assert.match(code, /class=\$\{todo\.done \? "todo done" : "todo"\}/);
  assert.match(code, /onclick=\$\{\(\) => setOpenId\(openId === todo\.id \? null : todo\.id\)\}/);
  assert.match(code, /\$\{openId === todo\.id \? html`<div class="popover">/);
  assert.match(code, /: ""\}/);
  // bounded debt: exactly the controlled input
  assert.equal(debts.length, 1);
  assert.equal(
    debts[0],
    "23: controlled input: ordito value bindings are two-way; check the onChange handler against it",
  );
  assert.match(code, /\/\/ ordito-debt: controlled input/);
  expectParses(code);
});

test("idempotent: transforming the fixture twice yields identical code and no new debts", () => {
  const once = transformJsx(FIXTURE, "TodoBoard.tsx");
  const twice = transformJsx(once.code, "TodoBoard.tsx");
  assert.equal(twice.code, once.code);
  assert.deepEqual(twice.debts, []);
});

test("idempotent: left-untouched debt shapes stay byte-identical across runs", () => {
  const source = `const el = <ThemeCtx.Consumer>{(t) => <span>{t}</span>}</ThemeCtx.Consumer>;
const rows = items.map((it, i) => <li key={it.id}>{it.name}</li>);`;
  const once = transformJsx(source, "stable.tsx");
  const twice = transformJsx(once.code, "stable.tsx");
  assert.equal(twice.code, once.code);
  // the same debts re-report (the shapes are still there), only line numbers shift
  const messages = (list: string[]): string[] => list.map((d) => d.slice(d.indexOf(":") + 1));
  assert.deepEqual(messages(twice.debts), messages(once.debts));
});

// ------------------------------------------------------------ composition

test("composes with the hooks pass: renames land inside the templates", () => {
  // the CLI order: hooks first, then JSX — so one merged "@orditojs/core" import
  const hooksPass = transformSource(
    `import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="counter">
      <button onClick={() => setCount(count + 1)} disabled={count === 0}>+1</button>
      <p>{count}</p>
    </div>
  );
}
`,
    "Counter.tsx",
  );
  const jsxPass = transformJsx(hooksPass.code, "Counter.tsx");
  assert.match(jsxPass.code, /import \{ signal, html \} from "@orditojs\/core";/);
  assert.match(jsxPass.code, /const count = signal\(0\);/);
  assert.match(jsxPass.code, /onclick=\$\{\(\) => count\.set\(count\(\) \+ 1\)\}/);
  assert.match(jsxPass.code, />\$\{count\(\)\}<\/p>/);
  assert.doesNotMatch(jsxPass.code, /useState|setCount|className/);
  assert.deepEqual(jsxPass.debts, []);
  expectParses(jsxPass.code);
  // the whole chain is idempotent too
  const again = transformJsx(transformSource(jsxPass.code, "Counter.tsx").code, "Counter.tsx");
  assert.equal(again.code, jsxPass.code);
  assert.deepEqual(again.debts, []);
});