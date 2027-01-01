import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generate, encodeTelemetry } from "../scripts/generate-data.mjs";
import { prepareStatic } from "../scripts/prepare-static.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "million-rows-static-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = join(directory, "fixture.bin");
  await writeFile(data, Buffer.from(encodeTelemetry(generate(64))));
  return { directory, data };
}

test("website preparation emits absolute static URLs and the site core facade map", async (t) => {
  const { directory, data } = await fixture(t);
  const destination = join(directory, "public", "examples", "million-rows");
  await prepareStatic({ destination, data, basePath: "/examples/million-rows" });

  const html = await readFile(join(destination, "index.html"), "utf8");
  assert.match(html, /"@orditojs\/core": "\/ordito-core\.js"/);
  assert.match(html, /"@orditojs\/core-original": "https:\/\/esm\.sh\/@orditojs\/core@/);
  assert.match(html, /data-telemetry-url="\/examples\/million-rows\/data\/telemetry\.bin"/);
  assert.match(html, /href="\/examples\/million-rows\/src\/style\.css"/);
  assert.match(html, /src="\/examples\/million-rows\/src\/app\.js"/);
  assert.equal(existsSync(join(destination, "_core")), false);
  assert.equal(existsSync(join(destination, "theme.js")), false);
  assert.equal(existsSync(join(destination, "data", "telemetry.bin")), true);
});

test("standalone preparation is self-contained and excludes source maps and types", async (t) => {
  const { directory, data } = await fixture(t);
  const destination = join(directory, "static");
  await prepareStatic({ destination, data, standalone: true });

  const html = await readFile(join(destination, "index.html"), "utf8");
  assert.match(html, /"@orditojs\/core": "\/_core\/index\.js"/);
  assert.match(html, /src="theme\.js"/);
  assert.match(html, /data-telemetry-url="data\/telemetry\.bin"/);
  assert.equal(existsSync(join(destination, "_core", "index.js")), true);
  assert.equal(existsSync(join(destination, "theme.js")), true);

  const files = await readdir(destination, { recursive: true });
  assert.equal(files.some((file) => file.endsWith(".map")), false);
  assert.equal(files.some((file) => file.endsWith(".d.ts")), false);
});
