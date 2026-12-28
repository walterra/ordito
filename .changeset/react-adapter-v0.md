---
"@orditojs/react-adapter": minor
---

feat: first release of @orditojs/react-adapter — useOrditoResource, useOrditoSignal, useOrditoMutation and subscribeViaEffect: React interop for ordito state via useSyncExternalStore with untracked peek() snapshots (renders never fetch), plus the opt-in compat extras (mutation reset()/settled-result exposure; the isFetching flag is a marked-internal hook-level workaround until core's #122 lands)