/**
 * icons.test.ts — @orditojs/icons: rendering contract (viewBox/paths,
 * size/color/stroke application), reactive options (a signal-driven size
 * wakes exactly its own binding effect), the accessibility contract
 * (title → role=img + <title>, no title → aria-hidden), skeleton-cache
 * behavior (no re-parse across renders, including keyed() list updates),
 * SSR safety via renderToString, a bundle-graph heuristic for the
 * tree-shake budget over the emitted dist files, and the generator
 * script's emitted-module shape + determinism on a fixture SVG dir.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync, mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import {
  signal,
  batch,
  mount,
  keyed,
  html,
  renderToString,
  startTracing,
  parseCacheStats,
  resetParseCacheStats,
} from "@orditojs/core";

import { CheckIcon } from "../src/heroicons/index.ts";
import { TrashIcon, BellIcon } from "../src/heroicons/index.ts";
import checkIconDefault from "../src/heroicons/check.ts";
import { SpinnerIcon } from "../src/ui/index.ts";
import * as rootBarrel from "../src/index.ts";
import type { IconOptions, IconComponent } from "../src/index.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as @orditojs/core's own tests). The DOM
// types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

interface Env {
  /** A host element to mount into (appended to the jsdom body). */
  host: Element;
  /** The single <svg> the host rendered. */
  svg(): Element;
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    host,
    svg: () => {
      const svg = host.querySelector("svg");
      assert.ok(svg !== null, "expected an <svg> to have rendered");
      return svg;
    },
  };
}

/** Wait for queued microtasks (kernel effect flushes, keyed reconciliation). */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

// --- rendering contract -----------------------------------------------------

test("icon renders an <svg> with the set viewBox and its path data", () => {
  const env = setup();
  mount(CheckIcon(), env.host);
  const svg = env.svg();
  assert.equal(svg.tagName.toLowerCase(), "svg");
  assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
  const path = svg.querySelector("path");
  assert.ok(path !== null, "expected the check glyph's <path>");
  assert.equal(path.getAttribute("d"), "M4.5 12.75L10.5 18.75L19.5 5.25");
  // A different icon module carries its own path data.
  assert.notEqual(
    path.getAttribute("d"),
    readSrc("trash.ts").match(/d="([^"]+)"/)?.[1],
  );
});

test("defaults: size 1em inline style, currentColor stroke, 1.5 stroke-width", () => {
  const env = setup();
  mount(CheckIcon(), env.host);
  const svg = env.svg();
  // CSSOM writes serialize with a trailing ";" — see the CSP note in core's dom/template.ts.
  assert.equal(svg.getAttribute("style"), "width: 1em; height: 1em;");
  assert.equal(svg.getAttribute("stroke"), "currentColor");
  assert.equal(svg.getAttribute("stroke-width"), "1.5");
});

test("size (px number and CSS length), color and stroke are applied", () => {
  const env = setup();
  mount(CheckIcon({ size: 24, color: "#e11d48", stroke: 2 }), env.host);
  let svg = env.svg();
  assert.equal(svg.getAttribute("style"), "width: 24px; height: 24px;");
  assert.equal(svg.getAttribute("stroke"), "#e11d48");
  assert.equal(svg.getAttribute("stroke-width"), "2");

  const cssEnv = setup();
  mount(CheckIcon({ size: "2em", class: "icon-check" }), cssEnv.host);
  const cssSvg = cssEnv.svg();
  assert.equal(cssSvg.getAttribute("style"), "width: 2em; height: 2em;");
  assert.equal(cssSvg.getAttribute("class"), "icon-check");
});

test("options may arrive as a thunk, evaluated once at call time", () => {
  let calls = 0;
  const env = setup();
  mount(
    CheckIcon(() => {
      calls += 1;
      return { size: 8 };
    }),
    env.host,
  );
  assert.equal(calls, 1);
  assert.equal(env.svg().getAttribute("style"), "width: 8px; height: 8px;");
});

// --- reactive options -------------------------------------------------------

