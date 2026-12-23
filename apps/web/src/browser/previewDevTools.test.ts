import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { Atom, AsyncResult } from "effect/unstable/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useRightPanelStore } from "~/rightPanelStore";
import { previewRuntimeTabId } from "./previewRuntimeTabId";
import { toggleDesktopTabDevTools } from "./previewDevTools";

const { openDevTools, closeDevTools } = vi.hoisted(() => ({
  openDevTools: vi.fn(async () => undefined),
  closeDevTools: vi.fn(async () => undefined),
}));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { openDevTools, closeDevTools },
}));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { threadShellAtom: () => shell },
  environmentThreads: { stateAtom: () => detail },
}));
const shell = Atom.make<{ archivedAt: string | null; settledOverride: string | null } | null>(null);
const detail = Atom.make(AsyncResult.success({ status: "empty" }));
const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
it("keeps unlisted tabs open and closes DevTools for an explicit deletion, settlement or panel close", async () => {
  const panels = useRightPanelStore.getState();
  panels.openBrowser(ref, "one");
  appAtomRegistry.set(shell, { archivedAt: null, settledOverride: null });
  await toggleDesktopTabDevTools(ref, "one");
  appAtomRegistry.set(shell, null);
  expect(closeDevTools).not.toHaveBeenCalled();
  appAtomRegistry.set(detail, AsyncResult.success({ status: "deleted" }));
  await vi.waitFor(() =>
    expect(closeDevTools).toHaveBeenCalledWith(previewRuntimeTabId(ref, "one")),
  );
  appAtomRegistry.set(shell, { archivedAt: null, settledOverride: null });
  await toggleDesktopTabDevTools(ref, "one");
  appAtomRegistry.set(shell, { archivedAt: null, settledOverride: "settled" });
  await vi.waitFor(() => expect(closeDevTools).toHaveBeenCalledTimes(2));
  appAtomRegistry.set(shell, { archivedAt: null, settledOverride: null });
  await toggleDesktopTabDevTools(ref, "one");
  panels.openBrowser(ref, "two");
  await toggleDesktopTabDevTools(ref, "two");
  await vi.waitFor(() => expect(closeDevTools).toHaveBeenCalledTimes(2));
  panels.close(ref);
  expect(closeDevTools).toHaveBeenCalledTimes(4);
  expect(closeDevTools).toHaveBeenCalledWith(previewRuntimeTabId(ref, "two"));
});
