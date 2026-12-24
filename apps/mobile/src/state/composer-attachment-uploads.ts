import { useMemo } from "react";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@notcodex/contracts";
import {
  ATTACHMENT_UPLOADS_PER_ENVIRONMENT,
  attachmentUploadError,
  createAttachmentUploadRegistry,
} from "@notcodex/client-runtime/state/attachment-uploads";
import { verifyPersistedAttachmentUpload } from "@notcodex/client-runtime/state/attachments";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/unstable/reactivity";
import { installSharedAttachmentUpload, uploadComposerAttachment } from "../lib/attachmentUpload";
import type { DraftComposerAttachment } from "../lib/composerImages";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
  composerAttachmentUploadKey,
  composerDraftEnvironmentId,
  canUploadComposerAttachment,
  type ComposerAttachmentUploadState,
  type ComposerAttachmentUploadRequest,
} from "../lib/composerAttachmentUploadQueue";
import { appAtomRegistry } from "./atom-registry";
import { assetEnvironment } from "./assets";
import { environmentPresentations } from "./presentation";
import { isPreparingQueuedMessage } from "./prepare-queued-message";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession } from "./session";
import {
  flattenQueuedThreadMessages,
  threadOutboxManager,
  updateThreadOutboxMessage,
  threadOutboxRevision,
  type QueuedThreadMessage,
} from "./thread-outbox";
import { editingQueuedMessageIdsAtom } from "./use-thread-outbox";
import {
  type ComposerDraft,
  composerDraftsAtom,
  ensureComposerDraftsLoaded,
  flushComposerDrafts,
  retainUploadingFile,
  setComposerDraftAttachmentUpload,
  scheduleUnusedComposerAttachmentCleanup,
} from "./use-composer-drafts";

export const composerAttachmentUploadsAtom = Atom.make<
  Readonly<Record<string, ComposerAttachmentUploadState>>
>({}).pipe(Atom.keepAlive);
const uploadStateAtom = Atom.family((key: string) =>
  Atom.map(composerAttachmentUploadsAtom, (states) => states[key]),
);
let uploadQueue: ReturnType<typeof createComposerUploadRegistry> | null = null;

export function useComposerAttachmentUploadState(
  environmentId: EnvironmentId | undefined,
  attachmentId: string,
) {
  return useAtomValue(
    uploadStateAtom(environmentId ? composerAttachmentUploadKey(environmentId, attachmentId) : ""),
  );
}

export function retryComposerAttachmentUpload(environmentId: EnvironmentId, attachmentId: string) {
  if (!canOperate(appAtomRegistry.get(environmentSession.sessionStateValueAtom(environmentId))))
    return;
  uploadQueue?.retry(composerAttachmentUploadKey(environmentId, attachmentId));
}

export function composerAttachmentUploadRequests(input: {
  readonly drafts: Readonly<Record<string, Pick<ComposerDraft, "attachments">>>;
  readonly queuedMessagesByThreadKey: Parameters<typeof flattenQueuedThreadMessages>[0];
  /** An edited message's attachments upload through its editor draft. */
  readonly editingQueuedMessageIds: Readonly<Record<string, true>>;
  /** Every environment the client knows, so a draft key never resolves to a shorter connected prefix. */
  readonly knownEnvironmentIds: Iterable<EnvironmentId>;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  /** Their running uploads go on. */
  readonly disconnectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly operableEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly serverConfigs: ReadonlyMap<
    EnvironmentId,
    Parameters<typeof canUploadComposerAttachment>[1]
  >;
}): ReadonlyArray<ComposerAttachmentUploadRequest> {
  const queued = flattenQueuedThreadMessages(input.queuedMessagesByThreadKey);
  const uploadable = (
    environmentId: EnvironmentId | null,
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ): ReadonlyArray<ComposerAttachmentUploadRequest> =>
    environmentId === null
      ? []
      : attachments
          .filter(
            (attachment) =>
              input.disconnectedEnvironmentIds.has(environmentId) ||
              (input.connectedEnvironmentIds.has(environmentId) &&
                input.operableEnvironmentIds.has(environmentId) &&
                canUploadComposerAttachment(attachment, input.serverConfigs.get(environmentId))),
          )
          .map((attachment) => ({ environmentId, attachment }));
  return [
    ...Object.entries(input.drafts).flatMap(([key, draft]) =>
      uploadable(
        composerDraftEnvironmentId(key, input.knownEnvironmentIds, queued),
        draft.attachments,
      ),
    ),
    // Sending mid-upload hands the attachment to the outbox; requesting it here keeps that
    // upload running instead of aborting it for the outbox to start over.
    ...queued.flatMap((message) =>
      input.editingQueuedMessageIds[message.messageId]
        ? []
        : uploadable(
            message.environmentId,
            message.attachments.filter(
              (attachment) =>
                attachment.uploadedAttachmentId === undefined ||
                attachment.uploadEnvironmentId !== message.environmentId,
            ),
          ),
    ),
  ];
}

