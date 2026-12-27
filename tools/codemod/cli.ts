#!/usr/bin/env node
/**
 * tools/codemod/cli.ts — thin CLI wrapper for the React → ordito transform.
 *
 * Usage: node tools/codemod/cli.ts <file> [--write] [--jsx]
 *
 * Prints the transformed source to stdout (or rewrites the file in place with
 * --write); debts go to stderr as "debt <line>: <message>". Exits 0 on success.
 *
 * With --jsx, the hooks pass (transform.ts) runs first and the JSX →
 * html-template pass (jsx-transform.ts) after, so hook renames inside
 * handlers and children are applied before the templates are emitted.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { transformSource } from "./transform.ts";
import { transformJsx } from "./jsx-transform.ts";

const args = process.argv.slice(2);
const write = args.includes("--write");
const jsx = args.includes("--jsx");
const files = args.filter((a) => !a.startsWith("--"));

if (files.length !== 1) {
  process.stderr.write("usage: node tools/codemod/cli.ts <file> [--write] [--jsx]\n");
  process.exit(1);
}

const path = files[0]!;
let current = readFileSync(path, "utf8");
const debts: string[] = [];

const hooksPass = transformSource(current, path);
current = hooksPass.code;
debts.push(...hooksPass.debts);

if (jsx) {
  const jsxPass = transformJsx(current, path);
  current = jsxPass.code;
  debts.push(...jsxPass.debts);
}

if (write) {
  writeFileSync(path, current, "utf8");
} else {
  process.stdout.write(current);
}
for (const debt of debts) process.stderr.write(`debt ${debt}\n`);
process.exit(0);