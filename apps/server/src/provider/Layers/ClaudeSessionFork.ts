import * as Path from "effect/Path";
import * as NodeWorkerThreads from "node:worker_threads";
import { ClaudeForkPoint } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const isForkPoint = Schema.is(ClaudeForkPoint);
const isSessionId = Schema.is(Schema.String.check(Schema.isUUID()));

const runSessionWorker = Effect.fn("runSessionWorker")(function* (
  point: { sessionId: string; messageId?: string },
  cwd: string,
  environment: NodeJS.ProcessEnv,
) {
  if (!isSessionId(point.sessionId)) return undefined;
  const path = yield* Path.Path;
  const workerUrl = new URL(
    import.meta.url.endsWith(".ts") ? "../../claudeSessionWorker.ts" : "./claudeSessionWorker.mjs",
    import.meta.url,
  );
  const { HOME, USERPROFILE, CLAUDE_CONFIG_DIR } = environment;
  return yield* Effect.tryPromise(async (signal) => {
    const worker = new NodeWorkerThreads.Worker(workerUrl, {
      workerData: { ...point, cwd },
      execArgv: [],
      env: {
        ...(HOME ? { HOME } : {}),
        ...(USERPROFILE ? { USERPROFILE } : {}),
        // The CLI resolves relative instance homes from the project directory.
        ...(CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: path.resolve(cwd, CLAUDE_CONFIG_DIR) } : {}),
      },
    });
    const abort = () => {
      void worker.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await new Promise<unknown>((resolve) => {
        worker.once("message", resolve);
        worker.once("error", () => resolve(undefined));
        worker.once("exit", () => resolve(undefined));
      });
    } finally {
      signal.removeEventListener("abort", abort);
      await worker.terminate();
    }
  }).pipe(
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
});

export const forkClaudeSession = Effect.fn("forkClaudeSession")(function* (
  point: ClaudeForkPoint,
  cwd: string,
  environment: NodeJS.ProcessEnv,
) {
  if (!isForkPoint(point)) return undefined;
  const id = yield* runSessionWorker(point, cwd, environment);
  return isSessionId(id) && id !== point.sessionId ? id : undefined;
});

const isResumeOptions = Schema.is(
  Schema.Struct({
    resumeSessionAt: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
  }),
);

export const readClaudeResumeOptions = Effect.fn("readClaudeResumeOptions")(function* (
  sessionId: string,
  cwd: string,
  environment: NodeJS.ProcessEnv,
) {
  const result = yield* runSessionWorker({ sessionId }, cwd, environment);
  return isResumeOptions(result) ? result : undefined;
});