function withUploadedAttachment(
  message: QueuedThreadMessage,
  uploaded: DraftComposerAttachment,
): QueuedThreadMessage | null {
  const awaiting = (attachment: DraftComposerAttachment) =>
    attachment.id === uploaded.id &&
    (attachment.uploadedAttachmentId === undefined ||
      attachment.uploadEnvironmentId !== message.environmentId);
  if (!message.attachments.some(awaiting)) return null;
  return {
    ...message,
    attachments: message.attachments.map((attachment) =>
      awaiting(attachment) ? uploaded : attachment,
    ),
  };
}

function canOperate(
  session: {
    readonly authenticated: boolean;
    readonly scopes?: readonly string[] | undefined;
  } | null,
) {
  return (
    !!session?.authenticated && Boolean(session.scopes?.includes(AuthOrchestrationOperateScope))
  );
}

// Text edits keep the same attachment arrays. Do not resync transfers on every keystroke.
type UploadSources = Record<string, Pick<ComposerDraft, "attachments">>;
const draftUploadSourcesAtom = Atom.make((get): UploadSources => {
  const previous = Option.getOrUndefined(get.self<UploadSources>());
  const entries = Object.entries(get(composerDraftsAtom)).filter(
    ([, draft]) => draft.attachments.length > 0,
  );
  if (
    previous &&
    entries.length === Object.keys(previous).length &&
    entries.every(([key, draft]) => draft.attachments === previous[key]?.attachments)
  )
    return previous;
  return Object.fromEntries(entries.map(([key, { attachments }]) => [key, { attachments }]));
});

