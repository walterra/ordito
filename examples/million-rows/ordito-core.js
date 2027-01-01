/**
 * Standalone ordito-checkout adapter for the million-rows example.
 *
 * The example's import map uses /ordito-core.js in both hosting modes:
 * - this file is served by examples/million-rows/server.mjs and re-exports
 *   the workspace build mounted at /_core/;
 * - orditojs.dev already serves its pinned /ordito-core.js facade, which
 *   re-exports the published core and supplies the site's HTML/SVG adapter.
 *
 * Do not copy this file over the website's root facade when preparing the
 * static demo; the website mode intentionally uses the existing facade.
 */
export * from "/_core/index.js";
