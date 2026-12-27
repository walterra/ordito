/**
 * filament dom — canvas surface bindings.
 *
 * A surface connects one reactive source (a Signal, a Computed, or a plain
 * value) to a canvas: the drawing function lives in a single kernel effect,
 * so every settled change re-clears and re-draws the whole canvas — one
 * redraw per scheduler tick, never per-point bindings. All effects live in
 * a per-invocation kernel scope; {@link Surface.dispose} stops them.
 *
 * The public context type is `CanvasRenderingContext2D`. Because jsdom (and
 * other non-browser hosts) ship no real canvas, `SurfaceOptions.ctxFactory`
 * is a test seam: return any object satisfying the subset of the context you
 * draw with. The factory's result is cast at the boundary, so the stub's
 * shape is the caller's responsibility.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope } from "../kernel/scope.ts";
import type { Signal, Computed } from "../kernel/signal.ts";

/** Tunables for {@link surface}. */
export interface SurfaceOptions {
  /** Canvas width in pixels. Defaults to 300. */
  width?: number;
  /** Canvas height in pixels. Defaults to 150. */
  height?: number;
  /**
   * Test seam: fabricate the drawing context for a canvas element (defaults
   * to `el.getContext("2d")`). Must satisfy the subset of
   * `CanvasRenderingContext2D` the runtime relies on (`clearRect` plus
   * whatever `render` calls).
   */
  ctxFactory?: (el: HTMLCanvasElement) => unknown;
}

/** A live canvas binding; insert {@link Surface.element} into the DOM yourself. */
export interface Surface {
  /** The canvas element backing this surface. */
  readonly element: HTMLCanvasElement;
  /** Stop the redraw effect. Idempotent. */
  dispose(): void;
}

/** A reactive read with an untracked `peek` (Signal or Computed). */
interface Reactive {
  (): unknown;
  peek(): unknown;
}

function isReactive(value: unknown): value is Reactive {
  return (
    typeof value === "function" &&
    typeof (value as { peek?: unknown }).peek === "function"
  );
}

/**
 * Bind a canvas drawing to `source`. `render(ctx, value)` draws; on creation
 * it runs once synchronously, and again (clearing the surface first with
 * `clearRect(0, 0, width, height)`) whenever a reactive source settles —
 * batched to one redraw per tick by the kernel scheduler. A plain (non-
 * reactive) `source` is drawn once and never again.
 */
export function surface<T>(
  source: Signal<T> | Computed<T> | T,
  render: (ctx: CanvasRenderingContext2D, value: T) => void,
  opts?: SurfaceOptions,
): Surface {
  const width = opts?.width ?? 300;
  const height = opts?.height ?? 150;
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;

  const raw =
    opts?.ctxFactory !== undefined
      ? opts.ctxFactory(element)
      : element.getContext("2d");
  if (raw === null || raw === undefined) {
    throw new Error(
      "filament: surface requires a 2d canvas context (hosts without canvas — jsdom — must supply opts.ctxFactory)",
    );
  }
  const ctx = raw as CanvasRenderingContext2D;

  const draw = (value: T): void => {
    ctx.clearRect(0, 0, width, height);
    render(ctx, value);
  };

  const scope = effectScope();
  try {
    return scope.run((): Surface => {
      if (isReactive(source)) {
        const read = source as Computed<T>;
        effect(() => {
          draw(read());
        });
      } else {
        draw(source);
      }
      return { element, dispose: () => scope.dispose() };
    });
  } catch (error) {
    scope.dispose();
    throw error;
  }
}