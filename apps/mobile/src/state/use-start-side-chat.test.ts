import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationThreadShell,
} from "@notcodex/contracts";
import type { ComposerDraft } from "./use-composer-drafts";

const fixture = vi.hoisted(() => ({
  values: new Map<string, string>(),
  arms: new Map<string, symbol>(),
  draft: undefined as ComposerDraft | undefined,
  child: undefined as OrchestrationThreadShell | undefined,
  create: vi.fn(),
  enqueue: vi.fn(),
  config: vi.fn(),
  parent: vi.fn(),
  detail: vi.fn(),
  deliver: vi.fn(),
  runtime: vi.fn(),
  interaction: vi.fn(),
  upload: vi.fn(),
  release: vi.fn(),
  flush: vi.fn(),
  forget: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useRef: (current: unknown) => ({ current }),
  useEffect: () => undefined,
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => fixture.values.get(key) ?? null,
    setItemSync: (key: string, value: string) => fixture.values.set(key, value),
    removeItemSync: (key: string) => fixture.values.delete(key),
  },
}));
vi.mock("../lib/uuid", () => ({ uuidv4: () => crypto.randomUUID() }));
vi.mock("react-native", () => ({
  Alert: {
    alert: (_title: string, _message: string, buttons?: { onPress: () => void }[]) =>
      buttons?.[fixture.forget() ? 1 : 0]?.onPress(),
  },
}));
vi.mock("./threads", () => ({
  environmentThreadShells: { threadShellAtom: () => "shell" },
  threadEnvironment: {
    createSideChat: fixture.create,
    deliverSideChatTurn: fixture.deliver,
    setRuntimeMode: fixture.runtime,
    setInteractionMode: fixture.interaction,
  },
}));
vi.mock("./use-atom-command", () => ({ useAtomCommand: (cmd: unknown) => cmd }));
vi.mock("./atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) =>
      atom === "shell"
        ? fixture.child
        : atom === "drafts"
          ? { "env:parent": fixture.draft }
          : fixture.arms,
    set: (_atom: unknown, arms: Map<string, symbol>) => {
      fixture.arms = arms;
    },
  },
}));
vi.mock("./thread-outbox", async () => ({
  enqueueThreadOutboxMessage: fixture.enqueue,
  mobileMessageDispatchSource: (await import("./thread-outbox-model")).mobileMessageDispatchSource,
}));
vi.mock("./use-composer-drafts", () => ({
  composerDraftsAtom: "drafts",
  sameDraftAttachmentIds: (a: ComposerDraft["attachments"], b: ComposerDraft["attachments"]) =>
    a.length === b.length && a.every((item, index) => item.id === b[index]?.id),
  getComposerDraftSnapshot: () => fixture.draft,
  flushComposerDrafts: fixture.flush,
  clearComposerDraftContent: () => {
    fixture.draft = undefined;
  },
  replaceComposerDraftAttachments: (_key: string, attachments: ComposerDraft["attachments"]) => {
    fixture.draft = { ...fixture.draft!, attachments };
  },
}));
vi.mock("../lib/attachmentUpload", () => ({
  validateDraftFileAttachments: () => null,
  prepareTurnAttachments: fixture.upload,
  releasePendingAttachmentUploads: fixture.release,
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "drafts" ? { "env:parent": fixture.draft } : fixture.arms,
}));
vi.mock("./use-thread-selection", () => ({
  useThreadSelection: () => ({ selectedThread: fixture.parent() }),
}));
vi.mock("./use-thread-detail", () => ({ useSelectedThreadDetail: fixture.detail }));
vi.mock("./use-remote-environment-registry", () => ({ setPendingConnectionError: vi.fn() }));
vi.mock("./use-thread-outbox", () => ({ useThreadOutboxMessages: () => ({}) }));
vi.mock("./entities", () => ({ useEnvironmentServerConfig: fixture.config }));
vi.mock("../lib/composerImages", () => ({}));
vi.mock("../lib/threadActivity", () => ({ buildThreadFeed: () => [] }));

