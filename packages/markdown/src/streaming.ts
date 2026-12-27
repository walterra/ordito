/**
 * Streaming-safe markdown rendering (issue #56 §3): rendering a source that
 * grows token by token WITHOUT re-parsing and re-creating the whole document
 * on every chunk — the classic streaming-markdown performance trap.
 *
 * ## Strategy
 *
 * The source is split at the LAST STABLE BLOCK BOUNDARY: a block the parser
 * will not re-parse differently when more text arrives. Block closure is
 * decided conservatively from the mdast of the region after the boundary:
 *
 * - a fenced code block is closed once its closing fence has arrived
 *   (an unclosed fence stays a tail — appending lines would change it);
 * - a heading / thematic break is closed once a newline followed the line
 *   (a heading may still be completed mid-line: `# Ti` -> `# Title`);
 * - paragraphs, blockquotes, lists, tables and raw HTML blocks are always
 *   open until the source moves past them (appending a line, or even a
 *   lazy-continuation word, would extend them) — with one refinement: a
 *   trailing BLANK line closes the last block, since appended text then
 *   starts a new block (conservative exceptions: code — a closing fence can
 *   still arrive, or an indented line can extend an indented block — and
 *   lists, which a blank line does not close in GFM);
 *
 * The stable prefix renders through the normal cached `markdown()` path
 * (per-source LRU compile cache): each stable block is handed to `markdown()`
 * exactly once and its DOM nodes are then REUSED in place — already-stable
 * prefix nodes keep `===` identity as the tail grows. Newly stabilized blocks
 * go through `markdown()` once (LRU miss the first time); a source edit that
 * changes a stable block's text re-renders only that block.
 *
 * The unstable tail renders through a cheap path. Chosen strategy: parse the
 * tail STANDALONE (small string) through the same pipeline (`runPipeline` +
 * `compile`) and swap it into a dedicated tail container, with tail results
 * cached in a small bounded LRU (default 32 entries). This beats the
 * plain-text alternative in fidelity — a mid-construct tail (unclosed fence,
 * half-written table, partial emphasis) renders as markdown for as far as it
 * parses — at the cost of one pipeline run per changed tail.
 *
 * ## Per-token cost (measured, see the package README)
 *
 * Per `update()`: one boundary parse over the region after the last stable
 * block (remark-parse only — pure string work, no HTML/sanitize/compile),
 * plus one tail pipeline run when the tail changed (tail LRU hit otherwise),
 * plus DOM insertion of at most the tail nodes and any newly stabilized
 * blocks. Nothing before the stable boundary is re-parsed or re-created: the
 * repeated work scales with the CURRENT BLOCK (the region after the last
 * closed block), not with the document. Measured in jsdom on a ~2.9KB
 * chat-style document streamed in ~10-char chunks: ~2ms per update while the
 * current paragraph grows toward ~1KB (~0.5ms boundary parse + ~1.2ms tail
 * pipeline at that size, roughly linear in the tail), and proportionally
 * less for smaller tails. The naive alternative — re-running `markdown()`
 * over the whole document per chunk — measured ~3.1ms per chunk on the same
 * document and scales with the FULL document instead of the current block.
 *
 * ## What stays stable vs. what re-renders per token
 *
 * - STAYS STABLE: every DOM node of every closed block before the boundary
 *   (never touched, never re-created — node identity is preserved across
 *   updates), and the tail container element itself.
 * - RE-RENDERS PER TOKEN: only the tail container's CHILDREN (standalone
 *   parse of the tail string), plus, once per block, the block's nodes when
 *   it first stabilizes (or when its text changed).
 *
 * If the source is edited in a way that diverges BEFORE the stable boundary
 * (not append-only), the renderer rebuilds from scratch — documented, rare
 * in chat streams.
 *
 * Sanitization and the GFM subset apply to both paths exactly as in
 * `markdown()` (the tail goes through `runPipeline`, the blocks through
 * `markdown()`). `document` is expected from the environment (browser, or
 * jsdom in tests) at renderer creation — the same assumption core's compiler
 * makes.
 */
import { compile, type TemplateResult } from "@orditojs/core";
import { unified } from "unified";
import remarkParse from "remark-parse";
import type { CompiledFactory } from "./cache.ts";
import { decodeFragment } from "./entities.ts";
import { markdown, type MarkdownOptions } from "./index.ts";
import { runPipeline, type GfmExtension } from "./pipeline.ts";

export type { GfmExtension } from "./pipeline.ts";

/** Options for {@link streamingMarkdown} and {@link createStreamRenderer}. */
export interface StreamingMarkdownOptions {
  /**
   * Run rehype-sanitize (default schema) on the HTML before compiling.
   * Default: true. Same semantics as `markdown()`.
   */
  readonly sanitize?: boolean;
  /** Restrict to a subset of GFM (e.g. `["table", "tasklist"]`). Default: all. */
  readonly gfm?: readonly GfmExtension[];
}

