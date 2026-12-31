// @vitest-environment happy-dom
import { EnvironmentId, ProjectId, ThreadId } from "@notcodex/contracts";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@notcodex/client-runtime/environment";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  navigate: vi.fn(async () => {}),
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: () => mocks.params,
  useRouter: () => ({ state: { matches: [mocks] }, navigate: mocks.navigate }),
}));
vi.mock("../state/entities", () => ({
  readThreadShell: () => null,
  useProjects: () => [],
  useServerConfigs: () => new Map(),
  useThread: () => null,
}));
vi.mock("./useSettings", () => ({ useClientSettings: () => ({}) }));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

import {
  addPreparingComposerImages,
  countPreparingComposerImages,
  preparingComposerImageTarget,
  removePreparingComposerImage,
} from "../components/chat/preparingComposerImages";
import {
  composerTargetKey,
  DraftId,
  finalizePromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../composerDraftStore";
import { useNewThreadHandler } from "./useHandleNewThread";

const environmentId = EnvironmentId.make("local");
const alpha = scopeProjectRef(environmentId, ProjectId.make("alpha"));
const beta = scopeProjectRef(environmentId, ProjectId.make("beta"));
const source = DraftId.make("draft-alpha");
const store = () => useComposerDraftStore.getState();
const paste = (draftId: DraftId, id: string) =>
  addPreparingComposerImages(composerTargetKey(draftId), [
    { id, name: `${id}.png`, target: draftId },
  ]);

let handleNewThread: ReturnType<typeof useNewThreadHandler>;
let root: ReturnType<typeof createRoot>;
function Harness() {
  handleNewThread = useNewThreadHandler();
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.params = { draftId: source };
  store().setLogicalProjectDraftThreadId(scopedProjectKey(alpha), alpha, source, {
    threadId: ThreadId.make("thread-alpha"),
  });
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  removePreparingComposerImage("shot");
  removePreparingComposerImage("other");
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
  vi.unstubAllGlobals();
});

it("moves an image that is still being prepared, even without any text", async () => {
  paste(source, "shot");
  const { draftId } = await handleNewThread(beta, { carryComposerContent: true });
  expect(draftId).not.toBe(source);
  expect(countPreparingComposerImages(composerTargetKey(source))).toBe(0);
  expect(countPreparingComposerImages(composerTargetKey(draftId))).toBe(1);

  // The finished image joins the draft at its new place only.
  const file = new File(["image"], "shot.png", { type: "image/png" });
  store().addImage(preparingComposerImageTarget("shot")!, {
    type: "image",
    id: "shot",
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: "blob:shot",
    file,
  });
  expect(
    store()
      .getComposerDraft(draftId)
      ?.images.map((image) => image.id),
  ).toEqual(["shot"]);
  expect(store().getComposerDraft(source)?.images ?? []).toEqual([]);
});

it("moves the image with the text that was typed next to it", async () => {
  store().setPrompt(source, "Look at this");
  paste(source, "shot");
  const { draftId } = await handleNewThread(beta, { carryComposerContent: true });
  expect(store().getComposerDraft(draftId)?.prompt).toBe("Look at this");
  expect(preparingComposerImageTarget("shot")).toBe(draftId);
});

it("does not mix images into another draft that is only waiting for its own", async () => {
  const other = DraftId.make("draft-beta");
  store().setLogicalProjectDraftThreadId(scopedProjectKey(beta), beta, other, {
    threadId: ThreadId.make("thread-beta"),
  });
  paste(other, "other");
  paste(source, "shot");
  const { draftId } = await handleNewThread(beta, { carryComposerContent: true });
  expect(draftId).not.toBe(other);
  expect(preparingComposerImageTarget("shot")).toBe(draftId);
  expect(preparingComposerImageTarget("other")).toBe(other);
  expect(store().getDraftSession(other)).not.toBeNull();
});

it("leaves the image behind when a new thread is started without moving the draft", async () => {
  paste(source, "shot");
  const { draftId } = await handleNewThread(alpha);
  expect(draftId).not.toBe(source);
  expect(preparingComposerImageTarget("shot")).toBe(source);
  expect(store().getDraftSession(source)).not.toBeNull();
});

it("hands the image to the thread that a sent draft becomes", () => {
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-alpha"));
  paste(source, "shot");
  finalizePromotedDraftThreadByRef(threadRef);
  expect(store().getDraftSession(source)).toBeNull();
  expect(countPreparingComposerImages(composerTargetKey(source))).toBe(0);
  expect(preparingComposerImageTarget("shot")).toEqual(threadRef);
});
