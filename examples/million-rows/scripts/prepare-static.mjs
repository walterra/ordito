#!/usr/bin/env node
/**
 * Prepare the million-rows example as static files.
 *
 * Website mode (default):
 *   node scripts/prepare-static.mjs /path/to/orditojs-dev/public/examples/million-rows
 *   Uses the website's existing /ordito-core.js and /theme.js. The dataset URL
 *   is rewritten to an absolute /examples/million-rows/... URL.
 *
 * Self-contained mode:
 *   node scripts/prepare-static.mjs /tmp/million-rows-static --standalone
 *   Copies core's built files and the theme controller, and rewrites the
 *   import map to /_core/index.js. Any static file server can host the result.
 *
 * Use --data /path/to/telemetry.bin to provide a small e2e fixture instead of
 * generating the default 1M-row dataset. Use --base-path to change the public
 * URL prefix in website mode.
 */

import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generate, encodeTelemetry, ROW_COUNT } from "./generate-data.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = resolve(HERE, "..");
const REPO = resolve(EXAMPLE, "../..");
const DEFAULT_BASE_PATH = "/examples/million-rows";
const PUBLIC_FILES = ["src/app.js", "src/engine.js", "src/style.css"];

function usage() {
  return `Usage: node scripts/prepare-static.mjs <destination> [options]

Options:
  --standalone       copy core dist + theme.js for any static host
  --data <file>      use an existing IPC fixture instead of generating 1M rows
  --base-path <url>  public prefix in website mode (default: ${DEFAULT_BASE_PATH})
  --help             show this help`;
}

export function parseArgs(argv) {
  let destination;
  let data;
  let standalone = false;
  let basePath = DEFAULT_BASE_PATH;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--standalone") {
      standalone = true;
    } else if (arg === "--data") {
      const value = argv[++i];
      if (!value) throw new Error("--data needs a file path");
      data = resolve(value);
    } else if (arg === "--base-path") {
      const value = argv[++i];
      if (!value) throw new Error("--base-path needs a URL prefix");
      basePath = value;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown argument: ${arg}`);
    } else if (destination === undefined) {
      destination = resolve(arg);
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }

  if (help) return { help: true };
  if (destination === undefined) throw new Error("a destination directory is required");
  return { destination, data, standalone, basePath };
}

function replaceRequired(text, from, to, label) {
  if (!text.includes(from)) throw new Error(`could not find ${label} in index.html`);
  return text.replace(from, to);
}

function withImportMap(html, imports) {
  const pattern = /<script type="importmap">[\s\S]*?<\/script>/;
  if (!pattern.test(html)) throw new Error("could not find the import map in index.html");
  return html.replace(
    pattern,
    `<script type="importmap">${JSON.stringify({ imports }, null, 2)}</script>`,
  );
}

async function copyJavaScript(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyJavaScript(from, to);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      await copyFile(from, to);
    }
  }
}

async function ensureDataset(sourceData, explicit) {
  if (existsSync(sourceData)) return;
  if (explicit) throw new Error(`dataset does not exist: ${sourceData}`);
  console.log(`generating ${ROW_COUNT.toLocaleString("en-US")} rows at ${sourceData}`);
  const bytes = encodeTelemetry(generate(ROW_COUNT));
  await mkdir(dirname(sourceData), { recursive: true });
  await writeFile(sourceData, Buffer.from(bytes));
}

export async function prepareStatic(options) {
  const destination = resolve(options.destination);
  const standalone = options.standalone === true;
  const basePath = options.basePath ?? DEFAULT_BASE_PATH;
  const sourceData = options.data ? resolve(options.data) : join(EXAMPLE, "data", "telemetry.bin");
  await ensureDataset(sourceData, Boolean(options.data));

  const coreDist = join(REPO, "packages", "core", "dist");
  if (standalone && !existsSync(join(coreDist, "index.js"))) {
    throw new Error("packages/core/dist is missing; run pnpm run build first");
  }

  let html = await readFile(join(EXAMPLE, "index.html"), "utf8");
  if (standalone) {
    html = withImportMap(html, { "@orditojs/core": "/_core/index.js" });
    html = replaceRequired(html, 'src="/theme.js"', 'src="theme.js"', "the theme script");
  } else {
    const coreManifest = JSON.parse(
      await readFile(join(REPO, "packages", "core", "package.json"), "utf8"),
    );
    html = withImportMap(html, {
      "@orditojs/core": "/ordito-core.js",
      // The website facade re-exports this bare specifier. Keep the same
      // pinned core version as the site's own import map.
      "@orditojs/core-original": `https://esm.sh/@orditojs/core@${coreManifest.version}`,
    });
    const publicBase = basePath.replace(/\/+$/, "");
    html = replaceRequired(
      html,
      'data-telemetry-url="data/telemetry.bin"',
      `data-telemetry-url="${publicBase}/data/telemetry.bin"`,
      "the dataset URL",
    );
    // Astro uses trailingSlash: never. Absolute URLs keep the same HTML
    // working at /examples/million-rows and /examples/million-rows/.
    html = replaceRequired(
      html,
      'href="src/style.css"',
      `href="${publicBase}/src/style.css"`,
      "the stylesheet URL",
    );
    html = replaceRequired(
      html,
      'src="src/app.js"',
      `src="${publicBase}/src/app.js"`,
      "the app URL",
    );
  }

  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, "index.html"), html);
  for (const file of PUBLIC_FILES) {
    const target = join(destination, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(EXAMPLE, file), target);
  }
  await mkdir(join(destination, "data"), { recursive: true });
  await copyFile(sourceData, join(destination, "data", "telemetry.bin"));

  if (standalone) {
    await copyJavaScript(coreDist, join(destination, "_core"));
    await copyFile(join(EXAMPLE, "theme.js"), join(destination, "theme.js"));
  }

  return { destination, standalone, data: join(destination, "data", "telemetry.bin") };
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
    } else {
      const result = await prepareStatic(options);
      console.log(`prepared ${result.standalone ? "self-contained" : "website"} static demo at ${result.destination}`);
      console.log(`dataset: ${result.data}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 1;
  }
}
