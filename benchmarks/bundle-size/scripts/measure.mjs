#!/usr/bin/env node
/**
 * Bundle-size measurement for the ordito vs frameworks report (docs/bundle-size.md).
 *
 * For every app profile (p0..p3) x framework:
 *   1. compile-to-JS step where the framework has one (svelte: @sveltejs compiler via
 *      `svelte/compiler`; solid: JSX via babel-preset-solid),
 *   2. esbuild --bundle --format=esm --target=esnext, once unminified ("raw") and once
 *      with --minify ("min"),
 *   3. gzip (zlib level 9) and brotli (zlib default) of the MINIFIED bundle — that is
 *      what a CDN actually serves.
 *
 * Prereqs (see benchmarks/bundle-size/README.md):
 *   - node >= 20, network access to npm
 *   - a scratch npm prefix holding the toolchain: esbuild, react, react-dom, preact,
 *     solid-js, vue, svelte, lit, alpinejs, @babel/core, babel-preset-solid
 *   - the ordito workspace built: `pnpm install && pnpm -r --if-present build` at the
 *     repo root
 *
 * Usage:
 *   BENCH_NM=/tmp/ordito-bench/node_modules node benchmarks/bundle-size/scripts/measure.mjs
 *
 * Writes benchmarks/bundle-size/results/results.json and prints a summary table.
 *
 * Notes baked into the config below:
 *   - process.env.NODE_ENV is defined as "production" and Vue's __DEV__/__VUE_PROD_*
 *     feature flags are defined false, so every framework bundles its production path
 *     (react without these flags would ship the development build).
 *   - @orditojs/core and @orditojs/ui-components are symlinked into BENCH_NM by this
 *     script so imports resolve exactly like a consumer's node_modules (through the
 *     packages' exports maps).
 */
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { mkdirSync, rmSync, symlinkSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { gzipSync, brotliCompressSync } from "node:zlib";

const require = createRequire(import.meta.url);
const BENCH_NM = process.env.BENCH_NM ?? "/tmp/ordito-bench/node_modules";
if (!existsSync(join(BENCH_NM, "esbuild"))) {
  console.error(`esbuild not found in BENCH_NM (${BENCH_NM}). Install the toolchain first (see README.md).`);
  process.exit(1);
}
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(SCRIPT_DIR, "..");
const ROOT = resolve(BENCH_DIR, "..", "..");
const APPS = join(BENCH_DIR, "apps");
const BUILD = join(BENCH_DIR, "build"); // gitignored scratch output

const esbuild = await import(pathToFileURL(join(BENCH_NM, "esbuild", "lib", "main.js")).href);

/** Strip machine-specific prefixes so results.json is portable. */
function relPath(p) {
  let m;
  if ((m = p.match(/node_modules\/(.*)$/))) return `node_modules/${m[1]}`;
  if ((m = p.match(/packages\/(.*)$/))) return `packages/${m[1]}`;
  if ((m = p.match(/\/apps\/(.*)$/))) return `apps/${m[1]}`;
  if ((m = p.match(/\/build\/(.*)$/))) return `build/${m[1]}`;
  return p;
}

// --- link workspace packages into BENCH_NM so bare imports resolve like a consumer ---
for (const [name, dir] of [
  ["@orditojs/core", join(ROOT, "packages", "core")],
  ["@orditojs/ui-components", join(ROOT, "packages", "ui-components")],
]) {
  const scopeDir = join(BENCH_NM, name.split("/")[0]);
  if (!existsSync(scopeDir)) mkdirSync(scopeDir, { recursive: true });
  const link = join(BENCH_NM, ...name.split("/"));
  if (existsSync(link)) rmSync(link, { recursive: true, force: true });
  symlinkSync(dir, link, "dir");
}

const DEFINES = {
  "process.env.NODE_ENV": '"production"',
  __DEV__: "false",
  __VUE_PROD_DEVTOOLS__: "false",
  __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
};

/** Which entry file to bundle for a (framework, profile) pair, after any compile step. */
function prepareEntry(framework, profile) {
  const dir = join(BUILD, framework, profile);
  mkdirSync(dir, { recursive: true });
  if (framework === "svelte") {
    const svelteCompiler = require(
      require.resolve("svelte/compiler", { paths: [BENCH_NM] }),
    );
    const source = readFileSync(join(APPS, framework, profile, "App.svelte"), "utf8");
    const compiled = svelteCompiler.compile(source, {
      filename: "App.svelte",
      generate: "client",
      dev: false,
    });
    writeFileSync(join(dir, "App.js"), compiled.js.code);
    writeFileSync(
      join(dir, "main.js"),
      [
        'import { mount } from "svelte";',
        'import App from "./App.js";',
        'mount(App, { target: document.getElementById("app") });',
        "",
      ].join("\n"),
    );
    return join(dir, "main.js");
  }
  if (framework === "solid") {
    const babel = require(require.resolve("@babel/core", { paths: [BENCH_NM] }));
    const out = babel.transformFileSync(join(APPS, framework, profile, "app.jsx"), {
      babelrc: false,
      configFile: false,
      presets: [[require.resolve("babel-preset-solid", { paths: [BENCH_NM] }), { generate: "dom" }]],
    });
    writeFileSync(join(dir, "main.js"), out.code);
    return join(dir, "main.js");
  }
  return join(APPS, framework, profile, "main.js");
}

async function bundleSize(entry) {
  const common = {
    bundle: true,
    format: "esm",
    target: "esnext",
    define: DEFINES,
    // "production" condition so esm-env (svelte's dev/prod switch) statically
    // resolves to false and the dev code is dead-code-eliminated.
    conditions: ["production"],
    logLevel: "silent",
    absWorkingDir: BENCH_NM, // so node_modules in the scratch prefix resolve
    nodePaths: [BENCH_NM],
  };
  const raw = await esbuild.build({ ...common, entryPoints: [entry], write: false, metafile: true });
  const min = await esbuild.build({ ...common, entryPoints: [entry], write: false, minify: true, metafile: true });
  const rawBytes = Buffer.from(raw.outputFiles[0].text).byteLength;
  const minBytes = Buffer.from(min.outputFiles[0].text).byteLength;
  const minBuf = Buffer.from(min.outputFiles[0].text);
  // modules actually included in the MINIFIED output (bytesInOutput > 0), not merely parsed
  const outKey = Object.keys(min.metafile.outputs)[0];
  const modules = Object.entries(min.metafile.outputs[outKey].inputs)
    .filter(([, v]) => v.bytesInOutput > 0)
    .map(([k]) => relPath(k))
    .sort();
  return {
    sizes: {
      raw: rawBytes,
      min: minBytes,
      gzip: gzipSync(minBuf, { level: 9 }).byteLength,
      brotli: brotliCompressSync(minBuf).byteLength,
    },
    modules,
  };
}

const MATRIX = [
  ["ordito", ["p0", "p1", "p2", "p3"]],
  ["ordito-floor", ["p0"]],
  ["ordito-kitchen", ["p0"]],
  ["solid-uncompiled", ["p0"]],
  ["react", ["p0", "p1", "p2", "p3"]],
  ["preact", ["p0", "p1", "p2", "p3"]],
  ["solid", ["p0", "p1", "p2", "p3"]],
  ["vue", ["p0", "p1", "p2", "p3"]],
  ["vue-runtime", ["p0"]],
  ["svelte", ["p0", "p1", "p2", "p3"]],
  ["lit", ["p0", "p1", "p2", "p3"]],
  ["alpine", ["p0", "p1", "p2", "p3"]],
];

const versions = {};
const readVersion = (pkg) => {
  try {
    return JSON.parse(readFileSync(join(BENCH_NM, pkg, "package.json"), "utf8")).version;
  } catch {
    return null;
  }
};
for (const pkg of ["esbuild", "react", "react-dom", "preact", "solid-js", "vue", "svelte", "lit", "alpinejs", "@babel/core", "babel-preset-solid", "@orditojs/core", "@orditojs/ui-components"]) {
  versions[pkg] = readVersion(pkg);
}

const results = {
  measuredAt: new Date().toISOString(),
  node: process.version,
  versions,
  builds: [],
};

rmSync(BUILD, { recursive: true, force: true });
for (const [framework, profiles] of MATRIX) {
  for (const profile of profiles) {
    const entry = prepareEntry(framework, profile);
    const { sizes, modules } = await bundleSize(entry);
    results.builds.push({
      framework,
      profile,
      ...sizes,
      moduleCount: modules.length,
      modules,
    });
    console.error(`${framework}/${profile}: raw=${sizes.raw} min=${sizes.min} gz=${sizes.gzip} br=${sizes.brotli} (${modules.length} modules)`);
  }
}

const outDir = join(BENCH_DIR, "results");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2) + "\n");

// --- summary table ---
const kb = (n) => (n / 1024).toFixed(1).padStart(6);
const fmt = (n) => String(n).padStart(7);
console.log("framework/profile".padEnd(22) + "raw".padStart(8) + "min".padStart(8) + "gz".padStart(8) + "br".padStart(8));
for (const b of results.builds) {
  console.log(`${b.framework}/${b.profile}`.padEnd(22) + fmt(b.raw) + fmt(b.min) + fmt(b.gzip) + fmt(b.brotli));
}
console.log(`\nwrote ${join(outDir, "results.json")}`);