const parent = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("parent") };
const source = {
  id: parent.threadId,
  runtimeMode: "approval-required",
  interactionMode: "default",
} as OrchestrationThreadShell;
const command = {
  text: "private question",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "sonnet" },
  messageDispatch: true,
};
const success = { _tag: "Success", value: true };
async function start() {
  const { useStartSideChat } = await import("./use-start-side-chat");
  return useStartSideChat();
}
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fixture.detail.mockReturnValue(null);
  fixture.values.clear();
  fixture.arms.clear();
  fixture.draft = { text: "/side private question", attachments: [] };
  fixture.parent.mockReturnValue({
    ...source,
    environmentId: parent.environmentId,
    modelSelection: command.modelSelection,
  });
  fixture.config.mockReturnValue({
    environment: {
      capabilities: { sideChats: true, messageDispatch: true, queueAfterActive: true },
    },
    providers: [],
  });
  fixture.create.mockImplementation(({ input }) => {
    fixture.child = {
      ...source,
      id: input.threadId,
      sideChatOf: { threadId: parent.threadId },
    } as OrchestrationThreadShell;
    return success;
  });
  fixture.deliver.mockResolvedValue(success);
  fixture.runtime.mockResolvedValue(success);
  fixture.interaction.mockResolvedValue(success);
  fixture.upload.mockResolvedValue({ status: "ready", attachments: [] });
  fixture.release.mockResolvedValue(undefined);
});

describe("mobile compact before send", () => {
  it.each([
    "compact",
    "plain",
    "queued",
    "handoff",
    "approval",
    "older server",
    "warm",
    "slash",
    "fresh",
    "changed draft",
    "edited during save",
    "failed write",
  ] as const)("keeps the user's send choice (%s)", async (variant) => {
    const { useThreadComposerState } = await import("./use-thread-composer-state");
    const thread = {
      ...fixture.parent(),
      latestTurn: { state: "completed", turnId: "done" },
      session: { providerName: "claudeAgent", providerInstanceId: "claudeAgent", status: "ready" },
      messages: [{ role: "user", text: "Earlier message" }],
      activities: [
        {
          kind: "context-window.updated",
          turnId: "done",
          payload: { usedTokens: 120000, promptCacheTtlMs: 300000 },
          createdAt: variant === "warm" ? "2099-01-01T00:00:00.000Z" : "2020-01-01T00:00:00.000Z",
        },
      ],
      ...(variant === "queued" ? { waitingRuns: [{}] } : {}),
      ...(variant === "handoff" ? { providerSwitchTarget: "codex" } : {}),
      ...(variant === "approval" ? { hasPendingApprovals: true } : {}),
    };
    fixture.parent.mockReturnValue(thread);
    fixture.detail.mockReturnValue(thread);
    fixture.config.mockReturnValue({
      environment: {
        capabilities: {
          messageDispatch: true,
          queueAfterActive: true,
          compactBeforeSend: variant !== "older server",
        },
      },
      providers: [
        {
          driver: "claudeAgent",
          instanceId: "claudeAgent",
          enabled: true,
          installed: true,
          slashCommands: [{ name: "compact" }],
        },
      ],
    });
    fixture.draft = { text: variant === "slash" ? "/compact" : "continue", attachments: [] };
    if (variant === "fresh") fixture.arms.set("env:parent", Symbol());
    const composer = useThreadComposerState(vi.fn());
    const offered = [
      "plain",
      "compact",
      "failed write",
      "changed draft",
      "edited during save",
    ].includes(variant);
    expect(composer.compactBeforeSendTokens).toBe(offered ? 120000 : undefined);
    if (variant === "changed draft") fixture.draft = { text: "/clear", attachments: [] };
    if (variant === "edited during save")
      fixture.enqueue.mockImplementationOnce(() => {
        fixture.draft = { text: "next message", attachments: [] };
      });
    if (variant === "failed write") fixture.enqueue.mockRejectedValueOnce(new Error("disk full"));
    const id = await composer.onSendMessage(
      variant === "plain" ? undefined : "compact_before_send",
    );
    if (variant === "edited during save") {
      expect(id).not.toBeNull();
      expect(fixture.draft?.text).toBe("next message");
      return;
    }
    if (variant === "plain" || variant === "compact") {
      expect(id).not.toBeNull();
      expect(fixture.enqueue).toHaveBeenCalledTimes(1);
      const entry = fixture.enqueue.mock.calls[0]![0];
      expect(entry.text).toBe("continue");
      if (variant === "compact")
        expect(entry).toMatchObject({
          queueAfterActive: true,
          compactBeforeSend: "done",
          messageDispatchSource: "mobile",
        });
      else expect(entry).not.toHaveProperty("compactBeforeSend");
      expect(fixture.draft).toBeUndefined();
    } else {
      expect(id).toBeNull();
      expect(fixture.draft).toBeDefined();
      if (variant !== "failed write") expect(fixture.enqueue).not.toHaveBeenCalled();
    }
  });
});

