#!/usr/bin/env node
/**
 * tools/codemod/cli.ts — thin CLI wrapper for the React → filament transform.
 *
 * Usage: node tools/codemod/cli.ts <file> [--write]
 *
 * Prints the transformed source to stdout (or rewrites the file in place with
 * --write); debts go to stderr as "debt <line>: <message>". Exits 0 on success.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { transformSource } from "./transform.ts";

const args = process.argv.slice(2);
const write = args.includes("--write");
const files = args.filter((a) => !a.startsWith("--"));

if (files.length !== 1) {
  process.stderr.write("usage: node tools/codemod/cli.ts <file> [--write]\n");
  process.exit(1);
}

const path = files[0]!;
const source = readFileSync(path, "utf8");
const { code, debts } = transformSource(source, path);

if (write) {
  writeFileSync(path, code, "utf8");
} else {
  process.stdout.write(code);
}
for (const debt of debts) process.stderr.write(`debt ${debt}\n`);
process.exit(0);