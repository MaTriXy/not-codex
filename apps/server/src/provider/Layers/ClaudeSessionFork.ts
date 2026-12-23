import * as NodeWorkerThreads from "node:worker_threads";
import { ClaudeForkPoint } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const isForkPoint = Schema.is(ClaudeForkPoint);
const isSessionId = Schema.is(Schema.String.check(Schema.isUUID()));

export const forkClaudeSession = Effect.fn("forkClaudeSession")(function* (
  point: ClaudeForkPoint,
  cwd: string,
  environment: NodeJS.ProcessEnv,
) {
  if (!isForkPoint(point)) return undefined;
  const workerUrl = new URL(
    import.meta.url.endsWith(".ts") ? "../../claudeForkWorker.ts" : "./claudeForkWorker.mjs",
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
        ...(CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR } : {}),
      },
    });
    const abort = () => {
      void worker.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await new Promise<string | undefined>((resolve) => {
        worker.once("message", (id: unknown) =>
          resolve(isSessionId(id) && id !== point.sessionId ? id : undefined),
        );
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
