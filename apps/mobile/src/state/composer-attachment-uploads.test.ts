import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@notcodex/contracts";
import { Atom } from "effect/unstable/reactivity";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { composerAttachmentUploadKey } from "../lib/composerAttachmentUploadQueue";
import { appAtomRegistry as registry } from "./atom-registry";

const io = vi.hoisted(() => ({
  transfer: vi.fn<typeof import("../lib/attachmentUpload").uploadComposerAttachment>(),
  install: vi.fn<typeof import("../lib/attachmentUpload").installSharedAttachmentUpload>(
    () => () => {},
  ),
  update: vi.fn().mockResolvedValue(true),
  save: vi.fn(),
  flush: vi.fn().mockResolvedValue(undefined),
  verify: vi.fn(),
}));
const env = EnvironmentId.make("relay:one");
const key = env + ":fork:chat";
const image = {
  type: "image",
  id: "photo",
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 3,
  dataUrl: "data:image/png;base64,YWJj",
} as const;
const message = {
  environmentId: env,
  threadId: ThreadId.make("fork:chat"),
  messageId: MessageId.make("queued"),
  commandId: CommandId.make("cmd"),
  text: "send",
  attachments: [image],
  createdAt: "2026-12-24T00:00:00.000Z",
};
const drafts = Atom.make<
  Record<string, { text: string; attachments: readonly DraftComposerAttachment[] }>
>({}).pipe(Atom.keepAlive);
const queued = Atom.make<Record<string, (typeof message)[]>>({}).pipe(Atom.keepAlive);
const editing = Atom.make<Record<string, true>>({}).pipe(Atom.keepAlive);
const phase = Atom.make("connected").pipe(Atom.keepAlive);
const authorized = Atom.make(false).pipe(Atom.keepAlive);
vi.mock("./use-composer-drafts", () => ({
  composerDraftsAtom: drafts,
  ensureComposerDraftsLoaded: vi.fn(),
  retainUploadingFile: () => () => {},
  scheduleUnusedComposerAttachmentCleanup: vi.fn(),
  setComposerDraftAttachmentUpload: io.save,
  flushComposerDrafts: io.flush,
}));
vi.mock("./thread-outbox", () => ({
  threadOutboxManager: { queuedMessagesByThreadKeyAtom: queued },
  flattenQueuedThreadMessages: (value: object) => Object.values(value).flat(),
  updateThreadOutboxMessage: io.update,
  threadOutboxRevision: () => 7,
}));
vi.mock("./use-thread-outbox", () => ({ editingQueuedMessageIdsAtom: editing }));
vi.mock("./assets", () => ({ assetEnvironment: { createUrl: vi.fn() } }));
vi.mock("./presentation", () => ({
  environmentPresentations: {
    presentationsAtom: Atom.make((get) => new Map([[env, { connection: { phase: get(phase) } }]])),
  },
}));
vi.mock("./server", () => ({
  environmentServerConfigsAtom: Atom.make(
    new Map([[env, { environment: { capabilities: { attachmentUploads: true } } }]]),
  ),
}));
vi.mock("./session", async () => {
  const Option = await import("effect/Option");
  const session = Atom.make((get) => ({
    authenticated: true,
    scopes: get(authorized) ? [AuthOrchestrationOperateScope] : [],
  }));
  const connection = Atom.make(Option.some({ httpBaseUrl: "https://device.test" }));
  return {
    environmentSession: {
      sessionStateValueAtom: () => session,
      preparedConnectionValueAtom: () => connection,
    },
  };
});
vi.mock("../lib/attachmentUpload", () => ({
  installSharedAttachmentUpload: io.install,
  uploadComposerAttachment: io.transfer,
}));
vi.mock("@notcodex/client-runtime/state/attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notcodex/client-runtime/state/attachments")>()),
  verifyPersistedAttachmentUpload: io.verify,
}));

const worker = await import("./composer-attachment-uploads");
const status = () =>
  registry.get(worker.composerAttachmentUploadsAtom)[composerAttachmentUploadKey(env, image.id)]
    ?.status;
const submit = () => io.install.mock.calls[0]![0](env, image);
let dispose: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  io.transfer.mockReset();
  io.save.mockReturnValue(true);
  registry.set(phase, "connected");
  registry.set(authorized, false);
  registry.set(editing, {});
  registry.set(queued, {});
  registry.set(drafts, { [key]: { text: "original", attachments: [image] } });
  dispose = worker.installComposerAttachmentUploads();
});
afterEach(() => dispose());

it("starts only with operate access and aborts on revocation or removal", async () => {
  io.transfer.mockImplementation(
    (_env, _attachment, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      ),
  );
  expect(status()).toBeUndefined();
  registry.set(authorized, true);
  await vi.waitFor(() => expect(io.transfer).toHaveBeenCalledTimes(1));
  registry.set(authorized, false);
  await vi.waitFor(() => expect(io.transfer.mock.calls[0]![2].aborted).toBe(true));
  registry.set(authorized, true);
  await vi.waitFor(() => expect(io.transfer).toHaveBeenCalledTimes(2));
  registry.set(drafts, {});
  await vi.waitFor(() => expect(io.transfer.mock.calls[1]![2].aborted).toBe(true));
  expect(io.save).not.toHaveBeenCalled();
});

it("hands one upload to the outbox and a waiting send across a socket drop", async () => {
  const upload = Promise.withResolvers<string>();
  io.transfer.mockReturnValue(upload.promise);
  registry.set(authorized, true);
  await vi.waitFor(() => expect(io.transfer).toHaveBeenCalledTimes(1));
  registry.set(queued, { [key]: [message] });
  registry.set(drafts, {});
  registry.set(phase, "disconnected");
  const sent = submit();
  expect(io.transfer.mock.calls[0]![2].aborted).toBe(false);
  upload.resolve("asset");
  await expect(sent).resolves.toBe("asset");
  expect(io.transfer).toHaveBeenCalledTimes(1);
  expect(io.update).toHaveBeenCalledWith(
    {
      ...message,
      attachments: [{ ...image, uploadedAttachmentId: "asset", uploadEnvironmentId: env }],
    },
    7,
  );
  expect(io.save).not.toHaveBeenCalled();
});

it("keeps edits out of the outbox and lets a send reuse bytes after a draft write fails", async () => {
  registry.set(editing, { [message.messageId]: true });
  registry.set(queued, { [key]: [message] });
  io.transfer.mockResolvedValue("asset");
  io.flush.mockRejectedValueOnce(new Error("disk full"));
  io.verify.mockResolvedValueOnce({ status: "verified" });
  registry.set(authorized, true);
  await vi.waitFor(() => expect(status()).toBe("ready"));
  await expect(submit()).resolves.toBe("asset");
  expect(io.verify).toHaveBeenCalledOnce();
  expect(io.transfer).toHaveBeenCalledOnce();
  expect(io.update).not.toHaveBeenCalled();
});

it("retries failed transfers and refreshes expired references before delivery", async () => {
  io.transfer
    .mockRejectedValueOnce(new Error("upload rejected"))
    .mockResolvedValueOnce("old")
    .mockResolvedValueOnce("fresh");
  registry.set(authorized, true);
  await vi.waitFor(() => expect(status()).toBe("failed"));
  worker.retryComposerAttachmentUpload(env, image.id);
  await vi.waitFor(() => expect(status()).toBe("ready"));
  io.verify.mockResolvedValueOnce({ status: "missing" });
  await expect(submit()).resolves.toBe("fresh");
  expect(io.transfer).toHaveBeenCalledTimes(3);
});
