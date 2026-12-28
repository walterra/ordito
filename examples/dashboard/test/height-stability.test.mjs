/**
 * Height-stability contract for the layout chrome.
 *
 * The selection page-jump bug was CSS-level: the chip strip grew taller as
 * filters accumulated (chips wrapped inside the topbar row), so every
 * selection pushed the whole page down. jsdom cannot measure real layout,
 * so this test locks the STRUCTURE that guarantees stability instead:
 *
 * - the chip strip (.chips) is a fixed-height single row that scrolls
 *   sideways on overflow — its height never depends on chip count;
 * - the readouts (.stats, .filters, .chart-side, .chart-range, .chart-hover)
 *   never wrap taller;
 * - there is no per-chart footer readout band — the consolidated caption
 *   (.chart-side) is the only dynamic text row.
 *
 * If any of these rules is dropped, selections can change panel heights
 * again — this test fails first.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "..", "src", "style.css"), "utf8");

/** Extract one rule block ".sel { … }" (first match) from the CSS text. */
function rule(selector) {
  const re = new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`);
  const m = css.match(re);
  assert.ok(m, `selector ${selector} missing from style.css`);
  return m[2];
}

test("chip strip is a fixed-height single row (never grows with filter count)", () => {
  const chips = rule(".chips");
  assert.match(chips, /flex-wrap:\s*nowrap/, "chips must not wrap to new lines");
  assert.match(chips, /height:\s*22px/, "chips strip keeps one fixed row height");
  assert.match(chips, /overflow-x:\s*auto/, "overflowing chips scroll sideways");
  const chip = rule(".chip");
  assert.match(chip, /flex:\s*0 0 auto/, "a chip never stretches the strip");
  assert.match(chip, /white-space:\s*nowrap/, "chip text stays on one line");
});

test("topbar readout groups never wrap taller", () => {
  assert.match(rule(".stats"), /flex-wrap:\s*nowrap/);
  assert.match(rule(".filters"), /flex-wrap:\s*nowrap/);
  assert.match(rule(".filters-label"), /white-space:\s*nowrap/);
});

test("chart captions and hover readouts are single fixed-height lines", () => {
  assert.match(rule(".chart-side"), /flex-wrap:\s*nowrap/);
  const range = rule(".chart-range");
  assert.match(range, /white-space:\s*nowrap/);
  assert.match(range, /text-overflow:\s*ellipsis/, "a long range label truncates, never wraps");
  const hover = rule(".chart-hover");
  assert.match(hover, /white-space:\s*nowrap/);
  assert.match(hover, /text-overflow:\s*ellipsis/, "a long hover label truncates, never wraps");
  // there is no per-chart footer readout band anymore — the caption is it.
  assert.ok(!css.includes(".chart-readout"), "no .chart-readout footer band");
});

test("the committed base layer is real, in-budget geometry", async () => {
  const { BOROUGH_SHAPES, BASE_LAYER_POINTS, BASE_LAYER_SOURCE } = await import(
    "../data/base-layer.js"
  );
  // provenance: fetched from the census service, simplified at build time
  assert.match(BASE_LAYER_SOURCE, /^https:\/\//, "committed geometry records its source URL");
  assert.ok(BASE_LAYER_POINTS.raw > BASE_LAYER_POINTS.committed, "simplification reduced points");
  assert.ok(
    BASE_LAYER_POINTS.committed >= 1500 && BASE_LAYER_POINTS.committed <= 3000,
    `committed points ${BASE_LAYER_POINTS.committed} within the 1500–3000 budget`,
  );
  // the four filterable boroughs + the decorative Staten Island sliver
  const ids = BOROUGH_SHAPES.map((s) => s.id).sort((a, b) => a - b);
  assert.deepEqual(ids, [-1, 0, 1, 2, 3]);
  for (const s of BOROUGH_SHAPES) {
    assert.ok(s.rings.length >= 1, `${s.name} has rings`);
    for (const ring of s.rings) {
      assert.ok(ring.length >= 3, `${s.name}: ring has ≥3 vertices`);
      for (const [lon, lat] of ring) {
        assert.ok(lon > -74.5 && lon < -73.5, `longitude ${lon} in range`);
        assert.ok(lat > 40.3 && lat < 41.1, `latitude ${lat} in range`);
      }
    }
  }
});