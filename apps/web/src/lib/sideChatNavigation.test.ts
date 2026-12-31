import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { composerTargetKey, useComposerDraftStore } from "../composerDraftStore";
import { useRightPanelStore, selectActiveRightPanelSurface } from "../rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImage,
} from "../components/chat/preparingComposerImages";
import { canDiscardSideChat, openThreadRoute, trackSideChatSend } from "./sideChatNavigation";

const environmentId = EnvironmentId.make("env");
const parent = scopeThreadRef(environmentId, ThreadId.make("parent"));
const child = scopeThreadRef(environmentId, ThreadId.make("child"));
const shells = new Map<string, object>();
let preference = "panel";
vi.mock("../state/entities", () => ({
  readThreadShell: (ref: typeof parent) => shells.get(ref.threadId) ?? null,
}));
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => ({ sideThreadOpenTarget: preference }),
}));

function selected() {
  return selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, parent);
}
beforeEach(() => {
  preference = "panel";
  shells.clear();
  shells.set(parent.threadId, { archivedAt: null });
  shells.set(child.threadId, { sideChatOf: parent, archivedAt: null });
  useRightPanelStore.setState({ byThreadKey: {} });
  useComposerDraftStore.getState().setPrompt(child, "");
});

describe("side chat navigation", () => {
  it("reuses a tab in the same environment beside the parent", () => {
    expect(openThreadRoute(child)).toEqual(parent);
    expect(openThreadRoute(child)).toEqual(parent);
    expect(selected()).toMatchObject({ kind: "side-chat", threadId: child.threadId });
    expect(Object.values(useRightPanelStore.getState().byThreadKey)[0]?.surfaces).toHaveLength(1);
    expect(openThreadRoute(child, true)).toEqual(child);
  });
  it("returns to the parent without discarding the tab or hiding unrelated panels", () => {
    openThreadRoute(child);
    expect(openThreadRoute(parent)).toEqual(parent);
    expect(selected()).toBeNull();
    const panels = useRightPanelStore.getState();
    panels.toggleVisibility(parent);
    expect(selected()).toMatchObject({ kind: "side-chat", threadId: child.threadId });
    panels.open(parent, "files");
    openThreadRoute(parent);
    expect(selected()).toMatchObject({ kind: "files" });
  });
  it("respects the main view preference and the alternate action", () => {
    preference = "main";
    expect(openThreadRoute(child)).toEqual(child);
    expect(selected()).toBeNull();
    expect(openThreadRoute(child, true)).toEqual(parent);
  });
  it("keeps the child accessible if the parent is missing, archived or another side chat", () => {
    shells.delete(parent.threadId);
    expect(openThreadRoute(child)).toEqual(child);
    shells.set(parent.threadId, { archivedAt: "yesterday" });
    expect(openThreadRoute(child)).toEqual(child);
    shells.set(parent.threadId, { sideChatOf: child });
    expect(openThreadRoute(child)).toEqual(child);
    expect(selected()).toBeNull();
  });
  it("protects a local draft, a different environment and a started child", () => {
    expect(canDiscardSideChat(parent, child)).toBe(true);
    expect(
      canDiscardSideChat({ ...parent, environmentId: EnvironmentId.make("elsewhere") }, child),
    ).toBe(false);
    expect(canDiscardSideChat(child, parent)).toBe(false);
    useComposerDraftStore.getState().setPrompt(child, "still drafting");
    expect(canDiscardSideChat(parent, child)).toBe(false);
    useComposerDraftStore.getState().setPrompt(child, "");
    addPreparingComposerImages(composerTargetKey(child), [
      { id: "shot", name: "shot.png", target: child },
    ]);
    expect(canDiscardSideChat(parent, child)).toBe(false);
    removePreparingComposerImage("shot");
    expect(canDiscardSideChat(parent, child)).toBe(true);
    shells.set(child.threadId, { sideChatOf: parent, latestTurn: {} });
    expect(canDiscardSideChat(parent, child)).toBe(false);
  });
  it("protects the gap between clearing a draft and the server accepting a send", async () => {
    const pending = trackSideChatSend(child, async () => {
      await trackSideChatSend(child, () => Promise.resolve());
      expect(canDiscardSideChat(parent, child)).toBe(false);
      throw new Error("disconnected");
    });
    await expect(pending).rejects.toThrow("disconnected");
    expect(canDiscardSideChat(parent, child)).toBe(true);
  });
});
