/**
 * Deterministic, workflow-shaped data for exercising @orditojs/graph.
 *
 * This is a repository example, not a Pi Roam adapter. The fixed positions are
 * fixture data only: layout adaptation, workflow versions, approvals,
 * authorization, credentials, persistence, and action handling belong to an
 * application. In particular, the release-approval node is only a labelled
 * graph node; it does not implement an approval or authorization rule.
 */
import { signal, type Signal } from "@orditojs/core";
import {
  createGraph,
  mountGraphSvg,
  type Graph,
  type GraphSnapshotInput,
  type GraphSvgView,
} from "../src/index.ts";

export type SdlcFixtureStatus =
  | "pending"
  | "ready"
  | "running"
  | "succeeded"
  | "failed"
  | "blocked"
  | "cancelled";

export interface SdlcFixtureNodeMetadata {
  readonly kind: "step" | "gate" | "artifact";
  readonly attempt: number;
}

export interface SdlcFixtureEdgeMetadata {
  readonly kind: "dependency" | "retry" | "rollback";
}

export type SdlcFixtureSnapshot = GraphSnapshotInput<
  SdlcFixtureNodeMetadata,
  SdlcFixtureEdgeMetadata
>;

/**
 * A small, fixed SDLC-shaped snapshot with parallel branches, a human-gate
 * label, a dead-letter/retry path, and a rollback path. Edge ids are stable;
 * `plan->build` deliberately omits its id to exercise deterministic inference.
 * The wider fixed layout and waypoint routes keep labels legible without
 * asking the renderer to invent application layout.
 */
export const sdlcFixtureSnapshot: SdlcFixtureSnapshot = {
  nodes: [
    {
      id: "plan",
      x: 20,
      y: 70,
      width: 150,
      height: 64,
      label: "Plan",
      status: "succeeded",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "build",
      x: 250,
      y: 70,
      width: 150,
      height: 64,
      label: "Build",
      status: "succeeded",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "test-unit",
      x: 500,
      y: 30,
      width: 160,
      height: 64,
      label: "Unit tests",
      status: "succeeded",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "test-integration",
      x: 500,
      y: 170,
      width: 160,
      height: 64,
      label: "Integration tests",
      status: "running",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "security-scan",
      x: 500,
      y: 310,
      width: 160,
      height: 64,
      label: "Security scan",
      status: "blocked",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "approve-release",
      x: 790,
      y: 170,
      width: 170,
      height: 64,
      label: "Release approval",
      status: "pending",
      metadata: { kind: "gate", attempt: 1 },
    },
    {
      id: "dead-letter",
      x: 790,
      y: 350,
      width: 160,
      height: 64,
      label: "Dead letter",
      status: "failed",
      metadata: { kind: "artifact", attempt: 2 },
    },
    {
      id: "deploy-staging",
      x: 1080,
      y: 50,
      width: 170,
      height: 64,
      label: "Deploy staging",
      status: "ready",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "deploy-production",
      x: 1080,
      y: 210,
      width: 170,
      height: 64,
      label: "Deploy production",
      status: "pending",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "verify-release",
      x: 1370,
      y: 120,
      width: 170,
      height: 64,
      label: "Verify release",
      status: "pending",
      metadata: { kind: "step", attempt: 1 },
    },
    {
      id: "rollback",
      x: 1370,
      y: 300,
      width: 160,
      height: 64,
      label: "Rollback",
      status: "cancelled",
      metadata: { kind: "step", attempt: 1 },
    },
  ],
  edges: [
    {
      from: "plan",
      to: "build",
      label: "depends on",
      status: "succeeded",
      metadata: { kind: "dependency" },
    },
    {
      id: "build-to-unit",
      from: "build",
      to: "test-unit",
      // Explicit SVG paths remain verbatim; this one exercises that API.
      path: "M 400 102 C 440 102 460 62 500 62",
      label: "compile",
      status: "succeeded",
      metadata: { kind: "dependency" },
    },
    {
      id: "build-to-integration",
      from: "build",
      to: "test-integration",
      label: "compile",
      status: "succeeded",
      metadata: { kind: "dependency" },
    },
    {
      id: "unit-to-approval",
      from: "test-unit",
      to: "approve-release",
      waypoints: [{ x: 700, y: 62 }, { x: 700, y: 170 }],
      label: "pass",
      status: "succeeded",
      metadata: { kind: "dependency" },
    },
    {
      id: "integration-to-approval",
      from: "test-integration",
      to: "approve-release",
      label: "pass",
      status: "running",
      metadata: { kind: "dependency" },
    },
    {
      id: "integration-to-dead-letter",
      from: "test-integration",
      to: "dead-letter",
      waypoints: [{ x: 700, y: 260 }, { x: 700, y: 350 }],
      label: "dead letter",
      status: "failed",
      metadata: { kind: "retry" },
    },
    {
      id: "retry-after-dead-letter",
      from: "dead-letter",
      to: "test-integration",
      // The reverse route has its own waypoints as well as pairwise lane
      // separation, so its label does not share the outbound midpoint.
      waypoints: [{ x: 740, y: 330 }, { x: 740, y: 250 }],
      label: "retry",
      status: "failed",
      metadata: { kind: "retry" },
    },
    {
      id: "security-to-approval",
      from: "security-scan",
      to: "approve-release",
      waypoints: [{ x: 700, y: 342 }, { x: 700, y: 234 }],
      label: "clear",
      status: "blocked",
      metadata: { kind: "dependency" },
    },
    {
      id: "approval-to-staging",
      from: "approve-release",
      to: "deploy-staging",
      waypoints: [{ x: 960, y: 170 }, { x: 960, y: 50 }],
      label: "release gate",
      status: "pending",
      metadata: { kind: "dependency" },
    },
    {
      id: "staging-to-production",
      from: "deploy-staging",
      to: "deploy-production",
      label: "promote",
      status: "ready",
      metadata: { kind: "dependency" },
    },
    {
      id: "production-to-verify",
      from: "deploy-production",
      to: "verify-release",
      waypoints: [{ x: 1280, y: 242 }, { x: 1280, y: 152 }],
      label: "verify",
      status: "pending",
      metadata: { kind: "dependency" },
    },
    {
      id: "verify-to-rollback",
      from: "verify-release",
      to: "rollback",
      waypoints: [{ x: 1455, y: 242 }],
      label: "rollback",
      status: "cancelled",
      metadata: { kind: "rollback" },
    },
  ],
};