describe("mobile side chats", () => {
  it("arms a fresh context without sending and preserves the intent after a storage failure", async () => {
    const { useThreadComposerState } = await import("./use-thread-composer-state");
    fixture.config.mockReturnValue({
      environment: { capabilities: { messageDispatch: true, freshContext: true } },
      providers: [],
    });
    fixture.draft = { text: " /clear ", attachments: [] };
    await useThreadComposerState(vi.fn()).onSendMessage();
    expect(fixture.enqueue).not.toHaveBeenCalled();
    expect(fixture.arms.size).toBe(1);
    fixture.draft = { text: "new question", attachments: [] };
    fixture.enqueue.mockRejectedValueOnce(new Error("write failed"));
    await useThreadComposerState(vi.fn()).onSendMessage();
    expect(fixture.arms.size).toBe(1);
    await useThreadComposerState(vi.fn()).onSendMessage();
    expect(fixture.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "new question", freshContext: true }),
    );
    expect(fixture.arms.size).toBe(0);
  });

  it("reuses a pending fork after restart if the upload failed before dispatch", async () => {
    fixture.upload.mockRejectedValueOnce(new Error("no connection"));
    await expect((await start())(parent, source, command)).rejects.toThrow("no connection");
    expect(fixture.deliver).not.toHaveBeenCalled();
    vi.resetModules();
    await (
      await start()
    )(parent, source, command);
    expect(fixture.create.mock.calls[1]![0]).toEqual(fixture.create.mock.calls[0]![0]);
    expect(fixture.deliver).toHaveBeenCalledTimes(1);
    expect(fixture.values.size).toBe(0);
  });

  it("retains the draft if the device cannot save the pending marker", async () => {
    const set = vi.spyOn(fixture.values, "set").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    try {
      await expect((await start())(parent, source, command)).rejects.toThrow("disk full");
      expect(fixture.create).not.toHaveBeenCalled();
      expect(fixture.deliver).not.toHaveBeenCalled();
      expect(fixture.draft?.text).toBe("/side private question");
    } finally {
      set.mockRestore();
    }
  });

  it("does not change another client's permissions on a recovered fork", async () => {
    fixture.upload.mockRejectedValueOnce(new Error("offline"));
    await expect((await start())(parent, source, command)).rejects.toThrow("offline");
    vi.resetModules();
    fixture.create.mockImplementationOnce(() => {
      fixture.child = { ...fixture.child!, runtimeMode: "full-access" };
      return success;
    });
    await expect((await start())(parent, source, command)).rejects.toThrow(/settings changed/);
    expect(fixture.runtime).not.toHaveBeenCalled();
    expect(fixture.deliver).not.toHaveBeenCalled();
    expect(fixture.draft?.text).toBe("/side private question");
  });

  it("confirms after restart without a second fork, upload or send", async () => {
    fixture.deliver.mockResolvedValueOnce({ _tag: "Success", value: false });
    const send = await start();
    await expect(send(parent, source, command)).rejects.toThrow(/confirm delivery/);
    const sent = fixture.deliver.mock.calls[0]![0].input;
    expect(sent.type).toBe("send");
    expect(sent.turn.message).toMatchObject({ text: command.text, role: "user" });
    expect(sent.turn.messageDispatchSource).toBe("mobile");
    expect(fixture.draft?.text).toBe("/side private question");
    expect(JSON.stringify([...fixture.values])).not.toContain("private question");
    vi.resetModules();
    const retry = await start();
    const result = await retry(parent, source, {
      ...command,
      modelSelection: { ...command.modelSelection, model: "other" },
    });
    expect(result.threadId).toBe(sent.threadId);
    expect(fixture.deliver.mock.calls[1]![0].input).toEqual({
      type: "confirm",
      threadId: sent.threadId,
      messageId: sent.turn.message.messageId,
    });
    expect(fixture.create).toHaveBeenCalledTimes(1);
    expect(fixture.upload).toHaveBeenCalledTimes(1);
    expect(fixture.values.size).toBe(0);
    expect(fixture.draft).toBeUndefined();
  });

  it("preserves edits made during a send and leaves parent drafts alone for an empty chat", async () => {
    const send = await start();
    const draft = fixture.draft;
    await send(parent, source);
    expect(fixture.draft).toBe(draft);
    expect(fixture.deliver).not.toHaveBeenCalled();
    fixture.deliver.mockImplementation(() => {
      fixture.draft = { text: "newer text", attachments: [] };
      return success;
    });
    await send(parent, source, command);
    expect(fixture.draft?.text).toBe("newer text");
  });

  it("keeps an inconclusive send until the user explicitly forgets it", async () => {
    fixture.deliver.mockResolvedValue({ _tag: "Success", value: false });
    const send = await start();
    await expect(send(parent, source, command)).rejects.toThrow(/confirm delivery/);
    await expect(send(parent, source, command)).rejects.toThrow(/confirm delivery/);
    expect(fixture.values.size).toBe(1);
    fixture.forget.mockReturnValue(true);
    await expect(send(parent, source, command)).rejects.toThrow(/forgotten/);
    expect(fixture.values.size).toBe(0);
    expect(fixture.draft?.text).toBe("/side private question");
    expect(fixture.deliver.mock.calls.map(([call]) => call.input.type)).toEqual([
      "send",
      "confirm",
      "confirm",
    ]);
  });

  it("applies pending settings to the child and sends attachment references in order", async () => {
    const file = {
      id: "local",
      type: "file" as const,
      fileUri: "file:///local",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 12,
    };
    fixture.draft = {
      text: "/btw private question",
      runtimeMode: "full-access",
      interactionMode: "plan",
      attachments: [file],
    };
    fixture.upload.mockImplementation(async ({ persistUploadedReferences }) => {
      await persistUploadedReferences([
        { ...file, uploadedAttachmentId: "asset", uploadEnvironmentId: "env" },
      ]);
      return {
        status: "ready",
        attachments: [
          { type: "file", id: "asset", name: "notes.txt", mimeType: "text/plain", sizeBytes: 12 },
        ],
      };
    });
    const { threadId } = await (await start())(parent, source, command);
    expect(threadId).not.toBe(parent.threadId);
    expect(fixture.runtime).toHaveBeenCalledWith({
      environmentId: "env",
      input: { threadId, runtimeMode: "full-access" },
    });
    expect(fixture.interaction).toHaveBeenCalledWith({
      environmentId: "env",
      input: { threadId, interactionMode: "plan" },
    });
    expect(fixture.deliver.mock.calls[0]![0].input.turn.message.attachments).toMatchObject([
      { type: "file", id: "asset" },
    ]);
    expect(fixture.draft).toBeUndefined();
    // Only draft cleanup can check whether another send still owns this asset.
    expect(fixture.release).not.toHaveBeenCalled();
  });
});

