/**
 * peer-range-guard.test.ts: CI guard for the companion peer ranges.
 *
 * The ecosystem is pre-1.0.0: packages must never reach 1.0.0 and no major
 * bump is ever allowed. changesets' assemble-release-plan escalates a
 * peer-dependent to MAJOR when the peer has a minor/major release AND the
 * new peer version is outside the declared peer range (the
 * `onlyUpdatePeerDependentsWhenOutOfRange` config flag keeps only the
 * out-of-range half of that rule — see .changeset/config.json). So a
 * companion whose peerDependencies["@orditojs/core"] range does not include
 * core's NEXT version would be silently escalated to 1.0.0 by the release
 * PR — exactly the bug behind the bad release train of #110.
 *
 * This guard enforces the re-pin discipline: for each companion, the
 * declared core peer range must include core's UPCOMING version, computed
 * from the pending changesets (NOT core's current package.json version —
 * during a transition core's package.json still says e.g. 0.10.0 while
 * pending minor changesets make coreNext 0.11.0, and comparing against
 * the stale version would falsely fail).
 *
 * When core's next release falls out of a companion's range, the fix is a
 * deliberate re-pin of that range (usually to the new "^<minor>.0"), NOT a
 * widened cross-minor range — the ecosystem is pre-1.0.0 and strict-to-
 * current-minor is the maintainer-approved stance.
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type ReleaseType, inc, satisfies } from "semver";

// packages/core/test -> repo root
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const COMPANIONS = ["animation", "arrow", "icons", "markdown", "testing", "ui-components"] as const;

const BUMP_RANK: Record<string, number> = { patch: 0, minor: 1, major: 2 };

interface CompanionPeerRange {
  pkg: string;
  range: string;
}

function readJson(file: string): any {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Companion package dirs 1:1 with names; read the declared core peer range. */
function readCompanionPeerRanges(): CompanionPeerRange[] {
  return COMPANIONS.map((dir) => {
    const pkgJson = readJson(path.join(repoRoot, "packages", dir, "package.json"));
    const peer = pkgJson?.peerDependencies?.["@orditojs/core"];
    assert.equal(
      typeof peer,
      "string",
      `@orditojs/${dir} must declare @orditojs/core as a peerDependency (got ${JSON.stringify(peer)})`,
    );
    return { pkg: pkgJson.name as string, range: peer as string };
  });
}

/**
 * Highest pending bump type for @orditojs/core across .changeset/*.md
 * frontmatter. Changesets batches several pending minors into ONE minor
 * bump, so only the HIGHEST bump type matters.
 */
function computeCoreNext(): { coreNext: string; highestBump: string | null } {
  const coreVersion = readJson(path.join(repoRoot, "packages/core/package.json")).version as string;
  const changesetDir = path.join(repoRoot, ".changeset");
  let highestBump: string | null = null;
  for (const file of readdirSync(changesetDir)) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const content = readFileSync(path.join(changesetDir, file), "utf8");
    // Frontmatter is the block between the first two '---' lines.
    const match = /^---\n([\s\S]*?)\n---/.exec(content);
    assert.ok(match, `.changeset/${file} has no frontmatter block`);
    const frontmatter = match[1] as string;
    for (const line of frontmatter.split("\n")) {
      const entry = /^\s*['"]?@orditojs\/core['"]?\s*:\s*(patch|minor|major)\s*$/.exec(line);
      if (!entry) continue;
      const bump = entry[1] as string;
      if (highestBump === null || BUMP_RANK[bump]! > BUMP_RANK[highestBump]!) highestBump = bump;
    }
  }
  // None pending -> core stays at its current version; otherwise bump the
  // current version by the HIGHEST pending bump type (one minor covers all).
  const coreNext = highestBump === null ? coreVersion : (inc(coreVersion, highestBump as ReleaseType) as string);
  return { coreNext, highestBump };
}

test("companions' core peer ranges include core's upcoming version (no changesets major escalation)", () => {
  const { coreNext } = computeCoreNext();
  for (const { pkg, range } of readCompanionPeerRanges()) {
    assert.ok(
      satisfies(coreNext, range),
      `${pkg} peer range ${range} does not include core's upcoming version ${coreNext} — re-pin the peer range (this prevents a changesets major bump)`,
    );
  }
});