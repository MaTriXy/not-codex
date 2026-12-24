import { prepareTurnAttachments, validateDraftFileAttachments } from "../../lib/attachmentUpload";
import {
  getComposerDraftSnapshot,
  sameDraftAttachmentIds,
  replaceComposerDraftAttachments,
  flushComposerDrafts,
} from "../../state/use-composer-drafts";
import { useCallback } from "react";

import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import { EnvironmentProject } from "@notcodex/client-runtime/state/shell";
import { mapAtomCommandResult } from "@notcodex/client-runtime/state/runtime";
import {
  ThreadId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";

import { useServerConfigs } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import type { DraftComposerAttachment } from "../../lib/composerImages";
import { makeTurnCommandMetadata, type TurnCommandMetadata } from "../../lib/commandMetadata";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { useAtomCommand } from "../../state/use-atom-command";
import { setPendingConnectionError } from "../../state/use-remote-environment-registry";
import { validateProjectThreadCreation } from "./projectThreadCreationValidation";

export function useCreateProjectThread() {
  const serverConfigs = useServerConfigs();
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });

  return useCallback(
    async (input: {
      readonly project: EnvironmentProject;
      readonly modelSelection: ModelSelection;
      readonly envMode: "local" | "worktree";
      readonly branch: string | null;
      readonly worktreePath: string | null;
      readonly startFromOrigin?: boolean;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
      readonly initialMessageText: string;
      readonly draftKey: string;
      readonly initialAttachments: ReadonlyArray<DraftComposerAttachment>;
      /** Reuse identifiers from a queued pending task instead of minting new ones. */
      readonly turnMetadata?: TurnCommandMetadata;
    }) => {
      const metadata = input.turnMetadata ?? makeTurnCommandMetadata();
      const threadId = ThreadId.make(metadata.threadId);
      const initialMessageText = input.initialMessageText.trim();

      const validationError = validateProjectThreadCreation({
        environmentId: input.project.environmentId,
        projectId: input.project.id,
        environmentMode: input.envMode,
        branch: input.branch,
        initialMessageText,
      });
      if (validationError !== null) {
        setPendingConnectionError(validationError.message);
        return AsyncResult.failure(Cause.fail(validationError));
      }

      const environmentId = input.project.environmentId;
      const serverConfig = serverConfigs.get(environmentId) ?? null;
      const capabilities = serverConfig?.environment.capabilities;
      let prepared;
      try {
        const reason = validateDraftFileAttachments({
          attachments: input.initialAttachments,
          serverConfig,
        });
        if (reason) throw new Error(reason);
        prepared = await prepareTurnAttachments({
          supportsImageUploads: capabilities?.attachmentUploads === true,
          environmentId,
          attachments: input.initialAttachments,
          persistUploadedReferences: async (attachments) => {
            if (
              !sameDraftAttachmentIds(
                getComposerDraftSnapshot(input.draftKey).attachments,
                input.initialAttachments,
              )
            )
              return "abandon";
            replaceComposerDraftAttachments(input.draftKey, attachments);
            await flushComposerDrafts();
            return "persisted";
          },
        });
        if (
          prepared.status === "abandoned" ||
          !sameDraftAttachmentIds(
            getComposerDraftSnapshot(input.draftKey).attachments,
            prepared.draftAttachments,
          )
        )
          throw new Error("Attachments changed. Check the draft before sending.");
      } catch (error) {
        const failure = error instanceof Error ? error : new Error("Could not upload attachments.");
        setPendingConnectionError(failure.message);
        return AsyncResult.failure(Cause.fail(failure));
      }
      const result = await startTurn({
        environmentId: input.project.environmentId,
        input: buildProjectThreadStartTurnInput({
          projectId: input.project.id,
          deferredWorktreeLaunch: capabilities?.deferredWorktreeLaunch,
          deferredExistingWorktreeLaunch: capabilities?.deferredExistingWorktreeLaunch,
          deferredRootLaunch: capabilities?.deferredRootLaunch,
          projectCwd: input.project.workspaceRoot,
          threadId: metadata.threadId,
          commandId: metadata.commandId,
          messageId: metadata.messageId,
          createdAt: metadata.createdAt,
          text: initialMessageText,
          attachments: prepared.attachments,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          workspaceMode: input.envMode,
          branch: input.branch,
          worktreePath: input.worktreePath,
          startFromOrigin: input.startFromOrigin ?? false,
        }),
      });
      if (AsyncResult.isFailure(result)) {
        const error = Cause.squash(result.cause);
        setPendingConnectionError(
          error instanceof Error ? error.message : "The task could not be started.",
        );
        return AsyncResult.failure(result.cause);
      }
      setPendingConnectionError(null);

      return mapAtomCommandResult(result, () =>
        scopeThreadRef(input.project.environmentId, threadId),
      );
    },
    [startTurn, serverConfigs],
  );
}
