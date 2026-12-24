import { afterEach, describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  MessageId,
  ThreadId,
  CommandId,
} from "@notcodex/contracts";
import { vi } from "vite-plus/test";

const composerDraftFileMocks = vi.hoisted(() => {
  let document = "";
  let writeError: Error | null = null;
  let releaseRead: (() => void) | null = null;
  let readBarrier = Promise.resolve();

  return {
    blockRead() {
      readBarrier = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
    },
    releaseRead() {
      releaseRead?.();
      releaseRead = null;
    },
    getDocument() {
      return document;
    },
    setDocument(value: unknown) {
      document = JSON.stringify(value);
    },
    setWriteError(error: Error | null) {
      writeError = error;
    },
    Directory: class {
      create() {}

      list() {
        return [];
      }
    },
    File: class {
      exists = true;
      parentDirectory = null;

      create() {}

      moveSync() {}

      async text() {
        await readBarrier;
        return document;
      }

      write(value: string) {
        if (writeError) {
          throw writeError;
        }
        document = value;
      }
    },
  };
});

vi.mock("expo-file-system", () => ({
  Directory: composerDraftFileMocks.Directory,
  File: composerDraftFileMocks.File,
  Paths: { document: "/documents" },
}));

vi.mock("../lib/uuid", () => ({
  uuidv4: () => "test-uuid",
}));

import { threadOutboxManager } from "./thread-outbox";
import { appAtomRegistry } from "./atom-registry";
import {
  appendComposerDraftAttachments,
  archiveCloudComposerDrafts,
  composerCloudDraftsAtom,
  restoreCloudComposerDrafts,
  decodePersistedComposerState,
  removeDeliveredCloudQueuedMessage,
  setComposerDraftAttachmentUpload,
  clearComposerDraftContentState,
  ComposerDraftPersistenceError,
  composerDraftsAtom,
  copyComposerDraftContentIfEmpty,
  copyComposerDraftContentState,
  decodePersistedComposerDrafts,
  type ComposerDraft,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  mergeComposerDraftContentState,
  removeComposerDraftsForEnvironment,
  restoreComposerDraftSnapshotState,
  setComposerDraftText,
} from "./use-composer-drafts";

const DRAFT: ComposerDraft = {
  text: "hello",
  attachments: [],
};

afterEach(() => {
  appAtomRegistry.set(composerCloudDraftsAtom, { accountId: null, signedOut: {} });
  appAtomRegistry.set(threadOutboxManager.queuedMessagesByThreadKeyAtom, {});
  appAtomRegistry.set(composerDraftsAtom, {});
});