/** A live streaming renderer whose fragment mutates in place. */
export interface StreamRenderer {
  /**
   * Update with the latest FULL source. Mutates the renderer's fragment in
   * place: stable prefix nodes keep their identity; only the tail (and newly
   * stabilized blocks) re-render.
   */
  update(source: string): void;
  /** The TemplateResult to insert once; its content updates with `update()`. */
  readonly result: TemplateResult;
  /** Tear down every effect/listener created; idempotent. */
  dispose(): void;
}

// --- tail factory cache (bounded LRU, default 32) ---

/** Maximum number of cached tail factories (least recently used evicted). */
export const DEFAULT_STREAM_CACHE_LIMIT = 32;

let streamLimit = DEFAULT_STREAM_CACHE_LIMIT;

/** Insertion-ordered map doubles as the LRU (same pattern as cache.ts). */
const tailFactories = new Map<string, CompiledFactory>();

function evictTails(): void {
  while (tailFactories.size > streamLimit) {
    const oldest = tailFactories.keys().next();
    if (oldest.done === true) break;
    tailFactories.delete(oldest.value);
  }
}

/** Override the streaming cache bound (tests). Pass undefined to restore. */
export function setStreamingCacheLimit(next: number | undefined): void {
  streamLimit = next ?? DEFAULT_STREAM_CACHE_LIMIT;
  evictTails();
}

/** Number of cached tail factories (tests and observability). */
export function streamingCacheSize(): number {
  return tailFactories.size;
}

/** Drop every cached tail factory. Does not touch any live renderer. */
export function clearStreamingCache(): void {
  tailFactories.clear();
}

function cachedTailFactory(key: string, create: () => CompiledFactory): CompiledFactory {
  const hit = tailFactories.get(key);
  if (hit !== undefined) {
    tailFactories.delete(key);
    tailFactories.set(key, hit);
    return hit;
  }
  const factory = create();
  tailFactories.set(key, factory);
  evictTails();
  return factory;
}

// --- boundary detection ---

/** The slice of the mdast shape boundary detection touches. */
interface BlockNode {
  readonly type: string;
  readonly position?: { readonly start: { readonly offset: number }; readonly end: { readonly offset: number } };
}

/** Boundary-only parser: remark-parse, no GFM (node types are a superset). */
const boundaryParser = unified().use(remarkParse);

/**
 * A fenced code block is closed once a matching closing fence line has
 * arrived. Indented code and unclosed fences are conservatively open: a
 * closing fence may still complete the block (or more lines still extend it).
 */