test("signal-driven size resizes reactively — exactly one effect wakes", async () => {
  const env = setup();
  const size = signal(16);
  mount(CheckIcon({ size }), env.host);
  await settle();
  assert.equal(env.svg().getAttribute("style"), "width: 16px; height: 16px;");

  const trace = startTracing();
  trace.reset();
  batch(() => size.set(32));
  await settle();
  // Only the size binding's effect ran — nothing else in the tree woke.
  assert.equal(trace.effectRuns(), 1);
  assert.equal(env.svg().getAttribute("style"), "width: 32px; height: 32px;");
  trace.stop();
});

test("signal-driven color and title update reactively", async () => {
  const env = setup();
  const color = signal("currentColor");
  const title = signal("Confirm");
  mount(CheckIcon({ color, title }), env.host);
  await settle();
  assert.equal(env.svg().getAttribute("stroke"), "currentColor");
  assert.equal(env.svg().getAttribute("role"), "img");
  assert.equal(env.svg().querySelector("title")?.textContent, "Confirm");

  batch(() => {
    color.set("#0ea5e9");
    title.set("Approved");
  });
  await settle();
  assert.equal(env.svg().getAttribute("stroke"), "#0ea5e9");
  assert.equal(env.svg().querySelector("title")?.textContent, "Approved");
});

// --- accessibility ----------------------------------------------------------

test("title renders role=img + a <title> element; no title renders aria-hidden", () => {
  const named = setup();
  mount(CheckIcon({ title: "Close" }), named.host);
  const namedSvg = named.svg();
  assert.equal(namedSvg.getAttribute("role"), "img");
  assert.equal(namedSvg.getAttribute("aria-hidden"), null);
  assert.equal(namedSvg.querySelector("title")?.textContent, "Close");

  const decorative = setup();
  mount(TrashIcon(), decorative.host);
  const decoSvg = decorative.svg();
  assert.equal(decoSvg.getAttribute("aria-hidden"), "true");
  assert.equal(decoSvg.getAttribute("role"), null);
  assert.equal(decoSvg.querySelector("title"), null);
});

// --- skeleton cache ---------------------------------------------------------

test("the skeleton cache means no re-parse per render (one miss, one hit per site)", () => {
  setup();
  // BellIcon is rendered nowhere else in this file, so its two template
  // literals are guaranteed cold: the counters are process-wide and
  // resetParseCacheStats zeroes counters, not cached skeletons.
  resetParseCacheStats();
  BellIcon(); // first decorative render: 1 miss (parse)
  BellIcon(); // second: cached skeleton — 1 hit
  BellIcon({ title: "x" }); // first named render: 1 miss (other variant)
  BellIcon({ title: "y" }); // 1 hit
  assert.deepEqual(parseCacheStats(), { hits: 2, misses: 2 });
});

test("icons inside keyed() list items re-render without new parses", async () => {
  const env = setup();
  const items = signal(["a", "b", "c"]);
  const result = keyed(items, { key: (s: string) => s }, (s: string) =>
    CheckIcon({ title: s }),
  );
  mount(result, env.host);
  await settle();
  assert.equal(env.host.querySelectorAll("svg").length, 3);

  const before = parseCacheStats();
  // Grow and shrink the list: surviving items keep their nodes, the new
  // item renders through the SAME cached template literal.
  batch(() => items.set(["a", "b", "c", "d"]));
  await settle();
  const afterAdd = parseCacheStats();
  assert.equal(afterAdd.misses, before.misses, "no template was re-parsed");
  assert.ok(afterAdd.hits > before.hits, "cached skeletons were reused");

  batch(() => items.set(["c", "d"]));
  await settle();
  const afterRemove = parseCacheStats();
  assert.equal(afterRemove.misses, before.misses, "still no re-parse");
  assert.equal(env.host.querySelectorAll("svg").length, 2);
  result.dispose();
});

// --- SSR --------------------------------------------------------------------

test("renderToString serializes icons (SSR-safe)", () => {
  const markup = renderToString(CheckIcon({ size: 20, title: "Check" }));
  assert.match(markup, /<svg[^>]*viewBox="0 0 24 24"/);
  assert.match(markup, /role="img"/);
  assert.match(markup, /<title>Check<\/title>/);
  assert.match(markup, /style="width: 20px; height: 20px;?"/);

  const decorative = renderToString(TrashIcon());
  assert.match(decorative, /aria-hidden="true"/);
  assert.doesNotMatch(decorative, /<title>/);
});

