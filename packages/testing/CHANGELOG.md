# @orditojs/testing

## 0.2.2

### Patch Changes

- Updated dependencies [[`fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec)]:
  - @orditojs/core@0.10.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`41a289b6da94df7a64ddafbb8ae668fa79397875`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875), [`507c6ec79e56fdc5c60f7feda66d3f75b756fa83`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83), [`4b4330c0feba0b7384d85e1486cb9da7e64b21ea`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea), [`ba79012268efb68e270dfdb4a64a1adf31c299c3`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3)]:
  - @orditojs/core@0.9.0

## 0.2.0

### Minor Changes

- [#69](https://github.com/walterra/ordito/pull/69) [`b72034b`](https://github.com/walterra/ordito/commit/b72034b61501a547854d7dde0ac4fb2abe9cc204) - New companion package `@orditojs/testing`: `@testing-library/dom` queries bound to ordito's deterministic testing primitives. `renderWith()` mounts a view through `@orditojs/core/testing`'s `render()` and returns the container with RTL's full query surface (`getBy*`/`queryBy*`/`findBy*`, `within`, `container`, `dispose`); `findBy*` polls through core's `settle()`/`waitFor` instead of timers, so every query in the kit is deterministic — no wall-clock sleeps. `settle`, `waitFor`, `userEvent`, and `defineHandles` are re-exported from `@orditojs/core/testing`, so the common path needs a single import.

### Patch Changes

- Updated dependencies [[`f1f538b17779b1e879dc540e911220f6fe660939`](https://github.com/walterra/ordito/commit/f1f538b17779b1e879dc540e911220f6fe660939), [`0043dfe0c4fbee03b918304bde53018f8d26a201`](https://github.com/walterra/ordito/commit/0043dfe0c4fbee03b918304bde53018f8d26a201), [`726278b25f0477d9589a775caa036e1ed3e215a3`](https://github.com/walterra/ordito/commit/726278b25f0477d9589a775caa036e1ed3e215a3), [`3956623f91b28b7ffdb8e0cf280015967fb8670c`](https://github.com/walterra/ordito/commit/3956623f91b28b7ffdb8e0cf280015967fb8670c)]:
  - @orditojs/core@0.8.1
