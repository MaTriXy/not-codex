// @vitest-environment happy-dom
import { createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";

import { usePromptStash } from "./usePromptStash";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const target = scopeThreadRef(environmentId, threadId);
const noop = () => {};
const promptRef = { current: "" };
const editorRef = createRef<null>();
const pendingImageCompressionsRef = { current: new Map() };
let stash: ReturnType<typeof usePromptStash>;

function Harness({ prompt }: { prompt: string }) {
  stash = usePromptStash({
    composerDraftTarget: target,
    environmentId,
    keybindings: [],
    terminalOpen: false,
    promptRef,
    activeThreadId: threadId,
    blocked: false,
    prompt,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    isComposerModelPickerOpen: false,
    expandMobileComposer: noop,
    setComposerCursor: noop,
    setComposerTrigger: noop,
    composerEditorRef: editorRef,
    pendingImageCompressionsRef,
  } as unknown as Parameters<typeof usePromptStash>[0]);
  return <output>{String(stash.isStashMenuOpen)}</output>;
}

describe("usePromptStash", () => {
  afterEach(() => vi.restoreAllMocks());

  it("closes the open menu when the prompt changes", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    flushSync(() => root.render(<Harness prompt="" />));
    flushSync(() => stash.setIsStashMenuOpen(true));
    expect(container.textContent).toBe("true");
    flushSync(() => root.render(<Harness prompt="a" />));
    await vi.waitFor(() => expect(container.textContent).toBe("false"));
    root.unmount();
  });

  it("survives a burst of prompt changes that never yields to React", () => {
    const root = createRoot(document.createElement("div"));
    expect(() => {
      for (let index = 0; index < 120; index += 1) {
        flushSync(() => root.render(<Harness prompt={"a".repeat(index)} />));
      }
    }).not.toThrow();
    root.unmount();
  });
});
