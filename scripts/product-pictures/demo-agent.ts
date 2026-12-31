#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A small stand-alone program.
/**
 * An ACP v2 agent that plays the turns of demo.ts, so that the pictures need no paid model. It
 * writes the files that a turn names, so diffs, branches and checkpoints in the app are real.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import { AGENTS, FALLBACK_TURN, type Step, TURNS } from "./demo.ts";

type Json = Record<string, unknown>;
interface Message extends Json {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Json;
  readonly result?: unknown;
}
interface McpServer {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}
interface Session {
  readonly cwd: string;
  readonly mcp: McpServer | undefined;
  model: string;
  effort: string;
  stop: AbortController;
}

const agent = AGENTS.find(({ id }) => id === process.argv[2]) ?? AGENTS[0]!;
const sessions = new Map<string, Session>();
const answers = new Map<string, (result: unknown) => void>();

const send = (message: Json) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId: string, value: Json) =>
  send({ method: "session/update", params: { sessionId, update: value } });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const option = (id: string, name: string, category: string, value: string, all: Json[]) => ({
  configId: id,
  name,
  category,
  type: "select",
  currentValue: value,
  options: all,
});
const configOptions = ({ model, effort }: Pick<Session, "model" | "effort">) => [
  option(
    "model",
    "Model",
    "model",
    model,
    agent.models.map(([value, name]) => ({ value, name })),
  ),
  option(
    "effort",
    "Effort",
    "thought_level",
    effort,
    ["low", "medium", "high"].map((value) => ({
      value,
      name: value[0]!.toUpperCase() + value.slice(1),
    })),
  ),
];

/** Calls one tool of the app's own MCP server, as a real agent does. */
async function callTool(server: McpServer, name: string, args: Json) {
  const child = NodeChildProcess.spawn(server.command, [...server.args], {
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name: key, value }) => [key, value])),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const request = async (id: number, method: string, params: Json) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("The MCP server ended.");
      const message = JSON.parse(line.value) as Message;
      if (message.id === id) return message.result as Json;
    }
  };
  await request(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "demo-agent", version: "1" },
  });
  child.stdin.write(`{"jsonrpc":"2.0","method":"notifications/initialized"}\n`);
  const result = await request(2, "tools/call", { name, arguments: args });
  child.kill();
  if (result.isError === true) throw new Error(JSON.stringify(result.content));
}

/** Moves the clock of the demo server, so that a step seems to take some minutes. */
function passTime(minutes: number) {
  const file = process.env.DEMO_CLOCK;
  if (file === undefined) return;
  NodeFS.writeFileSync(
    file,
    String(Math.min(0, Number(NodeFS.readFileSync(file, "utf8")) + minutes * 60_000)),
  );
}