describe("mobile side chat routing", () => {
  it.each(["/side", "/btw"])(
    "routes %s away from a busy parent without steering or restarting it",
    async (slash) => {
      fixture.draft = { text: slash + " private question", attachments: [] };
      fixture.parent.mockReturnValue({
        ...fixture.parent(),
        session: { status: "running", activeTurnId: "active" },
      });
      const { useThreadComposerState } = await import("./use-thread-composer-state");
      const open = vi.fn();
      const composer = useThreadComposerState(open);
      expect(await composer.onSendMessage("restart_active")).toBeNull();
      expect(fixture.enqueue).not.toHaveBeenCalled();
      const child = fixture.create.mock.calls[0]![0].input.threadId;
      expect(fixture.deliver.mock.calls[0]![0].input).toMatchObject({
        type: "send",
        threadId: child,
        turn: { message: { text: "private question" } },
      });
      expect(open).toHaveBeenCalledWith(parent.environmentId, child, "private question");
    },
  );
  it("keeps ordinary messages and advertised provider commands on the parent outbox", async () => {
    const { useThreadComposerState } = await import("./use-thread-composer-state");
    for (const text of ["ordinary message", "/btw provider command"]) {
      fixture.draft = { text, attachments: [] };
      fixture.config.mockReturnValue({
        environment: { capabilities: { sideChats: false } },
        providers: [{ instanceId: "claudeAgent", slashCommands: [{ name: "btw" }] }],
      });
      const composer = useThreadComposerState(vi.fn());
      expect(await composer.onSendMessage()).not.toBeNull();
      expect(fixture.enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ text, threadId: "parent" }),
      );
    }
    expect(fixture.create).not.toHaveBeenCalled();
  });
  it("leaves an empty, unsupported or nested command in its draft", async () => {
    const { useThreadComposerState } = await import("./use-thread-composer-state");
    fixture.draft = { text: "/side", attachments: [] };
    await useThreadComposerState(vi.fn()).onSendMessage();
    fixture.draft = { text: "/side private question", attachments: [] };
    fixture.parent.mockReturnValueOnce({ ...fixture.parent(), sideChatOf: { threadId: "other" } });
    await useThreadComposerState(vi.fn()).onSendMessage();
    fixture.config.mockReturnValue(null);
    await useThreadComposerState(vi.fn()).onSendMessage();
    expect(fixture.draft?.text).toBe("/side private question");
    expect(fixture.enqueue).not.toHaveBeenCalled();
    expect(fixture.create).not.toHaveBeenCalled();
  });
});