describe("mobile composer drafts", () => {
  it("hydrates selector state even when the message content is empty", () => {
    expect(
      decodePersistedComposerDrafts({
        schemaVersion: 1,
        drafts: {
          "new-task:environment-1:project-1": {
            text: "",
            attachments: [],
            modelSelection: {
              instanceId: "codex",
              model: "gpt-5.4",
              options: [{ id: "reasoningEffort", value: "xhigh" }],
            },
            runtimeMode: "approval-required",
            interactionMode: "plan",
            workspaceSelection: {
              mode: "worktree",
              branch: "main",
              worktreePath: null,
            },
          },
        },
      }),
    ).toEqual({
      "new-task:environment-1:project-1": {
        text: "",
        attachments: [],
        modelSelection: {
          instanceId: "codex",
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
        runtimeMode: "approval-required",
        interactionMode: "plan",
        workspaceSelection: {
          mode: "worktree",
          branch: "main",
          worktreePath: null,
        },
      },
    });
  });

  it("keeps legacy content-only drafts and rejects invalid selector state", () => {
    expect(
      decodePersistedComposerDrafts({
        schemaVersion: 1,
        drafts: {
          "environment-1:thread-1": DRAFT,
        },
      }),
    ).toEqual({
      "environment-1:thread-1": DRAFT,
    });

    expect(() =>
      decodePersistedComposerDrafts({
        schemaVersion: 1,
        drafts: {
          "environment-1:thread-1": {
            ...DRAFT,
            runtimeMode: "sometimes-safe",
          },
        },
      }),
    ).toThrow();
  });

  it("clears sent content without clearing the selected model or workspace", () => {
    const draftKey = "environment-1:thread-1";
    const draft: ComposerDraft = {
      text: "send this",
      attachments: [],
      importedShareIds: ["share-1"],
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      },
      workspaceSelection: {
        mode: "worktree",
        branch: "main",
        worktreePath: null,
      },
    };

    expect(clearComposerDraftContentState({ [draftKey]: draft }, draftKey)).toEqual({
      [draftKey]: {
        modelSelection: draft.modelSelection,
        workspaceSelection: draft.workspaceSelection,
        text: "",
        attachments: [],
      },
    });
  });

  it("reads the latest selector state synchronously for send", () => {
    const draftKey = "environment-1:thread-1";
    const selectedDraft: ComposerDraft = {
      text: "send this",
      attachments: [],
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      },
    };
    appAtomRegistry.set(composerDraftsAtom, { [draftKey]: selectedDraft });

    expect(getComposerDraftSnapshot(draftKey)).toEqual(selectedDraft);
  });

  it("carries unfinished content to a newly selected project without overwriting its settings", () => {
    const sourceKey = "new-task:environment-1:project-1";
    const targetKey = "new-task:environment-1:project-2";
    const source: ComposerDraft = {
      text: "Keep this task",
      attachments: [],
      importedShareIds: ["share-1"],
      workspaceSelection: {
        mode: "worktree",
        branch: "feature/source",
        worktreePath: null,
      },
    };
    const target: ComposerDraft = {
      text: "",
      attachments: [],
      runtimeMode: "approval-required",
    };

    expect(
      copyComposerDraftContentState(
        { [sourceKey]: source, [targetKey]: target },
        sourceKey,
        targetKey,
      ),
    ).toEqual({
      [sourceKey]: source,
      [targetKey]: {
        ...target,
        text: source.text,
        attachments: source.attachments,
        importedShareIds: source.importedShareIds,
      },
    });
  });

  it("does not overwrite unfinished content already stored for the selected project", () => {
    const sourceKey = "new-task:environment-1:project-1";
    const targetKey = "new-task:environment-1:project-2";
    const drafts: Record<string, ComposerDraft> = {
      [sourceKey]: { text: "Source task", attachments: [] },
      [targetKey]: { text: "Target task", attachments: [] },
    };

    expect(copyComposerDraftContentState(drafts, sourceKey, targetKey)).toBe(drafts);
  });

  it("merges shared content into a project draft without duplicating retries", () => {
    const draftKey = "new-task:environment-1:project-1";
    const sharedAttachment = {
      id: "share-1:image:0",
      type: "image" as const,
      name: "Screenshot.png",
      mimeType: "image/png",
      sizeBytes: 3,
      dataUrl: "data:image/png;base64,YWJj",
      previewUri: "data:image/png;base64,YWJj",
    };
    const existing: Record<string, ComposerDraft> = {
      [draftKey]: { text: "Existing context", attachments: [] },
    };
    const content = {
      text: "Shared note",
      attachments: [sharedAttachment],
      sourceShareId: "share-1",
    };

    const merged = mergeComposerDraftContentState(existing, draftKey, content);
    expect(merged[draftKey]).toMatchObject({
      text: "Existing context\n\nShared note",
      attachments: [sharedAttachment],
      importedShareIds: ["share-1"],
    });
    expect(mergeComposerDraftContentState(merged, draftKey, content)).toBe(merged);

    const edited = {
      ...merged,
      [draftKey]: { ...merged[draftKey]!, text: "User edited the imported context" },
    };
    expect(mergeComposerDraftContentState(edited, draftKey, content)).toBe(edited);
  });

  it("preserves identical text from distinct share occurrences", () => {
    const draftKey = "new-task:environment-1:project-1";
    const first = mergeComposerDraftContentState({}, draftKey, {
      text: "Shared note",
      attachments: [],
      sourceShareId: "share-1",
    });
    const second = mergeComposerDraftContentState(first, draftKey, {
      text: "Shared note",
      attachments: [],
      sourceShareId: "share-2",
    });

    expect(second[draftKey]).toMatchObject({
      text: "Shared note\n\nShared note",
      importedShareIds: ["share-1", "share-2"],
    });
  });

  it("captures the exact pre-import draft from the same merge state", () => {
    const draftKey = "new-task:environment-1:project-1";
    const hydratedDraft: ComposerDraft = {
      text: "Persisted cold-launch content",
      attachments: [],
      runtimeMode: "approval-required",
    };
    let captured: ComposerDraft | undefined;

    const merged = mergeComposerDraftContentState(
      { [draftKey]: hydratedDraft },
      draftKey,
      {
        text: "Shared note",
        attachments: [],
        sourceShareId: "share-1",
      },
      {
        captureSnapshot: (snapshot) => {
          captured = snapshot;
        },
      },
    );

    expect(captured).toEqual(hydratedDraft);
    expect(merged[draftKey]?.text).toBe("Persisted cold-launch content\n\nShared note");
  });

  it("does not capture a rollback snapshot for a receipt-bearing retry", () => {
    const draftKey = "new-task:environment-1:project-1";
    const importedDraft: ComposerDraft = {
      text: "Existing context\n\nShared note",
      attachments: [],
      importedShareIds: ["share-1"],
    };
    let captured: ComposerDraft | undefined;
    let detectedReceipt = false;
    const current = { [draftKey]: importedDraft };

    const merged = mergeComposerDraftContentState(
      current,
      draftKey,
      {
        text: "Shared note",
        attachments: [],
        sourceShareId: "share-1",
      },
      {
        onAlreadyImported: () => {
          detectedReceipt = true;
        },
        captureSnapshot: (snapshot) => {
          captured = snapshot;
        },
      },
    );

    expect(merged).toBe(current);
    expect(detectedReceipt).toBe(true);
    expect(captured).toBeUndefined();
  });

  it("preserves existing images when shared content exceeds the draft attachment limit", () => {
    const draftKey = "new-task:environment-1:project-1";
    const image = (id: string) => ({
      id,
      type: "image" as const,
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: 3,
      dataUrl: "data:image/png;base64,YWJj",
      previewUri: "data:image/png;base64,YWJj",
    });
    const existingImage = image("existing");
    const sharedImages = Array.from({ length: 8 }, (_, index) => image(`shared-${index}`));

    const merged = mergeComposerDraftContentState(
      { [draftKey]: { text: "", attachments: [existingImage] } },
      draftKey,
      { text: "", attachments: sharedImages },
    );

    expect(merged[draftKey]?.attachments).toHaveLength(8);
    expect(merged[draftKey]?.attachments[0]).toEqual(existingImage);
    expect(merged[draftKey]?.attachments.at(-1)?.id).toBe("shared-6");
  });

  it("restores the exact draft captured before an interrupted share import", () => {
    const draftKey = "new-task:environment-1:project-1";
    const beforeImport: ComposerDraft = {
      text: "Existing context",
      attachments: [],
      runtimeMode: "approval-required",
    };
    const imported: ComposerDraft = {
      ...beforeImport,
      text: "Existing context\n\nShared note",
      importedShareIds: ["share-1"],
    };

    expect(
      restoreComposerDraftSnapshotState({ [draftKey]: imported }, draftKey, beforeImport),
    ).toEqual({ [draftKey]: beforeImport });
    expect(
      restoreComposerDraftSnapshotState({ [draftKey]: imported }, draftKey, {
        text: "",
        attachments: [],
      }),
    ).toEqual({});
  });

  it("removes only drafts owned by the selected environment", () => {
    const environmentId = EnvironmentId.make("environment-cloud");
    const retainedEnvironmentId = EnvironmentId.make("environment-local");

    expect(
      removeComposerDraftsForEnvironment(
        {
          [`${environmentId}:thread-cloud`]: DRAFT,
          [`new-task:${environmentId}:project-cloud`]: DRAFT,
          [`${retainedEnvironmentId}:thread-local`]: DRAFT,
          [`new-task:${retainedEnvironmentId}:project-local`]: DRAFT,
        },
        environmentId,
      ),
    ).toEqual({
      [`${retainedEnvironmentId}:thread-local`]: DRAFT,
      [`new-task:${retainedEnvironmentId}:project-local`]: DRAFT,
    });
  });

  it("waits for persisted drafts before copying content between projects", async () => {
    const sourceKey = "new-task:environment-1:project-1";
    const targetKey = "new-task:environment-1:project-2";
    const unrelatedKey = "environment-1:thread-1";
    const source = { text: "Current task", attachments: [] } satisfies ComposerDraft;
    const target = { text: "Persisted target", attachments: [] } satisfies ComposerDraft;
    const unrelated = { text: "Keep me", attachments: [] } satisfies ComposerDraft;

    composerDraftFileMocks.setDocument({
      schemaVersion: 1,
      drafts: {
        [targetKey]: target,
        [unrelatedKey]: unrelated,
      },
    });
    composerDraftFileMocks.blockRead();
    appAtomRegistry.set(composerDraftsAtom, { [sourceKey]: source });

    const copy = copyComposerDraftContentIfEmpty(sourceKey, targetKey);
    expect(appAtomRegistry.get(composerDraftsAtom)).toEqual({ [sourceKey]: source });

    composerDraftFileMocks.releaseRead();
    await copy;

    expect(appAtomRegistry.get(composerDraftsAtom)).toEqual({
      [sourceKey]: source,
      [targetKey]: target,
      [unrelatedKey]: unrelated,
    });
  });

  it("lands a still-debounced draft write when flushed", async () => {
    const draftKey = "environment-1:thread-1";
    setComposerDraftText(draftKey, "typed right before the restart");

    await flushComposerDrafts();

    expect(JSON.parse(composerDraftFileMocks.getDocument())).toMatchObject({
      drafts: { [draftKey]: { text: "typed right before the restart" } },
    });
  });

  it("propagates a flush write failure instead of resolving as saved", async () => {
    const draftKey = "environment-1:thread-1";
    setComposerDraftText(draftKey, "unsaved");
    composerDraftFileMocks.setWriteError(new Error("storage unavailable"));

    try {
      await expect(flushComposerDrafts()).rejects.toBeInstanceOf(ComposerDraftPersistenceError);
    } finally {
      composerDraftFileMocks.setWriteError(null);
    }
  });
});