test("icons compose inside a larger html template", () => {
  const markup = renderToString(
    html`<button type="button">${CheckIcon({ size: 16 })} Confirm</button>`,
  );
  assert.match(markup, /^<button type="button"><svg/);
  assert.match(markup, /Confirm<\/button>$/);
});

// --- tree-shake budget (static import-graph heuristic over dist) ------------

const PKG_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST_BUILT = existsSync(join(PKG_ROOT, "dist/heroicons/check.js"));

/** Read a source file from the package's src tree (for path-data checks). */
function readSrc(name: string): string {
  return readFileSync(join(PKG_ROOT, "src/heroicons", name), "utf8");
}

/** Static import specifiers of an emitted ES module (from/import statements). */
function importSpecifiers(js: string): string[] {
  const specs: string[] = [];
  const re = /(?:^|\n)\s*(?:import|export)[^;"']*?from\s*"([^"]+)"/g;
  let match;
  while ((match = re.exec(js)) !== null) {
    if (match[1] !== undefined) specs.push(match[1]);
  }
  return specs;
}

test(
  "tree-shake budget: single-icon modules pull only core + the shared runtime, barrels export-only",
  { skip: DIST_BUILT ? false : "dist not built yet (repo build runs before tests)" },
  async () => {
    for (const set of ["heroicons", "ui"] as const) {
      const dir = join(PKG_ROOT, "dist", set);
      const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
      assert.ok(files.length > 0, `${set}: expected emitted modules`);

      for (const file of files) {
        const js = readFileSync(join(dir, file), "utf8");
        const specifiers = importSpecifiers(js);
        if (file === "index.js") {
          // The barrel may only re-export: export statements naming sibling
          // modules, no other imports, no path data of its own.
          assert.ok(
            specifiers.every((s) => s.startsWith("./")),
            `${set}/index.js imports non-sibling modules: ${specifiers.join(", ")}`,
          );
          assert.ok(
            !/ d="/.test(js),
            `${set}/index.js must not carry icon path data beyond re-exports`,
          );
          const codeLines = js
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l.length > 0 && !l.startsWith("*") && !l.startsWith("/"));
          assert.ok(
            codeLines.every((l) =>
              /^export \{ \w+ \} from "\.\/[\w-]+\.js";$/.test(l),
            ),
            `${set}/index.js contains statements beyond re-exports`,
          );
        } else {
          // Every icon module is independently importable and pulls in only
          // @orditojs/core plus the shared runtime — never a sibling icon.
          for (const spec of specifiers) {
            assert.ok(
              spec === "@orditojs/core" || spec === "../icon.js",
              `${set}/${file} imports unexpected module "${spec}"`,
            );
          }
          const mod: unknown = await import(
            new URL(`file://${join(dir, file)}`).href
          );
          const named = Object.keys(mod as Record<string, unknown>);
          assert.ok(
            named.some((k) => k.endsWith("Icon")),
            `${set}/${file} exports no <Name>Icon`,
          );
          assert.equal(
            typeof (mod as { default: unknown }).default,
            "function",
            `${set}/${file} has a default export`,
          );
        }
      }
    }

    // check.js carries ITS path data inline and none of its siblings'.
    const checkJs = readFileSync(join(PKG_ROOT, "dist/heroicons/check.js"), "utf8");
    assert.match(checkJs, /M4\.5 12\.75L10\.5 18\.75L19\.5 5\.25/);
    assert.doesNotMatch(
      checkJs,
      / d="M2[^"]*"/, // trash's data begins with an M2… — never in check.js
    );
  },
);

// --- generator script -------------------------------------------------------

const GENERATOR = join(PKG_ROOT, "tools/generate-icon-set.mjs");

const FIXTURE_SVG = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M4 12L9 17L20 6" stroke="#0F172A" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

/** Write a tiny two-icon SVG fixture dir; return its path. */
async function writeFixtureDir(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "ordito-icons-gen-"));
  const svgDir = join(root, "svgs");
  await mkdir(svgDir, { recursive: true });
  await writeFile(join(svgDir, "check-mini.svg"), FIXTURE_SVG);
  await writeFile(join(svgDir, "star-mini.svg"), FIXTURE_SVG);
  await writeFile(join(root, "LICENSE.txt"), "fixture license");
  return root;
}