function fenceClosed(region: string, node: BlockNode): boolean {
  const start = node.position?.start.offset ?? 0;
  const end = node.position?.end.offset ?? 0;
  const lines = region.slice(start, end).split("\n");
  const opener = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? "");
  if (opener === null) return false; // indented code: conservatively open
  const marker = opener[1] ?? "";
  for (let i = 1; i < lines.length; i += 1) {
    const closer = /^ {0,3}(`+|~+)[ \t]*$/.exec(lines[i] ?? "");
    const found = closer?.[1];
    if (found !== undefined && found[0] === marker[0] && found.length >= marker.length) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a block will parse identically no matter what text arrives next.
 * Only the LAST block of a region can be open (anything followed by more
 * blocks is delimited), so this is checked for the last block alone.
 */
function isBlockClosed(region: string, node: BlockNode): boolean {
  const end = node.position?.end.offset;
  switch (node.type) {
    case "code":
      return fenceClosed(region, node);
    case "heading":
    case "thematicBreak":
      // Closed once a newline (or anything) followed: the line is complete.
      // At EOF the line itself may still grow ("# Ti" -> "# Title").
      return end !== undefined && end < region.length;
    default:
      // paragraph, blockquote, list, table, html, ...: appending a line —
      // or even a lazy-continuation word — would extend them.
      return false;
  }
}

// --- renderer ---

/** One stable block: raw text, its live DOM nodes, and its template result. */
interface StableBlock {
  readonly text: string;
  readonly nodes: Node[];
  readonly result: TemplateResult;
}

function removeNodes(nodes: readonly Node[]): void {
  for (const node of nodes) node.parentNode?.removeChild(node);
}

/**
 * One-shot streaming-safe render: the whole source through the cached
 * `markdown()` path. The unified stack already renders mid-construct sources
 * sanely (an unclosed fence becomes a code block, a half-written table stays
 * text), so a single snapshot needs no special handling — this is the entry
 * point for rendering a COMPLETED streamed message once, or any source that
 * is not being appended to. For live streaming use
 * {@link createStreamRenderer}, which keeps prefix DOM stable across updates.
 */
export function streamingMarkdown(source: string, options?: StreamingMarkdownOptions): TemplateResult {
  return markdown(source, options satisfies MarkdownOptions | undefined);
}

/**
 * Create a renderer whose fragment mutates in place: call `update()` with the
 * latest FULL source on every token/chunk. Stable prefix DOM is never
 * re-created (node identity preserved — see the module docs); only the tail
 * re-renders, plus one `markdown()` call per newly stabilized block.
 */
export function createStreamRenderer(options?: StreamingMarkdownOptions): StreamRenderer {
  // The tail path runs the pipeline directly; resolved once, like index.ts.
  const resolved = {
    sanitize: options?.sanitize !== false,
    gfm: options?.gfm,
  };
  // Stable options key for the tail LRU (order-insensitive GFM list).
  const optionsKey = JSON.stringify([resolved.sanitize, resolved.gfm === undefined ? undefined : [...resolved.gfm].sort()]);

  const root = document.createElement("div");
  root.className = "ordito-stream";
  const tailSlot = document.createElement("div");
  tailSlot.className = "ordito-stream__tail";
  tailSlot.setAttribute("data-stream-tail", "");
  root.appendChild(tailSlot);
  const fragment = document.createDocumentFragment();
  fragment.appendChild(root);

  let blocks: StableBlock[] = [];
  let boundary = 0; // offset into the source of the stable prefix
  let stableText = ""; // source.slice(0, boundary) at the last update
  let tailResult: TemplateResult | null = null;
  let disposed = false;

  function discardTail(): void {
    if (tailResult !== null) {
      tailResult.dispose();
      tailResult = null;
    }
    for (const child of Array.from(tailSlot.childNodes)) tailSlot.removeChild(child);
  }

  function renderTail(tailText: string): void {
    if (tailText.trim() === "") {
      discardTail();
      return;
    }
    const key = `${optionsKey}\u0000${tailText}`;
    // Cheap path: the tail is small — parse it standalone, cache the
    // compiled factory so repeated identical tails skip the pipeline.
    const factory = cachedTailFactory(key, () => {
      const html = runPipeline(tailText, resolved);
      return compile(html);
    });
    const result = factory([]);
    decodeFragment(result.fragment);
    discardTail();
    for (const child of Array.from(result.fragment.childNodes)) tailSlot.appendChild(child);
    tailResult = result;
  }

  function update(source: string): void {
    if (disposed) throw new Error("ordito: stream renderer is disposed");
    if (!source.startsWith(stableText)) {
      // Diverged before the boundary (not append-only): rebuild from scratch.
      for (const block of blocks) {
        removeNodes(block.nodes);
        block.result.dispose();
      }
      blocks = [];
      boundary = 0;
      stableText = "";
    }

    // Boundary detection parses only the region after the stable boundary;
    // its nodes are NEW blocks — everything before the boundary is already
    // rendered and lives in `blocks`.
    const region = source.slice(boundary);
    const nodes = boundaryParser.parse(region).children as readonly BlockNode[];
    // A trailing blank line closes the last block (appended text starts a
    // new one) — except code (fences/indents can still extend it) and lists
    // (GFM keeps one loose list across blank lines).
    const blankLineEnd = /\n[ \t]*\n[ \t]*$/.test(region);
    const baseCount = blocks.length; // stable blocks already rendered
    let regionStable = 0;
    let stableEnd = 0;
    if (nodes.length > 0) {
      const last = nodes[nodes.length - 1]!;
      const closed =
        isBlockClosed(region, last) ||
        (blankLineEnd && last.type !== "code" && last.type !== "list");
      if (closed) {
        regionStable = nodes.length;
        stableEnd = last.position?.end.offset ?? 0;
      } else if (nodes.length > 1) {
        regionStable = nodes.length - 1;
        stableEnd = nodes[regionStable - 1]?.position?.end.offset ?? 0;
      }
    }
    const nextBoundary = boundary + stableEnd;
    const tailText = source.slice(nextBoundary);

    // Reconcile stable blocks: reuse nodes when the text is unchanged.
    const stableCount = baseCount + regionStable;
    while (blocks.length > stableCount) {
      const dropped = blocks.pop()!;
      removeNodes(dropped.nodes);
      dropped.result.dispose();
    }
    for (let j = 0; j < regionStable; j += 1) {
      const i = baseCount + j; // absolute index into `blocks`
      const node = nodes[j]!;
      const text = region.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);
      const existing = blocks[i];
      if (existing !== undefined && existing.text === text) continue; // reuse, untouched
      if (existing !== undefined) {
        removeNodes(existing.nodes);
        existing.result.dispose();
      }
      // Normal cached markdown() path — called once per stable block text.
      const rendered = markdown(text, options);
      const moved = Array.from(rendered.fragment.childNodes);
      // Insert before the next block (or the tail slot) to keep order.
      const anchor: Node = blocks[i + 1]?.nodes[0] ?? tailSlot;
      for (const child of moved) root.insertBefore(child, anchor);
      blocks[i] = { text, nodes: moved, result: rendered };
    }

    renderTail(tailText);
    boundary = nextBoundary;
    stableText = source.slice(0, nextBoundary);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const block of blocks) {
      removeNodes(block.nodes);
      block.result.dispose();
    }
    blocks = [];
    discardTail();
  }

  return { update, result: { fragment, dispose }, dispose };
}