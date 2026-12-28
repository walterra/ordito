import type { ChatKitHandle, ComposerHandle } from "../src/index.ts";
import type {
  ChatKitHandle as InternalChatKitHandle,
  ComposerHandle as InternalComposerHandle,
} from "../src/chat.ts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type ChatKitExportMatches = Assert<Equal<ChatKitHandle, InternalChatKitHandle>>;
export type ComposerExportMatches = Assert<Equal<ComposerHandle, InternalComposerHandle>>;
