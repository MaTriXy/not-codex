import { canReplay, logIdentity } from "../orchestration-v2/EventLog.ts";
import { projectIdentitiesDigest, shellWireMarkers } from "../orchestration-v2/ShellStream.ts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";

import { clientCommandOptions } from "./ClientOrigin.ts";
import { projectThreadDetailSnapshot } from "./ActivityPayloadProjection.ts";
import { dispatchWithAttachmentCleanup, normalizeOrReplayDispatch } from "./Normalizer.ts";
import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  failEnvironmentNotFound,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";

export const orchestrationHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "orchestration",
  Effect.fnUntraced(function* (handlers) {
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
    const orchestrationEngine = yield* OrchestrationEngineService;

    return handlers
      .handle(
        "snapshot",
        Effect.fn("environment.orchestration.snapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          // The route's only consumer reads projects; hydrating every message
          // and activity payload in the database can OOM large servers. Serve
          // the lightweight command read model instead.
          return yield* projectionSnapshotQuery
            .getCommandReadModel()
            .pipe(
              Effect.catch((cause) =>
                failEnvironmentInternal("orchestration_snapshot_failed", cause),
              ),
            );
        }),
      )
      .handle(
        "shellSnapshot",
        Effect.fn("environment.orchestration.shellSnapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const { resumeFrom, eventLogId } = args.payload;
          // This is only a hint for the relay. The socket rechecks its own
          // cursor and project identities before applying any changes.
          if (resumeFrom && eventLogId && /^\d+$/.test(resumeFrom)) {
            const afterSequence = Number(resumeFrom);
            if (
              Number.isSafeInteger(afterSequence) &&
              canReplay(orchestrationEngine.eventLog, { afterSequence, eventLogId })
            ) {
              const head = yield* orchestrationEngine.latestSequence;
              if (afterSequence <= head) {
                const changes = yield* orchestrationEngine
                  .replayShell(afterSequence, head)
                  .pipe(Effect.orElseSucceed(() => undefined));
                if (changes !== undefined) return { resumable: true as const };
              }
            }
          }
          return yield* projectionSnapshotQuery.getShellSnapshot().pipe(
            Effect.map((snapshot) => ({
              ...snapshot,
              projectIdentities: projectIdentitiesDigest(snapshot.projects),
              ...logIdentity(orchestrationEngine.eventLog),
              ...shellWireMarkers({
                compactShell: args.payload.compactShell === "1",
                compactIds: args.payload.compactIds === "1",
              }),
            })),
            Effect.catch((cause) =>
              failEnvironmentInternal("orchestration_snapshot_failed", cause),
            ),
          );
        }),
      )
      .handle(
        "threadSnapshot",
        Effect.fn("environment.orchestration.threadSnapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const snapshot = yield* projectionSnapshotQuery
            .getThreadDetailSnapshot(
              args.params.threadId,
              args.payload.turnLimit === undefined
                ? undefined
                : {
                    turnLimit: args.payload.turnLimit,
                    ...(args.payload.beforeCursor !== undefined
                      ? { beforeCursor: args.payload.beforeCursor }
                      : {}),
                  },
            )
            .pipe(
              Effect.catch((cause) =>
                failEnvironmentInternal("orchestration_thread_snapshot_failed", cause),
              ),
            );
          if (Option.isNone(snapshot)) {
            return yield* failEnvironmentNotFound("thread_not_found");
          }
          const result = {
            ...projectThreadDetailSnapshot(snapshot.value),
            ...logIdentity(orchestrationEngine.eventLog),
          };
          return args.payload.compactIds === "1" ? { ...result, idTable: true as const } : result;
        }),
      )
      .handle(
        "dispatch",
        Effect.fn("environment.orchestration.dispatch")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const intake = yield* normalizeOrReplayDispatch(args.payload, orchestrationEngine).pipe(
            Effect.catch(
              Effect.fnUntraced(function* (cause) {
                if (cause._tag === "OrchestrationDispatchCommandError")
                  return yield* failEnvironmentInvalidRequest("invalid_command");
                return yield* failEnvironmentInternal("orchestration_dispatch_failed", cause);
              }),
            ),
          );
          if (intake.sequence !== undefined) return { sequence: intake.sequence };
          const normalizedCommand = intake.command;
          return yield* dispatchWithAttachmentCleanup(
            args.payload,
            normalizedCommand,
            orchestrationEngine.dispatch(
              normalizedCommand,
              clientCommandOptions(args.headers["x-notcodex-client-surface"]),
            ),
          ).pipe(
            Effect.catch((cause) =>
              failEnvironmentInternal("orchestration_dispatch_failed", cause),
            ),
          );
        }),
      );
  }),
);