export interface SdlcFixture {
  /** Reactive fixture input; applications may replace it with their own data. */
  readonly source: Signal<SdlcFixtureSnapshot>;
  /** The generic graph model rendered by both example views. */
  readonly graph: Graph<SdlcFixtureNodeMetadata, SdlcFixtureEdgeMetadata>;
  /** Fixture-only status edit; this is not a workflow transition or mutation API. */
  setStatus(id: string, status: SdlcFixtureStatus): void;
  /** Restore the deterministic data and view-local interaction state. */
  reset(): void;
}

/** Create an isolated graph and reactive source from the fixture data. */
export function createSdlcFixture(): SdlcFixture {
  const source = signal<SdlcFixtureSnapshot>(sdlcFixtureSnapshot);
  const graph = createGraph(source);
  return {
    source,
    graph,
    setStatus(id, status) {
      const current = source.peek();
      if (!current.nodes.some((node) => node.id === id)) {
        throw new Error(`SDLC fixture: unknown node id: ${id}`);
      }
      source.set({
        ...current,
        nodes: current.nodes.map((node) => node.id === id ? { ...node, status } : node),
      });
    },
    reset() {
      source.set({
        ...sdlcFixtureSnapshot,
        nodes: [...sdlcFixtureSnapshot.nodes],
        edges: [...(sdlcFixtureSnapshot.edges ?? [])],
      });
      graph.resetViewport();
      graph.select(null);
      graph.hover(null);
    },
  };
}

export interface MountedSdlcFixture extends SdlcFixture {
  /** Windowed interactive SVG with selection, hover, pan, and zoom. */
  readonly interactive: GraphSvgView<
    SdlcFixtureNodeMetadata,
    SdlcFixtureEdgeMetadata
  >;
  /** Complete static/read-only SVG representation of the same snapshot. */
  readonly readOnly: GraphSvgView<
    SdlcFixtureNodeMetadata,
    SdlcFixtureEdgeMetadata
  >;
  /** Dispose both views and both fixture-owned graphs. Idempotent. */
  dispose(): void;
}

/**
 * Mount the two representations used by the example and its browser check.
 * The interactive SVG fills its host; the static SVG stays fixed-size so a
 * narrow host can scroll without shrinking its labels. Each view has its own
 * graph/viewport, while both subscribe to the same reactive fixture source.
 */
export function mountSdlcFixture(
  interactiveParent: Element,
  readOnlyParent: Element,
): MountedSdlcFixture {
  const fixture = createSdlcFixture();
  const readOnlyGraph = createGraph(fixture.source);
  let interactive: GraphSvgView<
    SdlcFixtureNodeMetadata,
    SdlcFixtureEdgeMetadata
  > | undefined;
  let readOnly: GraphSvgView<
    SdlcFixtureNodeMetadata,
    SdlcFixtureEdgeMetadata
  > | undefined;
  for (const parent of [interactiveParent, readOnlyParent]) {
    const style = (parent as Element & { style?: { overflow: string } }).style;
    if (style !== undefined) style.overflow = "auto";
  }
  try {
    interactive = mountGraphSvg(fixture.graph, interactiveParent, {
      title: "SDLC-shaped graph fixture",
      description: "Deterministic fixture data with parallel branches and a retry path.",
      instructions: "Arrow keys move between nodes; Shift+arrows pan; +/- zoom; 0 resets.",
      width: 640,
      height: 340,
      responsive: true,
      windowing: { overscan: 80 },
    });
    readOnly = mountGraphSvg(readOnlyGraph, readOnlyParent, {
      mode: "static",
      title: "SDLC-shaped graph fixture (read-only)",
      description: "Complete static representation of the deterministic fixture snapshot.",
      width: 1580,
      height: 450,
      responsive: false,
    });
  } catch (error) {
    interactive?.dispose();
    readOnly?.dispose();
    readOnlyGraph.dispose();
    fixture.graph.dispose();
    throw error;
  }

  const interactiveView = interactive!;
  const readOnlyView = readOnly!;
  const reset = fixture.reset;
  return {
    ...fixture,
    interactive: interactiveView,
    readOnly: readOnlyView,
    reset() {
      reset();
      readOnlyGraph.resetViewport();
      readOnlyGraph.select(null);
      readOnlyGraph.hover(null);
    },
    dispose() {
      interactiveView.dispose();
      readOnlyView.dispose();
      readOnlyGraph.dispose();
      fixture.graph.dispose();
    },
  };
}