const composerAttachmentUploadRequestsAtom = Atom.make((get) => {
  const drafts = get(draftUploadSourcesAtom);
  const queuedMessagesByThreadKey = get(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  const disconnected = new Set<EnvironmentId>();
  if (!Object.keys(drafts).length && !Object.keys(queuedMessagesByThreadKey).length)
    return { requests: [], disconnected };
  const environments = get(environmentPresentations.presentationsAtom);
  const connected = new Set<EnvironmentId>();
  const operable = new Set<EnvironmentId>();
  for (const [environmentId, { connection }] of environments) {
    if (connection.phase === "connected") {
      connected.add(environmentId);
      if (canOperate(get(environmentSession.sessionStateValueAtom(environmentId))))
        operable.add(environmentId);
    } else if (connection.phase !== "available") disconnected.add(environmentId);
  }
  const requests = composerAttachmentUploadRequests({
    drafts,
    queuedMessagesByThreadKey,
    editingQueuedMessageIds: get(editingQueuedMessageIdsAtom),
    knownEnvironmentIds: [...environments.keys()],
    connectedEnvironmentIds: connected,
    disconnectedEnvironmentIds: disconnected,
    operableEnvironmentIds: operable,
    serverConfigs: get(environmentServerConfigsAtom),
  });
  return { requests, disconnected };
});

async function saveUpload(
  { environmentId, attachment }: ComposerAttachmentUploadRequest,
  uploadedAttachmentId: string,
) {
  const uploaded = { ...attachment, uploadEnvironmentId: environmentId, uploadedAttachmentId };
  const queued = flattenQueuedThreadMessages(
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  );
  const environments = [...appAtomRegistry.get(environmentPresentations.presentationsAtom).keys()];
  let changed = false;
  for (const [key, draft] of Object.entries(appAtomRegistry.get(composerDraftsAtom))) {
    if (
      composerDraftEnvironmentId(key, environments, queued) !== environmentId ||
      !draft.attachments.some((item) => item.id === attachment.id)
    )
      continue;
    changed = setComposerDraftAttachmentUpload(key, uploaded) || changed;
  }
  for (const message of queued) {
    if (
      message.environmentId !== environmentId ||
      isPreparingQueuedMessage(message.messageId) ||
      appAtomRegistry.get(editingQueuedMessageIdsAtom)[message.messageId]
    )
      continue;
    const next = withUploadedAttachment(message, uploaded);
    if (!next) continue;
    // Updating a different message may have yielded to an edit. Never stamp an obsolete payload.
    const current = flattenQueuedThreadMessages(
      appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
    );
    if (!current.includes(message)) continue;
    await updateThreadOutboxMessage(next, threadOutboxRevision(message.messageId));
  }
  if (changed)
    await flushComposerDrafts().catch((error) =>
      console.warn("[composer-attachments] draft save failed", error),
    );
}

const createComposerUploadRegistry = () =>
  createAttachmentUploadRegistry<ComposerAttachmentUploadRequest>({
    key: (request) => composerAttachmentUploadKey(request.environmentId, request.attachment.id),
    environmentId: (request) => request.environmentId,
    concurrencyPerEnvironment: ATTACHMENT_UPLOADS_PER_ENVIRONMENT,
    address: ({ environmentId }) =>
      Option.getOrUndefined(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
      )?.httpBaseUrl,
    onChange: (states) => appAtomRegistry.set(composerAttachmentUploadsAtom, states),
    upload: ({ environmentId, attachment }, report) =>
      Effect.tryPromise({
        try: async (signal) => {
          const release = retainUploadingFile(attachment);
          try {
            const id = await uploadComposerAttachment(environmentId, attachment, signal, report);
            if (signal.aborted)
              scheduleUnusedComposerAttachmentCleanup([
                { ...attachment, uploadedAttachmentId: id, uploadEnvironmentId: environmentId },
              ]);
            return id;
          } finally {
            release();
          }
        },
        catch: attachmentUploadError,
      }),
    onUploaded: (request, id) =>
      Effect.tryPromise({ try: () => saveUpload(request, id), catch: attachmentUploadError }),
  });

export function installComposerAttachmentUploads() {
  ensureComposerDraftsLoaded();
  const queue = createComposerUploadRegistry();
  uploadQueue = queue;
  const unsubscribe = appAtomRegistry.subscribe(
    composerAttachmentUploadRequestsAtom,
    ({ requests, disconnected }) => queue.sync(requests, disconnected),
    { immediate: true },
  );
  const uninstall = installSharedAttachmentUpload(async (environmentId, attachment) => {
    const request = { environmentId, attachment };
    const key = composerAttachmentUploadKey(environmentId, attachment.id);
    const finished = queue.status(key)?.status === "ready";
    const id = await Effect.runPromise(queue.upload(request));
    if (!finished) return id;
    const verification = await verifyPersistedAttachmentUpload({
      registry: appAtomRegistry,
      createAssetUrl: assetEnvironment.createUrl,
      environmentId,
      attachmentId: id,
    });
    if (verification.status === "verified") return id;
    if (verification.status === "failed") throw verification.error;
    queue.restart(key);
    return Effect.runPromise(queue.upload(request));
  });
  return () => {
    unsubscribe();
    uninstall();
    queue.dispose();
    if (uploadQueue === queue) uploadQueue = null;
  };
}

// Subscribe the submit button to transitions, not to every progress notification.
export function useComposerUploadDisposition(
  environmentId: EnvironmentId | undefined,
  attachments: ReadonlyArray<DraftComposerAttachment>,
  serverConfig: Parameters<typeof canUploadComposerAttachment>[1],
  connected: boolean,
) {
  const disposition = useMemo(
    () =>
      Atom.make((get) => {
        if (!environmentId || !connected || !attachments.length || !serverConfig)
          return "ready" as const;
        const input = {
          environmentId,
          attachments,
          serverConfig,
          connected,
          states: get(composerAttachmentUploadsAtom),
        };
        if (composerAttachmentUploadBlockReason(input)) return "failed" as const;
        return composerAttachmentsStillUploading(input)
          ? ("uploading" as const)
          : ("ready" as const);
      }),
    [environmentId, attachments, serverConfig, connected],
  );
  return useAtomValue(disposition);
}
