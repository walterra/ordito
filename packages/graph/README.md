# @orditojs/graph

Renderer-neutral reactive graph foundations for [ordito](https://github.com/walterra/ordito). The package retains nodes and edges by stable id, reconciles snapshots, tracks selection and hover, hit-tests node rectangles, and exposes a viewport signal. It also provides an opt-in, accessible SVG view with pointer/keyboard viewport interaction and visible-node windowing; layout remains application-owned.

`@orditojs/core` is a peer dependency (`^0.11.0`), so the package shares one kernel instance. There are no third-party runtime dependencies.

## Quick start

```ts
import { signal } from "@orditojs/core";
import { createGraph } from "@orditojs/graph";

const nodes = signal([
  { id: "a", x: 0, y: 0, width: 100, height: 40, label: "A", status: "ready" },
  { id: "b", x: 180, y: 0, width: 100, height: 40, label: "B", status: "pending" },
]);
const edges = signal([{ from: "a", to: "b" }]); // id is inferred as "a->b"

const graph = createGraph({ nodes, edges });

console.log(graph.nodes().map((node) => node.id)); // ["a", "b"]
graph.select("a");
graph.hover("b");
graph.setPosition("a", { x: 20, y: 30 });
graph.pan(10, -5);
graph.zoom(2, { x: 100, y: 50 }); // keep this screen anchor fixed
graph.resetViewport();

// A complete snapshot can also be supplied, or replaced later.
graph.setSnapshot({
  nodes: [
    { id: "a", x: 20, y: 30, width: 100, height: 40, label: "A2" },
    { id: "b", x: 180, y: 0, width: 100, height: 40, label: "B" },
  ],
  edges: [{ id: "dependency", from: "a", to: "b", status: "active" }],
});

graph.dispose(); // idempotent; also runs with the current core effect scope
```

## Inputs and snapshots

`createGraph` accepts any of these forms:

- `createGraph({ nodes, edges })`, where each collection is a plain array, `Signal`, or `Computed`.
- `createGraph(snapshot)` or `createGraph({ snapshot })`, where the snapshot is a plain object, `Signal`, or `Computed`.
- `createGraph()` for an empty graph.

A snapshot has `nodes` and optional `edges`. Node `x`/`y` are application-supplied world/layout coordinates. `width` and `height` default to 142 and 76. Nodes and edges may carry `label`, `status`, and generic `metadata` values. Edge `from`/`to` references are required; an omitted edge `id` is inferred deterministically as `from->to`. Assign explicit ids when parallel edges need distinct identities.

Edges support three routing forms. A non-empty `path` string is an explicit SVG path and is preserved verbatim. Otherwise, optional `waypoints` are application-supplied intermediate world points; the SVG view connects the source boundary, those points, and the target boundary. With neither, the view infers a boundary-to-boundary route and deterministically separates parallel, opposite-direction, and self-loop edges into lanes. If both `path` and `waypoints` are supplied, the explicit path takes precedence and is not lane-adjusted; use waypoints when deterministic separation is desired. `labelPosition` is an exact world-space center override for the edge label/status group, `labelOffset` is a world-space offset from the automatic path anchor, and `labelVisible: false` hides both edge text elements while retaining them in the accessible text equivalent.

`graph.snapshot()`, `graph.nodes()`, and `graph.edges()` are computed reactive collections. `setSnapshot`, `setPosition`, and reactive source updates reconcile by id. Unchanged records retain their identity; changed records are replaced immutably. Selection and hover survive updates while their node remains present and are cleared when that node is removed. Duplicate node/edge ids and unknown edge endpoints throw before the current snapshot is committed. A reactive source remains authoritative: a later source write replaces imperative snapshot/position updates.

## Selection, hover, and hit-testing

`graph.selected` and `graph.hovered` are signals containing a node id or `null`; `selectedId` and `hoveredId` are aliases. Use `select(id)` and `hover(id)` for validated writes. Unknown ids clear the corresponding state.

`hitTest` accepts a point and an explicit coordinate space:

```ts
graph.hitTest({ x: 120, y: 40 }, "screen"); // default
graph.hitTest({ x: 20, y: 30 }, "world");
graph.hitTest({ x: 120, y: 40 }, { space: "screen" });
graph.hitTest(120, 40, "world");
```

The viewport transform is `screen = world * scale + { x, y }`. Screen hit-testing converts the point back to world coordinates before testing the node's world-space rectangle. If rectangles overlap, the later node in snapshot order wins. Numeric point arguments are supported as well.

For a windowed view, the options-object form can restrict candidates without scanning the rest of a large snapshot:

```ts
graph.hitTest(point, {
  space: "screen",
  nodes: visibleNodes,       // optional candidate array, in priority order
  visibleIds: visibleIdSet, // optional stable-id filter
});
```

Both filters are optional and compose with the normal screen/world conversion. The SVG view uses its current rendered candidate array for pointer and programmatic hit-testing.

## Viewport

`graph.viewport` is a `Signal<{ x: number; y: number; scale: number }>`.

- `pan(dx, dy)` adds a screen-space translation.
- `zoom(factor, anchor?)` multiplies scale. With an anchor, the world point under that screen point remains fixed; without one, the origin is the anchor. `zoom(factor, x, y)` is also accepted.
- `resetViewport()` restores `{ x: 0, y: 0, scale: 1 }`.

The methods validate finite values and positive scale/factor values. Applications can also write the viewport signal directly when integrating a pointer or keyboard layer. In the SVG view, screen coordinates are root `viewBox` coordinates; client pointer coordinates are mapped through the root's CSS rectangle when layout is available.

## SVG view

`graphSvg(source, options)` creates a reactive SVG `TemplateResult` with model/accessibility handles and core `mount` semantics. `createGraphSvg(source, options)` adds an idempotent `mount(parent)` lifecycle handle, and `mountGraphSvg(source, parent, options)` is a convenience that mounts immediately. `source` can be a WP1 `Graph`, a reactive snapshot, or reactive node/edge collections accepted by `createGraph`.

```ts
import { mountGraphSvg } from "@orditojs/graph";

const view = mountGraphSvg(graph, document.querySelector("#graph")!, {
  mode: "interactive",
  title: "Run graph",
  description: "Dependencies and current node status",
  instructions: "Arrow keys move; Shift+arrows pan; +/- zoom; 0 resets.",
  windowing: { overscan: 100 }, // screen pixels on every side
});

view.focusNode("node-id"); // optional programmatic focus for a rendered node
view.hitTest({ x: 120, y: 40 }, "screen"); // current-window hit-test
view.visibleNodes(); // computed rendered nodes, including overscan
view.visibleEdges(); // computed rendered edges, including crossing edges
view.dispose(); // idempotent; removes the SVG and stops view work
```

The view retains one root SVG and reconciles node/edge parts by stable id, so snapshot version changes and window shifts update attributes and text without remounting the whole view. Surviving nodes and edges keep their exact DOM identity; a node that leaves and later re-enters the window gets a new keyed appearance. Nodes use manual `x`/`y`/`width`/`height`; edges use an explicit `path`, application waypoints, or inferred routed geometry. Every edge path has a unique-per-view directed SVG marker arrowhead.

Edge labels and statuses are text bindings, not parsed HTML, and statuses include a visible glyph as well as text. They use a 12px SVG font with a white stroke halo (`paint-order: stroke`). A deterministic spatial-hash collision pass places each label/status group near its route while avoiding earlier labels and node rectangles; exact `labelPosition` overrides are reserved before automatic placement and respected. `edgeSeparation` (default `18` world units) configures pairwise lane spacing and `edgeLabelOffset` (default `10`) configures the automatic route-to-label distance. The geometry and label placement helpers are also exported for custom renderers: `graphEdgeGeometries`, `edgeGeometry`, `graphEdgeGeometryIntersectsRect`, `svgPathMidpoint`, and `placeGraphEdgeLabels`.

### Interaction and keyboard model

Interactive mode provides an SVG title/description/instructions, named node buttons, roving `tabindex`, arrow/Home/End focus movement within the current rendered window, Enter/Space selection, Escape clearing, and string-valued ARIA/tabindex attributes.

- Background pointer drag pans through `graph.pan`; node pointer activation remains node selection/focus rather than starting a pan.
- Wheel zoom uses the pointer's viewBox anchor and `graph.zoom`, preserving the world point under that anchor.
- With keyboard interaction enabled, Shift+arrows pan, `+`/`-` zoom around the viewBox center, and `0` resets the viewport. Unshifted arrows retain WP2 node navigation. The root is a tab stop only for an empty rendered window; otherwise WP2's single roving node tab stop is preserved.
- `panZoom: false` disables pointer/wheel viewport interaction. `keyboard: false` disables viewport shortcuts without disabling node keyboard selection. `panStep` (default `40` screen units) and `zoomStep` (default `1.2`) configure the shortcuts and wheel step.

### Visible-node windowing and crossing edges

Interactive views window by default. Set `windowing: false` to render the complete snapshot, or use `windowing: { enabled, overscan }`; the top-level `overscan` option is a shorthand. Overscan is a non-negative **screen-pixel** band around every side of the viewport and is converted to world units using the current scale.

A node is rendered when its rectangle intersects the visible world rectangle plus overscan. View-local hit-testing uses only that rendered candidate array. All edges are routed together before windowing, so inferred curves, parallel lanes, and waypoint polylines are retained when their conservative path bounds cross the window, even when both endpoint nodes are culled. Explicit SVG paths use conservative path bounds; malformed or unsupported paths are retained conservatively rather than disappearing incorrectly.

When the focused node is culled, focus moves to the first rendered node in snapshot order. If no nodes are rendered, focus moves to the root and the root becomes the empty-window tab stop. Selection remains in the graph model while its node exists, even if that node is outside the window; hover is cleared when its node is culled. `focusNode(id)` returns `false` for a culled node. Arrow/Home/End navigation operates on the current rendered window, so Shift+arrows can be used to pan to other nodes.

`mode: "static"` (or `"read-only"`) always renders the complete snapshot, has no tab stops or interaction listeners, and includes a textual node/edge equivalent in an SVG `desc` element. The root is responsive by default (`responsive: true`, legacy `width:100%;height:auto`). Set `responsive: false` for a fixed `width`x`height` SVG; this prevents a narrow host from shrinking labels. The host must provide scrolling (for example `overflow: auto`) when the fixed SVG is wider or taller than the host—content is not silently clipped or scaled.

A view disposes a graph it created from snapshot/collection input. A caller-supplied `Graph` remains caller-owned and is not disposed by the view. The template/view exposes `element`/`svg`, `graph`, `mode`, `windowing`, `visibleNodes`, `visibleEdges`, `focusNode(id)`, and `hitTest(...)`; the mountable view also exposes `mount(parent)`. Raw `graphSvg` results follow core `mount` disposal semantics (DOM stays mounted), while `GraphSvgView.dispose()` removes the mounted SVG. Pointer capture and every native listener are cleaned up idempotently. During a drag, owner-document listeners provide a fallback when pointer capture is unavailable and are removed on release or disposal.

## Deterministic SDLC-shaped fixture (WP4)

`examples/sdlc.ts` is a repository-only, deterministic example of the generic
model and SVG APIs. It contains fixed, workflow-like nodes and edges with
stable ids, labels, statuses, wider spacing, explicit SVG paths, inferred
boundary-to-boundary edges, application waypoint routes, a dead-letter/retry
path, and a rollback path. Both example hosts are scroll containers. The
interactive SVG is responsive and fills its host; the static view uses
`responsive: false` and is 1580×450 rather than being scaled down to a narrow
host. The two views use separate graph instances subscribed to the same
fixture source, so interactive pan/zoom does not move the static view while
status edits remain synchronized. It is fixture data, not a Pi Roam adapter or
a public package export; the example is intentionally kept outside the published
`dist`/`src` package entry points.

From `packages/graph`, the example can mount both representations:

```ts
import { mountSdlcFixture } from "./examples/sdlc.ts";

const fixture = mountSdlcFixture(interactiveParent, readOnlyParent);

fixture.interactive.graph.select("build");
fixture.interactive.graph.hover("test-unit");
fixture.interactive.graph.pan(-600, 0); // move the window to later nodes
fixture.interactive.graph.zoom(1.2, { x: 300, y: 150 });
fixture.setStatus("test-integration", "succeeded"); // fixture-only edit

fixture.readOnly.mode; // "static": complete snapshot, no interaction listeners
fixture.dispose();     // disposes both views and both fixture-owned graphs
```

Use `createSdlcFixture()` when only the reactive model is needed. The example's
`setStatus` method is deliberately only a deterministic fixture edit. Workflow
versions, approvals, authorization, credentials, persistence, action handling,
and layout adaptation remain application concerns. The static representation
is a generic read-only SVG fallback, not SSR or a workflow authorization
boundary.

## Scope and disposal

Reactive source subscriptions are owned by an internal `effectScope` and removed by `dispose()`. If the graph is created inside a core `effectScope`, disposing that scope disposes the graph too. Disposal is idempotent. Reads remain available after disposal; model methods and source updates are ignored. The exposed selection, hover, and viewport values remain ordinary core signals and can be written directly by their owners.

## Scale and remaining boundaries

The deterministic jsdom suite includes a 1,000-node/999-edge graph and verifies bounded rendered DOM and view-local hit-testing at both ends of the graph, plus routed crossing-edge retention and deterministic label collision placement. Label collision lookup uses a spatial hash rather than scanning every prior label for every candidate. The SOTA increment adds the deterministic SDLC-shaped fixture/example, fixed-size static rendering, directed arrowheads, waypoint/lane routing, haloed labels, and the initial minor changeset for `@orditojs/graph` (`0.0.0` → `0.1.0`); the package version itself is changed only by the release process.

The foundation remains layout-agnostic and has no third-party runtime dependencies; jsdom and TypeScript are dev-only test/tooling dependencies. It does not add automatic layout, clustering, workflow versions or semantics, approvals, authorization, credentials, persistence, Pi Roam integration, SSR, or application layout adaptation. Those remain application or follow-up concerns. Explicit arc paths are retained conservatively during windowing but use a fallback label anchor because deterministic arc sampling is not implemented. Label collision boxes use deterministic approximate SVG text metrics, so hosts with unusual fonts should use `labelPosition`/`labelOffset` overrides when exact typography matters. In particular, the Pi Roam adapter/host integration is intentionally not part of this package increment.