it("preserves edits, local bytes and later attachments after background upload", async () => {
  const key = "one:fork:thread";
  const photo = {
    id: "image",
    type: "image" as const,
    name: "file.png",
    mimeType: "image/png",
    sizeBytes: 3,
    dataUrl: "data:image/png;base64,YWJj",
  };
  const uploaded = {
    ...photo,
    uploadEnvironmentId: EnvironmentId.make("one"),
    uploadedAttachmentId: "pending-photo",
  };
  appendComposerDraftAttachments(key, [photo]);
  setComposerDraftText(key, "new text");
  const other = { ...photo, id: "other" };
  appendComposerDraftAttachments(key, [other]);
  expect(setComposerDraftAttachmentUpload(key, uploaded)).toBe(true);
  expect(setComposerDraftAttachmentUpload(key, uploaded)).toBe(false);
  expect(setComposerDraftAttachmentUpload(key, { ...uploaded, id: "missing" })).toBe(false);
  await flushComposerDrafts();
  expect(
    decodePersistedComposerDrafts(JSON.parse(composerDraftFileMocks.getDocument()))[key],
  ).toMatchObject({ text: "new text", attachments: [uploaded, other] });
});

it("archives relay work before removal and restores only its owner without replaying a delivered turn", async () => {
  const environmentId = EnvironmentId.make("relay:one");
  const key = environmentId + ":fork:thread";
  const queued = {
    environmentId,
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("queued"),
    commandId: CommandId.make("command"),
    text: "send",
    attachments: [],
    createdAt: "2026-12-24T00:00:00.000Z",
  };
  const load = vi.spyOn(threadOutboxManager, "load").mockResolvedValue(true);
  try {
    appAtomRegistry.set(composerDraftsAtom, { [key]: DRAFT, "direct:thread": DRAFT });
    appAtomRegistry.set(threadOutboxManager.queuedMessagesByThreadKeyAtom, { [key]: [queued] });
    await archiveCloudComposerDrafts("one", new Set([environmentId]));
    expect(appAtomRegistry.get(composerDraftsAtom)).toEqual({ "direct:thread": DRAFT });
    const saved = decodePersistedComposerState(JSON.parse(composerDraftFileMocks.getDocument()));
    expect(saved.cloudDrafts.signedOut.one?.queuedMessages).toHaveLength(1);
    appAtomRegistry.set(threadOutboxManager.queuedMessagesByThreadKeyAtom, {});
    appAtomRegistry.set(composerCloudDraftsAtom, saved.cloudDrafts);
    await restoreCloudComposerDrafts("two");
    expect(appAtomRegistry.get(composerDraftsAtom)[key]).toBeUndefined();
    await removeDeliveredCloudQueuedMessage({ ...queued, text: "earlier" });
    expect(appAtomRegistry.get(composerCloudDraftsAtom).signedOut.one?.queuedMessages).toHaveLength(
      1,
    );
    await removeDeliveredCloudQueuedMessage(queued);
    await restoreCloudComposerDrafts("one");
    expect(appAtomRegistry.get(composerDraftsAtom)[key]).toEqual(DRAFT);
    expect(appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)).toEqual({});
  } finally {
    load.mockRestore();
  }
});

