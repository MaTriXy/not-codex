import { describe, expect, it, vi } from "vite-plus/test";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@notcodex/contracts";
import { appAtomRegistry } from "./atom-registry";
import { composerDraftsAtom, releaseUnusedComposerAttachmentFiles } from "./use-composer-drafts";
import { threadOutboxManager } from "./thread-outbox";

const mocks = vi.hoisted(() => ({
  remove: vi.fn(),
  release: vi.fn(),
  inbox: vi.fn(),
}));
vi.mock("../features/sharing/incoming-share-storage", () => ({
  incomingShareFileReferences: mocks.inbox,
}));
vi.mock("../lib/attachmentUpload", () => ({ releasePendingAttachmentUploads: mocks.release }));
vi.mock("../lib/composerImages", () => ({ removePersistedComposerAttachmentFile: mocks.remove }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    exists = false;
  },
  Directory: class {
    create() {}
    list() {
      return [];
    }
  },
}));

describe("mobile attachment lifetime", () => {
  it("retains the local file across owners and protects pending IDs independently", async () => {
    const environmentId = EnvironmentId.make("office");
    const file = {
      id: "clip",
      type: "file",
      name: "clip.mov",
      mimeType: "video/quicktime",
      sizeBytes: 120,
      fileUri: "file:///documents/notcodex-composer-attachments/sample.mov",
      uploadedAttachmentId: "pending-clip",
      uploadEnvironmentId: environmentId,
    } as const;
    const queued = {
      messageId: MessageId.make("queued"),
      commandId: CommandId.make("command"),
      threadId: ThreadId.make("thread"),
      environmentId,
      text: "Look",
      attachments: [file],
      createdAt: "2026-12-23T09:00:00Z",
    };
    const atom = threadOutboxManager.queuedMessagesByThreadKeyAtom;
    appAtomRegistry.set(composerDraftsAtom, { draft: { text: "", attachments: [file] } });
    await releaseUnusedComposerAttachmentFiles([file]);
    appAtomRegistry.set(atom, { thread: [queued] });
    appAtomRegistry.set(composerDraftsAtom, {});
    await releaseUnusedComposerAttachmentFiles([file]);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();

    mocks.inbox.mockResolvedValue(new Set([file.fileUri]));
    appAtomRegistry.set(atom, {
      thread: [{ ...queued, attachments: [{ ...file, fileUri: file.fileUri + ".copy" }] }],
    });
    await releaseUnusedComposerAttachmentFiles([file]);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
    mocks.inbox.mockResolvedValue(new Set());
    await releaseUnusedComposerAttachmentFiles([file]);
    expect(mocks.remove).toHaveBeenCalledWith(file.fileUri);
    expect(mocks.release).not.toHaveBeenCalled();
    appAtomRegistry.set(atom, {});
    await releaseUnusedComposerAttachmentFiles([{ ...file, fileUri: file.fileUri + ".copy" }]);
    expect(mocks.release).toHaveBeenCalledWith(environmentId, ["pending-clip"]);
  });
});
