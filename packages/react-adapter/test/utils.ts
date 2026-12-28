/**
 * Minimal renderHook over react-dom/client + act() — the monorepo tests
 * stay dependency-light (no @testing-library).
 */
import "./env.ts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

export interface RenderHandle<TArgs extends unknown[], TResult> {
  /** The hook's latest return value. */
  readonly result: { current: TResult };
  /** How many times the probe component has rendered. */
  renderCount(): number;
  /** Re-render the same component (identity-stable renders). */
  rerender(): void;
  /** Unmount and assert nothing throws. */
  unmount(): void;
}

export function renderHook<TArgs extends unknown[], TResult>(
  hook: (...args: TArgs) => TResult,
  initialArgs: TArgs,
): RenderHandle<TArgs, TResult> {
  const result = { current: undefined as unknown as TResult };
  let renders = 0;
  const args = [...initialArgs];
  // The generic-args spread needs widening past TS's rest-tuple refinement.
  const call = hook as unknown as (...a: unknown[]) => TResult;

  function Probe(): null {
    renders += 1;
    result.current = call(...args);
    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(createElement(Probe));
  });

  return {
    result,
    renderCount: () => renders,
    rerender: () => {
      act(() => {
        root.render(createElement(Probe));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

/**
 * Run `fn` inside act(), then yield to the queue: the kernel commits
 * synchronously but its scheduler drains on microtasks, and React's
 * scheduler queue can take a macrotask — so settles and re-renders both
 * land inside the act scope.
 */
export async function actAsync(fn: () => Promise<void> | void): Promise<void> {
  await act(async () => {
    await fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}