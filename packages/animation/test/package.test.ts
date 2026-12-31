import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

interface PackFile {
  path: string;
}

test("the npm package includes README.md and LICENSE", () => {
  const output = execFileSync(
    "npm",
    ["pack", "--dry-run", "--ignore-scripts", "--loglevel=error", "--json"],
    { cwd: packageRoot, encoding: "utf8" },
  );
  const [pack] = JSON.parse(output) as [{ files: PackFile[] }];

  for (const path of ["README.md", "LICENSE"]) {
    assert.ok(
      pack.files.some((file) => file.path === path),
      `npm pack must include packages/animation/${path}`,
    );
  }
});
