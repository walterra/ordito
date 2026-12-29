/**
 * Instance identity guard (#103).
 *
 * The kernel's identity is load-bearing: signals and effects only interact
 * within ONE module instance of this package. When a host application
 * accidentally loads two copies — a version-pinned range resolved by a
 * strict package manager into a second core next to a companion package —
 * the failure is silent: effects registered by a companion on its copy
 * never retrigger signals created on the host's copy.
 *
 * Detection, not enforcement: the first instance loaded in a runtime
 * stamps a well-known registry key; any later second instance warns once
 * via `console.warn` with the dedupe recipe. No behavior changes — the
 * guard exists so the dual-instance failure surfaces at load time instead
 * of as mysterious empty renders.
 *
 * This module is imported by `signal.ts` (the kernel's base module), so
 * every entry point of the package evaluates it. The check runs once per
 * module evaluation — never on the reactive hot path.
 */

/** Well-known registry key: one per JavaScript runtime, shared by every copy. */
const REGISTRY_KEY = Symbol.for("@orditojs/core");

const globalRegistry = globalThis as unknown as Record<symbol, unknown>;

const stamped = globalRegistry[REGISTRY_KEY];
if (stamped === undefined) {
  // First core instance in this runtime — stamp it.
  globalRegistry[REGISTRY_KEY] = true;
} else if (stamped === true) {
  // A core instance loaded before this one — this is a second copy.
  console.warn(
    "[orditojs] More than one copy of @orditojs/core was loaded in this " +
      "runtime. Signals and effects only interact within one module " +
      "instance — companions (ui-components, markdown, icons, arrow, " +
      "testing) registered on a second copy will not retrigger your " +
      "signals, silently. Dedupe to a single version. For package-managed " +
      "apps, e.g. pnpm:\n" +
      "\n" +
      "  # pnpm-workspace.yaml\n" +
      "  overrides:\n" +
      "    '@orditojs/core': '<the version your app pins>'\n" +
      "\n" +
      "then reinstall. For no-build / CDN pages, pin every @orditojs/* " +
      "specifier to one core version with an import map (and a ?deps= pin " +
      "on companions) — see the 'Single core instance' section of the " +
      "README.",
  );
}