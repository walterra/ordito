#!/usr/bin/env node
/**
 * generate-icon-set.mjs — turn a directory of SVG files into an ordito icon set.
 *
 * This is the documented recipe for adding an icon set (see the package
 * README): point it at any directory of 24x24 (or any viewBox) SVG files and
 * it emits one TypeScript module per icon plus a barrel — deterministic
 * output, byte-identical across runs, with zero dependencies.
 *
 * Usage:
 *   node tools/generate-icon-set.mjs --src <svg-dir> --set <setName>
 *       [--out <dir>] [--license <license-file>] [--note <set note>]
 *
 *   --src      directory of `.svg` files (required)
 *   --set      set name; modules land in <out>/<set>/ (required)
 *   --out      output root for the set folder (default: <package>/src)
 *   --license  a license file to copy to <out>/<set>/LICENSE (optional —
 *              vendored sets MUST ship their upstream license here)
 *   --note     one-line description of the set used in generated JSDoc
 *
 * Emitted per icon (`<out>/<set>/<name>.ts`, `<name>` = file stem):
 *   - `export const <Pascal>Icon: IconComponent` + a default export, both
 *     wrapping a module-level `html` template literal (ordito's skeleton
 *     cache then parses the markup exactly once per call site);
 *   - the icon's path data inlined into the template, so a single-icon
 *     import pulls nothing else but the shared runtime (`../icon.ts`);
 *   - presentation attributes (fill/stroke/stroke-width/linecap/linejoin)
 *     are stripped from the source shapes — color, width and size are live
 *     options on the component instead.
 *
 * The barrel (`<out>/<set>/index.ts`) re-exports each icon by name; it is
 * generated last and sorted by icon name so output is deterministic.
 */
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// --- CLI -------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    args[name] = value;
  }
  return args;
}

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = dirname(here);
const USAGE =
  "usage: node tools/generate-icon-set.mjs --src <svg-dir> --set <name> [--out <dir>] [--license <file>] [--note <text>]";

// --- SVG parsing (regex-based, dependency-free) ------------------------------

/** Presentation attributes the component drives via options instead. */
const STRIPPED_ATTRS = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
]);

/** One source element, normalized: tag name + surviving attributes. */
function normalizeElement(tag, attrText) {
  const attrs = [];
  const attrRe = /([A-Za-z][A-Za-z0-9-]*)="([^"]*)"/g;
  let match;
  while ((match = attrRe.exec(attrText)) !== null) {
    const [, name, value] = match;
    if (!STRIPPED_ATTRS.has(name)) attrs.push(`${name}="${value}"`);
  }
  const suffix = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  return `<${tag}${suffix}></${tag}>`;
}

/**
 * Parse one SVG file into `{ viewBox, elements }`: the viewBox attribute
 * (default `"0 0 24 24"`) and the normalized top-level child elements with
 * presentation attributes stripped (the component applies color/size/stroke
 * as live options). Throws when the file has no `<svg>` root.
 */
export function parseSvg(text) {
  const root = /<svg\b[^>]*>/.exec(text);
  if (root === null) throw new Error("not an SVG file (no <svg> element)");
  const viewBoxMatch = /viewBox="([^"]+)"/.exec(root[0]);
  const viewBox = viewBoxMatch?.[1] ?? "0 0 24 24";
  const close = text.lastIndexOf("</svg>");
  const inner = text.slice(root.index + root[0].length, close);
  const elements = [];
  const elementRe =
    /<([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z][A-Za-z0-9-]*\s*=\s*"[^"]*")*)\s*(?:\/>|><\/\1>)/g;
  let match;
  while ((match = elementRe.exec(inner)) !== null) {
    elements.push(normalizeElement(match[1], match[2] ?? ""));
  }
  if (elements.length === 0) throw new Error("SVG has no drawable elements");
  return { viewBox, elements };
}

// --- Code emission ----------------------------------------------------------