function runGenerator(root: string, out: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        GENERATOR,
        "--src",
        join(root, "svgs"),
        "--set",
        "mini",
        "--out",
        out,
        "--license",
        join(root, "LICENSE.txt"),
        "--note",
        "fixture set",
      ],
      { stdio: "pipe" },
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`generator exited ${code}: ${stderr}`)),
    );
  });
}

test("generator: emits module shape on a fixture SVG dir, deterministically", async () => {
  const root = await writeFixtureDir();
  const outA = join(root, "out-a");
  const outB = join(root, "out-b");
  await runGenerator(root, outA);
  await runGenerator(root, outB);

  // Emitted files: one module per SVG + barrel + license copy.
  const setDir = join(outA, "mini");
  for (const name of ["check-mini.ts", "star-mini.ts", "index.ts", "LICENSE"]) {
    assert.ok(
      existsSync(join(setDir, name)),
      `expected mini/${name} to be emitted`,
    );
  }

  // Module shape: named + default export wrapping an html template literal,
  // core as the only runtime import, path data inlined, presentation
  // attributes stripped, viewBox carried over.
  const module = readFileSync(join(setDir, "check-mini.ts"), "utf8");
  assert.match(module, /export const CheckMiniIcon: IconComponent =/);
  assert.match(module, /export default CheckMiniIcon;/);
  assert.match(module, /import \{ html \} from "@orditojs\/core";/);
  assert.match(module, /import \{ resolveIconOptions, type IconComponent \} from "\.\.\/icon\.ts";/);
  assert.match(module, /viewBox="0 0 24 24"/);
  assert.match(module, /d="M4 12L9 17L20 6"/);
  assert.doesNotMatch(module, /#0F172A/, "presentation stroke must be stripped");
  assert.doesNotMatch(module, /stroke-width="1\.5"/, "stroke-width must be stripped");

  // Barrel: one sorted named re-export per icon.
  const barrel = readFileSync(join(setDir, "index.ts"), "utf8");
  assert.match(barrel, /export \{ CheckMiniIcon \} from "\.\/check-mini\.ts";/);
  assert.match(barrel, /export \{ StarMiniIcon \} from "\.\/star-mini\.ts";/);
  const exportsOrder = barrel
    .split("\n")
    .filter((l) => l.startsWith("export"))
    .map((l) => l.slice("export { ".length));
  assert.deepEqual(exportsOrder, [...exportsOrder].sort(), "barrel is sorted");

  // License copy + determinism: two runs produce byte-identical trees.
  assert.equal(
    readFileSync(join(setDir, "LICENSE"), "utf8"),
    "fixture license",
  );
  for (const name of ["check-mini.ts", "star-mini.ts", "index.ts", "LICENSE"]) {
    assert.equal(
      readFileSync(join(setDir, name), "utf8"),
      readFileSync(join(outB, "mini", name), "utf8"),
      `${name} is not deterministic across runs`,
    );
  }
});

// --- barrels & types ---------------------------------------------------------

test("both sets ship through the barrels; the option types describe the contract", () => {
  // Default export of the single-icon module equals the barrel's named one.
  assert.equal(checkIconDefault, CheckIcon);
  // Every heroicons/ui module is reachable from the root barrel too.
  assert.equal(
    (rootBarrel as Record<string, unknown>).CheckIcon,
    CheckIcon,
  );
  assert.equal(
    (rootBarrel as Record<string, unknown>).SpinnerIcon,
    SpinnerIcon,
  );
  // The option/component types are shapes, not values — runtime smoke:
  // a fully-populated options object renders.
  const options: IconOptions = {
    size: 18,
    color: "tomato",
    stroke: 3,
    title: "Alert",
    class: "x y",
  };
  const component: IconComponent = SpinnerIcon;
  const markup = renderToString(component(options));
  assert.match(markup, /role="img"/);
  assert.match(markup, /class="x y"/);
});