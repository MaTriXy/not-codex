import {
  LoopyInferResult,
  LoopyVerifyResult,
  type LoopyInferInput,
  type LoopyVerifyInput,
} from "@notcodex/contracts/integrations/loopy";
import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import * as HostProcess from "@notcodex/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../../processRunner.ts";
import type { LoopyAuthoringRequest } from "./authoringWorker.ts";

const TIME_LIMIT = Duration.seconds(20);

/** The process ended without an answer: it reached a limit, or the engine could not read the text. */
const tooMuch = Effect.fail(
  new IntegrationRequestError({
    code: "invalid-spec",
    reason: "The check could not finish. Make the loop or script smaller or simpler.",
  }),
);

const isRequestError = Schema.is(IntegrationRequestError);
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeCheck = Schema.decodeEffect(Schema.fromJsonString(LoopyVerifyResult));
const decodeDraft = Schema.decodeEffect(Schema.fromJsonString(LoopyInferResult));

/** Reads loops and scripts that anybody can have written, in a process with limits. */
export class LoopyAuthoring extends Context.Service<
  LoopyAuthoring,
  {
    readonly check: (
      input: LoopyVerifyInput,
    ) => Effect.Effect<LoopyVerifyResult, IntegrationRequestError>;
    readonly infer: (
      input: LoopyInferInput,
    ) => Effect.Effect<LoopyInferResult, IntegrationRequestError>;
  }
>()("notcodex/integrations/loopy/LoopyAuthoring") {}

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const executable = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const environment = yield* HostProcess.Environment;
  const atOnce = yield* Semaphore.make(2);
  // In a bundle import.meta.url is a chunk beside bin.mjs; development and tests use this module.
  const entry = yield* path.fromFileUrl(
    new URL(import.meta.url.endsWith(".ts") ? "../../bin.ts" : "./bin.mjs", import.meta.url),
  );

  const run = Effect.fn("LoopyAuthoring.run")(
    function* (request: LoopyAuthoringRequest) {
      // The engine leaves its dry-run journals behind, also when the process is stopped.
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "notcodex-loopy-" });
      const { code, stdout } = yield* processes.run({
        command: executable,
        args: [...(isExecutable ? [] : [entry]), "__loopy-authoring"],
        stdin: encodeRequest(request),
        timeout: TIME_LIMIT,
        env: {
          TMPDIR: directory,
          TMP: directory,
          TEMP: directory,
          ELECTRON_RUN_AS_NODE: "1",
          NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ""} --max-old-space-size=256`,
        },
      });
      return code === 0 ? stdout : yield* tooMuch;
    },
    Effect.scoped,
    atOnce.withPermits(1),
    Effect.catchTags({ ProcessTimeoutError: () => tooMuch, ProcessReadError: () => tooMuch }),
  );
  const failed = Effect.mapError((cause: unknown) =>
    isRequestError(cause)
      ? cause
      : new IntegrationRequestError({
          code: "execution-failed",
          reason: "Could not start the check of the loop or script.",
          cause,
        }),
  );

  return LoopyAuthoring.of({
    check: Effect.fn("LoopyAuthoring.check")(
      (input) => run({ type: "check", ...input }).pipe(Effect.flatMap(decodeCheck)),
      failed,
    ),
    infer: Effect.fn("LoopyAuthoring.infer")(
      (input) => run({ type: "infer", ...input }).pipe(Effect.flatMap(decodeDraft)),
      failed,
    ),
  });
});

export const layer = Layer.effect(LoopyAuthoring, make).pipe(Layer.provide(ProcessRunner.layer));