/** `chevron-up` -> `ChevronUp`; the module exports `<Pascal>Icon`. */
export function pascalCase(stem) {
  return stem
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

/**
 * The static `<svg>` attribute prefix shared by both accessibility variants
 * of an icon template. Reactive slots (color/stroke-width/size/class/title)
 * interpolate resolved options; everything else is frozen markup so the
 * whole literal is skeleton-cacheable.
 */
function svgOpen(viewBox, variant) {
  const base =
    `xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="${viewBox}" ` +
    "stroke=${o.color} stroke-width=${o.strokeWidth} " +
    'stroke-linecap="round" stroke-linejoin="round" ' +
    "style=${o.size} class=${o.class} ";
  return variant === "decorative"
    ? `<svg ${base}aria-hidden="true">`
    : `<svg ${base}role="img">`;
}

/** The full module source for one icon. */
export function iconModuleSource(pascal, note, viewBox, elements) {
  const body = elements.map((el) => `\n    ${el}`).join("");
  return `/**
 * ${pascal}Icon — a glyph from the ${note}.
 *
 * Generated by tools/generate-icon-set.mjs — do not edit by hand; edit the
 * source SVG and regenerate instead (recipe in the package README).
 */
import { html } from "@orditojs/core";
import { resolveIconOptions, type IconComponent } from "../icon.ts";

/**
 * ${pascal} icon: call it with options (any field may be a signal) to get a
 * live {@link TemplateResult}. With \`title\` it announces itself
 * (\`role="img"\`); without, it is \`aria-hidden="true"\`.
 */
export const ${pascal}Icon: IconComponent = (options) => {
  const o = resolveIconOptions(options);
  return o.title === undefined
    ? html\`${svgOpen(viewBox, "decorative")}${body}\n  </svg>\`
    : html\`${svgOpen(viewBox, "named")}<title>\${o.title}</title>${body}\n  </svg>\`;
};

export default ${pascal}Icon;
`;
}

/** The barrel source: one named re-export per icon, sorted by module name. */
export function barrelSource(icons, note) {
  const lines = icons.map(
    ({ stem, pascal }) => `export { ${pascal}Icon } from "./${stem}.ts";`,
  );
  return `/**
 * ${note} — barrel of every icon in the set.
 *
 * Generated by tools/generate-icon-set.mjs — do not edit by hand.
 * For the smallest bundle, import individual icons instead:
 * \`import CheckIcon from "@orditojs/icons/<set>/<name>"\`.
 */
${lines.join("\n")}
`;
}

// --- Run --------------------------------------------------------------------

async function main(args) {
  if (args.src === undefined || args.set === undefined) {
    console.error(USAGE);
    process.exit(1);
  }
  const srcDir = resolve(args.src);
  const outDir = resolve(args.out ?? join(pkgRoot, "src"));
  const setDir = join(outDir, args.set);
  const licenseFile = args.license === undefined ? null : resolve(args.license);
  const note = args.note ?? `${args.set} icon set`;

  const entries = await readdir(srcDir);
  const stems = entries
    .filter((name) => name.endsWith(".svg"))
    .map((name) => name.slice(0, -".svg".length))
    .sort();
  if (stems.length === 0) throw new Error(`no .svg files in ${srcDir}`);

  await mkdir(setDir, { recursive: true });

  /** @type {Array<{stem: string, pascal: string}>} */
  const icons = [];
  for (const stem of stems) {
    const text = await readFile(join(srcDir, `${stem}.svg`), "utf8");
    const { viewBox, elements } = parseSvg(text);
    const pascal = pascalCase(stem);
    icons.push({ stem, pascal });
    const target = join(setDir, `${stem}.ts`);
    await writeFile(target, iconModuleSource(pascal, note, viewBox, elements));
  }

  await writeFile(join(setDir, "index.ts"), barrelSource(icons, note));

  if (licenseFile !== null) {
    const license = await readFile(licenseFile, "utf8");
    await writeFile(join(setDir, "LICENSE"), license);
  }

  console.log(
    `generated ${stems.length} icon modules + barrel in ${setDir}${licenseFile === null ? "" : " (+ LICENSE)"}`,
  );
}

// Only run the CLI when executed directly, so tests can import the helpers.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(parseArgs(process.argv.slice(2)));
}