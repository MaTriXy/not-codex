import * as NodeWorkerThreads from "node:worker_threads";
import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeForkPoint } from "@notcodex/contracts";

// The SDK reads CLAUDE_CONFIG_DIR from its process environment.
// Keep each provider home separate and leave the server environment untouched.
const { sessionId, messageId, cwd } = NodeWorkerThreads.workerData as ClaudeForkPoint & {
  cwd: string;
};
const fork = await forkSession(sessionId, { dir: cwd, upToMessageId: messageId });
NodeWorkerThreads.parentPort?.postMessage(fork.sessionId, []);
