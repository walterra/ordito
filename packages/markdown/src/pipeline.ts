/**
 * The markdown -> HTML pipeline: remark-parse -> remark-gfm -> remark-rehype
 * -> (rehype-sanitize) -> rehype-stringify. This is the stack
 * react-markdown wraps internally, minus React: markdown source in, HTML
 * string out. The output string is then handed to core's `compile()` by
 * `src/index.ts`.
 *
 * Sanitization (default on) runs rehype-sanitize's default schema over the
 * hast tree: `<script>`, `<style>`, `on*` attributes and `javascript:` (and
 * other non-safe) URLs are stripped. Raw HTML in the source never reaches
 * the output while sanitizing: remark-rehype drops raw HTML nodes unless
 * `allowDangerousHtml` is set, which this pipeline sets ONLY when
 * `sanitize: false` — see the README's safety notes.
 *
 * The `gfm` subset option: remark-gfm v4 exposes no per-extension toggles,
 * so a subset is enforced by rewriting the mdast the parser produced
 * ({@link applyGfmSubset}): disabled features render their syntax as plain
 * text instead.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";

/** One supported GFM extension. */
export type GfmExtension = "table" | "strikethrough" | "tasklist" | "autolink";

/** Normalized pipeline options (sanitized defaults, stable extension list). */
export interface ResolvedOptions {
  readonly sanitize: boolean;
  /** Enabled GFM extensions; `undefined` means "all". */
  readonly gfm: readonly GfmExtension[] | undefined;
}

/** Render `source` to sanitized (or raw, see ResolvedOptions) HTML. */
export type PipelineRunner = (source: string, options: ResolvedOptions) => string;

const ALL_EXTENSIONS: readonly GfmExtension[] = ["table", "strikethrough", "tasklist", "autolink"];

// --- mdast subset rewrite ---

/** The slice of the mdast shape this rewrite touches. */
interface MutableNode {
  type: string;
  children?: MutableNode[];
  checked?: boolean | null;
  url?: string | null;
  title?: string | null;
  [key: string]: unknown;
}

/** Concatenate a node's text content (autolink literal comparison). */
function textOf(node: MutableNode): string {
  if (node.type === "text") return String(node.value ?? "");
  return (node.children ?? []).map(textOf).join("");
}

/** A node that should replace `node` in its parent's children (or vanish). */
function rewrite(node: MutableNode, wanted: ReadonlySet<GfmExtension>): MutableNode | null {
  if (node.type === "table" && !wanted.has("table")) {
    // Disabled table: keep the text visible as a paragraph, not a table.
    const rows = node.children ?? [];
    const replacement: MutableNode = {
      type: "paragraph",
      children: rows.map((row) => ({
        type: "text",
        value: (row.children ?? []).map(textOf).join(" | "),
      })),
    };
    return replacement;
  }
  if (node.type === "delete" && !wanted.has("strikethrough")) {
    // Disabled strikethrough: unwrap, keeping the inner content.
    return { type: "inline", children: node.children ?? [] };
  }
  if (node.type === "listItem" && !wanted.has("tasklist")) {
    // Disabled task lists: drop the checkbox state, leaving a plain item.
    node.checked = null;
    return null; // null = keep as-is (mutation above suffices)
  }
  if (node.type === "link" && !wanted.has("autolink")) {
    // Disabled autolinks: unwrap GFM literal links (text equal to the URL).
    // Real `[text](url)` markdown links have text distinct from the URL and
    // survive; a hand-written link whose text IS its URL is indistinguishable
    // and also unwrapped (documented heuristic).
    const isLiteral =
      (node.title === null || node.title === undefined) &&
      node.url !== null &&
      node.url !== undefined &&
      textOf(node) === node.url;
    if (isLiteral) {
      return { type: "text", value: textOf(node) };
    }
  }
  return null;
}

/**
 * Rewrite a parsed mdast in place so only the extensions in `enabled` take
 * effect. Returns the tree for convenience (unified transformers may return
 * it); the same object is mutated in place.
 */
export function applyGfmSubset<T extends MutableNode>(tree: T, enabled: readonly GfmExtension[]): T {
  const wanted = new Set(enabled);
  const walk = (node: MutableNode): void => {
    const children = node.children;
    if (children === undefined) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;
      const replacement = rewrite(child, wanted);
      if (replacement === null) {
        walk(child);
        continue;
      }
      if (replacement.type === "inline") {
        // Unwrap: splice the children into this position.
        children.splice(i, 1, ...(replacement.children ?? []));
        i += replacement.children?.length ?? 0;
        for (const inner of replacement.children ?? []) walk(inner);
        continue;
      }
      children[i] = replacement;
      walk(replacement);
    }
  };
  walk(tree);
  return tree;
}

// --- pipeline ---

/** The real pipeline: unified processors are synchronous end to end here. */
export const renderHtml: PipelineRunner = (source, options) => {
  const enabled = options.gfm ?? ALL_EXTENSIONS;
  // Subset enforcement happens on the mdast (remark-gfm v4 has no
  // per-extension toggles); the full set makes the plugin a no-op.
  const subsetPlugin = () => (tree: Parameters<typeof applyGfmSubset>[0]) => {
    applyGfmSubset(tree as MutableNode, enabled);
  };
  // Raw HTML passes downstream only when the caller opted out of
  // sanitization; by default remark-rehype drops raw HTML nodes
  // (allowDangerousHtml false) before stringify ever sees them, and the
  // serializer inserts raw nodes only with allowDangerousHtml — so the two
  // options mirror the sanitize decision.
  const sanitizeStage = options.sanitize ? [rehypeSanitize] : [];
  const file = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(subsetPlugin)
    .use(remarkRehype, { allowDangerousHtml: !options.sanitize })
    .use(sanitizeStage)
    .use(rehypeStringify, { allowDangerousHtml: !options.sanitize })
    .processSync(source);
  return String(file);
};

/**
 * Test seam: swap the pipeline runner (e.g. to count invocations while
 * verifying the cache). Pass `null` to restore the real pipeline. The hook
 * is module state; tests must restore it.
 */
let hook: PipelineRunner | null = null;

export function setPipelineHook(next: PipelineRunner | null): void {
  hook = next;
}

/** Invoke the active runner (test hook if installed, else the real one). */
export function runPipeline(source: string, options: ResolvedOptions): string {
  return hook !== null ? hook(source, options) : renderHtml(source, options);
}