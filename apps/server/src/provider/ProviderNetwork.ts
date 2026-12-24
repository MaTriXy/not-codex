// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeDgram from "node:dgram";
import * as NodeOS from "node:os";
import * as NodeUtil from "node:util";
import type { Options as ClaudeQueryOptions } from "@anthropic-ai/claude-agent-sdk";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// Connecting a UDP socket to a documentation address asks the kernel for its
// default route without sending a packet. Avoid firewall prompts on Windows.
const routeAddress = Effect.promise(async () => {
  const socket = NodeDgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.connect(443, "192.0.2.1", (error?: Error) => (error ? reject(error) : resolve()));
    });
    return socket.address().address;
  } finally {
    socket.close();
  }
}).pipe(Effect.catchCause(() => Effect.undefined));

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export function ownsListener(pid: number, processes: string, listeners: Iterable<number>) {
  const parents = new Map<number, number>();
  for (const line of processes.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) parents.set(Number(match[1]), Number(match[2]));
  }
  // Preserve the session if the process snapshot is incomplete.
  if (!parents.has(pid)) return true;
  for (let current of listeners) {
    const visited = new Set<number>();
    while (current && !visited.has(current)) {
      if (current === pid) return true;
      visited.add(current);
      current = parents.get(current) ?? 0;
    }
  }
  return false;
}

// Inspect only PIDs and TCP listeners, only after a route loss. Never read
// command lines or process environments. A failed scan must preserve the agent.
async function hasListener(pid: number | undefined, platform: NodeJS.Platform) {
  if (!pid || !Number.isSafeInteger(pid) || pid < 0) return true;
  const run = async (command: string, args: string[]) =>
    (await execFile(command, args, { timeout: 1500, maxBuffer: 4 * 1024 * 1024 })).stdout;
  const processes = await run("ps", ["-A", "-o", "pid=,ppid="]);
  if (platform === "linux") {
    const sockets = await run("ss", ["-H", "-ltnp"]).catch(() => undefined);
    if (sockets !== undefined)
      return ownsListener(
        pid,
        processes,
        Array.from(sockets.matchAll(/pid=(\d+)/g), (m) => Number(m[1])),
      );
  }
  const sockets = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fp"]);
  return ownsListener(
    pid,
    processes,
    Array.from(sockets.matchAll(/^p(\d+)/gm), (m) => Number(m[1])),
  );
}

export const ProviderNetwork = Context.Reference<{
  readonly address: Effect.Effect<string | undefined>;
  readonly interfaces: typeof NodeOS.networkInterfaces;
  readonly hasListener: typeof hasListener;
}>("@notcodex/server/ProviderNetwork", {
  defaultValue: () => ({
    address: routeAddress,
    interfaces: NodeOS.networkInterfaces,
    hasListener,
  }),
});

export const watchProviderNetwork = Effect.fn("watchProviderNetwork")(function* (
  processId: () => number | undefined,
) {
  const platform = yield* HostProcessPlatform;
  if (platform === "win32") return Effect.succeed(false);
  const network = yield* ProviderNetwork;
  let original = yield* network.address;
  return Effect.gen(function* () {
    const current = yield* network.address;
    original ??= current;
    if (!original || !current || original === current) return false;
    // A route switch between two physical cards can leave existing sockets
    // alive. Keep watching the original card until it actually disappears.
    const cards = new Set(
      Object.values(network.interfaces())
        .flat()
        .filter((entry) => entry && entry.mac !== "00:00:00:00:00:00")
        .map((entry) => entry?.address),
    );
    if (cards.has(original) && cards.has(current)) return false;
    const pid = processId();
    return !(yield* Effect.promise(() => network.hasListener(pid, platform)));
  }).pipe(Effect.catchCause(() => Effect.succeed(false)));
});

// The SDK's default transport hides its PID. Use its spawn hook to associate
// listening descendants with this one session. Keep the SDK's abort signal.
export const trackClaudeProcess =
  (
    onSpawn: (pid: number | undefined) => void,
    stderr?: (chunk: string) => void,
  ): NonNullable<ClaudeQueryOptions["spawnClaudeCodeProcess"]> =>
  ({ command, args, cwd, env, signal }) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd,
      env,
      signal,
      windowsHide: true,
      stdio: "pipe",
    });
    onSpawn(child.pid);
    if (stderr) child.stderr.on("data", (chunk: Buffer) => stderr(chunk.toString()));
    else child.stderr.resume();
    return child;
  };
