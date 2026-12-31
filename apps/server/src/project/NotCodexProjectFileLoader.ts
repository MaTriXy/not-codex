import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  NOT_CODEX_CORE_PROJECT_FILE_NAME,
  type NotCodexProjectFile,
} from "@notcodex/contracts/notCodexProjectFile";
import { NotCodexProjectFileFromJson } from "@notcodex/shared/notCodexProjectFile";

import { projectFileProbe } from "../workspace/WorkspacePaths.ts";

const decodeNotCodexProjectFileJson = Schema.decodeEffect(NotCodexProjectFileFromJson);

export class NotCodexProjectFileLoadError extends Schema.TaggedError<NotCodexProjectFileLoadError>()(
  "NotCodexProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${NOT_CODEX_CORE_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class NotCodexProjectFileLoader extends Context.Service<
  NotCodexProjectFileLoader,
  {
    /**
     * Missing/unreadable/invalid files return none, with warnings for invalid files. Fails only when
     * the read timed out, because then the file may exist and callers must not cache its absence.
     */
    readonly load: (
      workspaceRoot: string,
    ) => Effect.Effect<Option.Option<NotCodexProjectFile>, NotCodexProjectFileLoadError>;
  }
>()("notcodex/project/NotCodexProjectFileLoader") {}

const logNotCodexProjectFileLoadError = (error: NotCodexProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: NotCodexProjectFileLoader["Service"]["load"] = Effect.fn(
    "NotCodexProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const filePath = path.join(workspaceRoot, NOT_CODEX_CORE_PROJECT_FILE_NAME);
    const raw = yield* projectFileProbe(fileSystem.readFileString(filePath)).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) => {
          if (error.reason._tag === "NotFound") return Effect.succeed(Option.none<string>());
          const failure = new NotCodexProjectFileLoadError({
            operation: "read",
            workspaceRoot,
            filePath,
            cause: error,
          });
          return error.reason._tag === "TimedOut"
            ? Effect.fail(failure)
            : logNotCodexProjectFileLoadError(failure).pipe(Effect.as(Option.none<string>()));
        },
      }),
    );
    if (Option.isNone(raw)) {
      return Option.none<NotCodexProjectFile>();
    }
    return yield* decodeNotCodexProjectFileJson(raw.value).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logNotCodexProjectFileLoadError(
            new NotCodexProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<NotCodexProjectFile>())),
      }),
    );
  });

  return NotCodexProjectFileLoader.of({ load });
});

export const layer = Layer.effect(NotCodexProjectFileLoader, make);