it("retries sign-out after a failed archive write without losing the original owner", async () => {
  const environmentId = EnvironmentId.make("relay:retry");
  const key = environmentId + ":chat";
  const load = vi.spyOn(threadOutboxManager, "load").mockResolvedValue(true);
  try {
    appAtomRegistry.set(composerDraftsAtom, { [key]: DRAFT });
    composerDraftFileMocks.setWriteError(new Error("storage unavailable"));
    await expect(archiveCloudComposerDrafts("one", new Set([environmentId]))).rejects.toThrow(
      "operation write failed",
    );
    composerDraftFileMocks.setWriteError(null);
    await archiveCloudComposerDrafts(null, new Set([environmentId]));
    const saved = decodePersistedComposerState(JSON.parse(composerDraftFileMocks.getDocument()));
    expect(saved.cloudDrafts.signedOut.one?.drafts[key]).toEqual(DRAFT);
    await restoreCloudComposerDrafts("two");
    expect(appAtomRegistry.get(composerDraftsAtom)[key]).toBeUndefined();
    await restoreCloudComposerDrafts("one");
    expect(appAtomRegistry.get(composerDraftsAtom)[key]).toEqual(DRAFT);
  } finally {
    composerDraftFileMocks.setWriteError(null);
    load.mockRestore();
  }
});
