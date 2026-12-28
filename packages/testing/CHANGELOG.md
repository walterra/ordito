# @orditojs/testing

## 0.2.0

### Minor Changes

- [#69](https://github.com/walterra/ordito/pull/69) [`b72034b`](https://github.com/walterra/ordito/commit/b72034b61501a547854d7dde0ac4fb2abe9cc204) - New companion package `@orditojs/testing`: `@testing-library/dom` queries bound to ordito's deterministic testing primitives. `renderWith()` mounts a view through `@orditojs/core/testing`'s `render()` and returns the container with RTL's full query surface (`getBy*`/`queryBy*`/`findBy*`, `within`, `container`, `dispose`); `findBy*` polls through core's `settle()`/`waitFor` instead of timers, so every query in the kit is deterministic — no wall-clock sleeps. `settle`, `waitFor`, `userEvent`, and `defineHandles` are re-exported from `@orditojs/core/testing`, so the common path needs a single import.

### Patch Changes

- Updated dependencies [[`f1f538b17779b1e879dc540e911220f6fe660939`](https://github.com/walterra/ordito/commit/f1f538b17779b1e879dc540e911220f6fe660939), [`0043dfe0c4fbee03b918304bde53018f8d26a201`](https://github.com/walterra/ordito/commit/0043dfe0c4fbee03b918304bde53018f8d26a201), [`726278b25f0477d9589a775caa036e1ed3e215a3`](https://github.com/walterra/ordito/commit/726278b25f0477d9589a775caa036e1ed3e215a3), [`3956623f91b28b7ffdb8e0cf280015967fb8670c`](https://github.com/walterra/ordito/commit/3956623f91b28b7ffdb8e0cf280015967fb8670c)]:
  - @orditojs/core@0.8.1