async function play(sessionId: string, session: Session, step: Step) {
  const id = NodeCrypto.randomUUID();
  const tool = (kind: string, title: string, rawInput: Json, more: Json = {}) =>
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      kind,
      title,
      rawInput,
      status: "completed",
      ...more,
    });
  const text = (value: string) => [{ type: "content", content: { type: "text", text: value } }];
  if ("say" in step || "think" in step) {
    update(sessionId, {
      sessionUpdate: "say" in step ? "agent_message_chunk" : "agent_thought_chunk",
      messageId: id,
      content: { type: "text", text: "say" in step ? step.say : step.think },
    });
  } else if ("read" in step) {
    const path = NodePath.join(session.cwd, step.read);
    tool("read", `Read ${step.read}`, { path }, { locations: [{ path }] });
  } else if ("search" in step) {
    tool("search", `Search for ${step.search}`, { pattern: step.search });
  } else if ("run" in step) {
    tool("execute", step.run, { command: step.run }, { content: text(step.output ?? "") });
  } else if ("write" in step) {
    const path = NodePath.join(session.cwd, step.write);
    const exists = NodeFS.existsSync(path);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, step.text);
    tool(
      "edit",
      `Edit ${step.write}`,
      { path },
      {
        locations: [{ path }],
        content: [{ type: "diff", changes: [{ operation: exists ? "modify" : "add", path }] }],
      },
    );
  } else if ("plan" in step) {
    update(sessionId, {
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: "plan",
        entries: step.plan.map((content, index) => ({
          content,
          priority: "medium",
          status: index < step.done ? "completed" : index === step.done ? "in_progress" : "pending",
        })),
      },
    });
  } else if ("delegate" in step) {
    if (session.mcp === undefined) throw new Error("The app gave no MCP server.");
    await callTool(session.mcp, "delegate_task", {
      title: step.delegate,
      task: step.task,
      target: { providerInstanceId: step.to, model: step.model },
    });
  } else if ("ask" in step) {
    send({
      id,
      method: "session/request_permission",
      params: {
        sessionId,
        title: step.ask,
        subject: {
          type: "tool_call",
          toolCall: {
            toolCallId: id,
            kind: "execute",
            title: step.ask,
            status: "pending",
            rawInput: { command: step.ask },
          },
        },
        options: [
          { optionId: "yes", name: "Yes", kind: "allow_once" },
          { optionId: "no", name: "No", kind: "reject_once" },
        ],
      },
    });
    await new Promise((resolve) => answers.set(id, resolve));
  } else if ("minutes" in step) {
    passTime(step.minutes);
  } else {
    // A turn that still works when the picture is taken.
    await new Promise((resolve) => session.stop.signal.addEventListener("abort", resolve));
  }
  await pause(120);
}

async function prompt(sessionId: string, params: Json) {
  const session = sessions.get(sessionId)!;
  const text = (params.prompt as ReadonlyArray<{ text?: string }>)
    .map((part) => part.text ?? "")
    .join("\n");
  const turn = TURNS.find(({ match }) => text.includes(match));
  session.stop = new AbortController();
  update(sessionId, {
    sessionUpdate: "user_message",
    messageId: NodeCrypto.randomUUID(),
    content: params.prompt,
  });
  update(sessionId, { sessionUpdate: "state_update", state: "running" });
  void (async () => {
    for (const step of turn?.steps ?? FALLBACK_TURN) {
      if (session.stop.signal.aborted) break;
      await play(sessionId, session, step);
    }
    update(sessionId, {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: session.stop.signal.aborted ? "cancelled" : "end_turn",
    });
  })();
  return {};
}

async function handle({ method, params = {} }: Message): Promise<unknown> {
  const sessionId = String(params.sessionId);
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 2,
        info: { name: agent.name, version: "1.0.0" },
        capabilities: { session: { prompt: { embeddedContext: {} } } },
      };
    case "session/new":
    case "session/load":
    case "session/resume": {
      const id = method === "session/new" ? NodeCrypto.randomUUID() : sessionId;
      const session = {
        cwd: String(params.cwd),
        mcp: (params.mcpServers as ReadonlyArray<McpServer> | undefined)?.find(
          ({ command }) => command !== undefined,
        ),
        model: agent.models[0]![0],
        effort: "high",
        stop: new AbortController(),
      };
      sessions.set(id, session);
      return { sessionId: id, configOptions: configOptions(session) };
    }
    case "session/set_config_option": {
      const session = sessions.get(sessionId)!;
      session[params.configId === "model" ? "model" : "effort"] = String(params.value);
      return { configOptions: configOptions(session) };
    }
    case "session/prompt":
      return prompt(sessionId, params);
    case "session/close":
      sessions.get(sessionId)?.stop.abort();
      return {};
    default:
      return {};
  }
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line) as Message;
  if (message.method === undefined) {
    answers.get(String(message.id))?.(message.result);
  } else if (message.id === undefined) {
    if (message.method === "session/cancel") {
      sessions.get(String(message.params?.sessionId))?.stop.abort();
    }
  } else {
    const { id } = message;
    handle(message).then(
      (result) => send({ id, result }),
      (error: Error) => send({ id, error: { code: -32603, message: error.message } }),
    );
  }
});
