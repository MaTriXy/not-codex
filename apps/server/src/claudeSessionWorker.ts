import * as NodeWorkerThreads from "node:worker_threads";
import { forkSession, getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { claudeResumeOptions } from "./provider/ClaudeResume.ts";

// The SDK reads CLAUDE_CONFIG_DIR from the environment. Keep provider homes isolated.
// Only return the fork ID or resume options. Never copy transcript text to the server.
const { sessionId, messageId, cwd } = NodeWorkerThreads.workerData as {
  sessionId: string;
  messageId?: string;
  cwd: string;
};
if (messageId !== undefined) {
  const fork = await forkSession(sessionId, { dir: cwd, upToMessageId: messageId });
  NodeWorkerThreads.parentPort?.postMessage(fork.sessionId, []);
} else {
  const messages = await getSessionMessages(sessionId, { dir: cwd });
  NodeWorkerThreads.parentPort?.postMessage(claudeResumeOptions(messages), []);
}
