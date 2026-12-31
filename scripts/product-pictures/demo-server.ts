#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, effecttsgo/global-fetch -- A host-side script.
/**
 * Starts the built app on a new home with the demo project of demo.ts and keeps it open, so that
 * take-pictures.ts can take the product pictures. No real agent, account or project is used.
 *
 *   vp run build && node scripts/product-pictures/demo-server.ts /absolute/new/folder
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { CommandId, ProjectId } from "@notcodex/contracts/baseSchemas";
import { INTEGRATIONS_WS_METHODS } from "@notcodex/contracts/integrations/rpc";
import { LOOPY_WS_METHODS } from "@notcodex/contracts/integrations/loopy";
import { ORCHESTRATION_V2_WS_METHODS } from "@notcodex/contracts/orchestrationV2";
import { OPEN_KRITT_WS_METHODS } from "@notcodex/contracts/integrations/openKritt";
import { ProviderInstanceId } from "@notcodex/contracts/providerInstance";
import { WS_METHODS } from "@notcodex/contracts/rpc";
import * as Scope from "effect/Scope";

import kritt from "../../apps/server/src/integrations/openKritt/fixtures/open-kritt-v1.2.0.json" with { type: "json" };
import { serveFakeOpenKritt } from "../../apps/server/src/integrations/openKritt/testing/fakeServer.ts";
import { makeState, rpcClient, runPromise } from "../scenarios/notcodex.ts";
import { AGENTS, FINDINGS, GPX_FIXED, LOOP, PROJECT_FILES } from "./demo.ts";

const folder = process.argv[2] ?? "";
if (!NodePath.isAbsolute(folder) || NodeFS.existsSync(folder)) {
  throw new Error("Give the absolute path of a folder that does not exist.");
}
const checkout = NodeURL.fileURLToPath(new URL("../..", import.meta.url));
const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder, ...parts);
const write = (path: string, text: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, text);
};
const uuid = () => NodeCrypto.randomUUID();

const home = at("home/.notcodex");
const project = at("home/Code/trailhead");
const clock = at("clock");
/** Real time is at zero. The story starts before it. */
const setClock = async (hoursAgo: number) => {
  NodeFS.writeFileSync(clock, String(-hoursAgo * 3_600_000));
  await new Promise((resolve) => setTimeout(resolve, 200));
};
write(clock, "0");
await setClock(27);

const env = {
  HOME: at("home"),
  PATH: `${NodePath.dirname(process.execPath)}:/usr/bin:/bin`,
  LANG: "C.UTF-8",
  TZ: "UTC",
  SHELL: "/bin/sh",
  DO_NOT_TRACK: "1",
  DEMO_CLOCK: clock,
  GIT_TERMINAL_PROMPT: "0",
  NODE_OPTIONS: `--import=${NodeURL.pathToFileURL(NodePath.join(checkout, "scripts/product-pictures/clock.mjs")).href}`,
  NOT_CODEX_ENVIRONMENT_LABEL: "Studio",
  NOT_CODEX_ENVIRONMENT_MACHINE_KIND: "laptop",
  NOT_CODEX_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
};

// The project, at a commit that GitHub seems to have.
for (const [path, text] of Object.entries(PROJECT_FILES)) write(NodePath.join(project, path), text);
const git = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Robin Vale", "-c", "user.email=robin@example.com", ...args],
    { cwd: project, encoding: "utf8", env },
  ).trim();
const commit = (message: string) => {
  git("add", "--all");
  git("commit", "--quiet", "--message", message);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD");
};
git("init", "--quiet", "--initial-branch=main");
git("remote", "add", "origin", "https://github.com/example/trailhead.git");
const firstCommit = commit("Show the route on the trail page");

// Each agent is the demo agent under the ACP Registry entry of the real one.
const instanceOf = (id: string) => id.replace(/-(?:acp|build)$/, "");
for (const { id } of AGENTS) {
  const script = NodePath.join(checkout, "scripts/product-pictures/demo-agent.ts");
  write(at("bin", id), `#!/bin/sh\nexec "${process.execPath}" "${script}" ${id}\n`);
  NodeFS.chmodSync(at("bin", id), 0o755);
}
const BUILT_IN = "codex claudeAgent cursor fx opencode githubCopilot antigravity kiro pi muse";
write(
  NodePath.join(home, "userdata/settings.json"),
  JSON.stringify({
    providerInstances: {
      ...Object.fromEntries(
        BUILT_IN.split(" ").map((driver) => [
          driver,
          { driver, enabled: false, config: { binaryPath: "/bin/false" } },
        ]),
      ),
      ...Object.fromEntries(
        AGENTS.map(({ id, name }) => [
          instanceOf(id),
          {
            driver: "acpRegistry",
            displayName: name,
            config: { source: "registry", agentId: id, commandPath: at("bin", id) },
          },
        ]),
      ),
    },
    defaultModelSelection: { instanceId: "codex", model: AGENTS[0].models[0][0] },
  }),
);

const port = 18_743;
const origin = `http://127.0.0.1:${port}`;
const server = NodeChildProcess.spawn(
  process.execPath,
  [
    NodePath.join(checkout, "apps/server/dist/bin.mjs"),
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--base-dir",
    home,
    "--no-browser",
    project,
  ],
  { cwd: project, env, stdio: ["ignore", NodeFS.openSync(at("server.log"), "w"), "inherit"] },
);
const stop = () => server.kill("SIGTERM");
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => process.exit(0));
}
server.on("exit", () => process.exit(1));

const until = async <A>(what: string, read: () => Promise<A | undefined | false>): Promise<A> => {
  for (let tries = 0; tries < 240; tries++) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Gave up on: ${what}`);
};
await until("the server", () =>
  fetch(origin).then(
    ({ ok }) => ok,
    () => false,
  ),
);

const scope = Scope.makeUnsafe();
const { cli } = makeState(home, env);
const rpc = await runPromise(rpcClient(home, origin).pipe(Scope.provide(scope)));
const fake = await runPromise(serveFakeOpenKritt().pipe(Scope.provide(scope)));
kritt.responses.workflows[0]!.name = "Web app review";

const projectId = ProjectId.make(uuid());
await runPromise(
  rpc[WS_METHODS.projectsMutate]({
    type: "project.create",
    commandId: CommandId.make(uuid()),
    projectId,
    title: "Trailhead",
    workspaceRoot: project,
  }),
);

const model = (agent: (typeof AGENTS)[number]["id"], index = 0) => {
  const { models } = AGENTS.find(({ id }) => id === agent)!;
  return {
    instanceId: ProviderInstanceId.make(instanceOf(agent)),
    model: (models[index] ?? models[0])[0] as string,
  };
};

// An agent has no models until its first check ends.
await until("the agents", async () => {
  const { providers } = await runPromise(rpc[WS_METHODS.serverGetConfig]({}));
  return AGENTS.every(({ id, models }) =>
    providers
      .find(({ instanceId }) => instanceId === instanceOf(id))
      ?.models.some(({ slug }) => slug === models[0][0]),
  );
});

/** Starts a thread as a person does. `end: false` leaves it at work. */
const thread = async (input: {
  readonly agent: (typeof AGENTS)[number]["id"];
  readonly title: string;
  readonly message: string;
  readonly branch?: string;
  readonly end?: boolean;
  readonly supervised?: boolean;
}) => {
  const { threadId } = await runPromise(
    rpc[ORCHESTRATION_V2_WS_METHODS.launchThread]({
      commandId: CommandId.make(uuid()),
      projectId,
      title: input.title,
      modelSelection: model(input.agent),
      runtimeMode: input.supervised === true ? "approval-required" : "full-access",
      interactionMode: "default",
      workspaceStrategy:
        input.branch === undefined
          ? { type: "root" }
          : { type: "worktree", baseRef: "main", branch: input.branch, startFromOrigin: false },
      initialMessage: { text: input.message, attachments: [] },
    }),
  );
  await until(input.title, async () => {
    const { runs } = await runPromise(
      rpc[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({ threadId, fields: ["runs"] }),
    );
    const status = runs.at(-1)?.status;
    if (status === "failed") throw new Error(`The thread "${input.title}" failed.`);
    return input.end === false
      ? status === "running" || status === "waiting"
      : status === "completed";
  });
  return threadId;
};

/** Settles the threads with these titles, so that the sidebar stays short. */
const settle = async (titles: ReadonlyArray<string>) => {
  const { stdout } = await runPromise(cli(["thread", "list", "--project", project, "--json"]));
  const threads = JSON.parse(stdout) as ReadonlyArray<{ threadId: string; title: string }>;
  for (const { threadId, title } of threads) {
    if (titles.includes(title)) await runPromise(cli(["thread", "settle", threadId]));
  }
};

const loop = async () => {
  const { run } = await runPromise(
    rpc[LOOPY_WS_METHODS.run]({
      requestId: uuid(),
      projectId,
      yaml: LOOP,
      inputs: {},
      modelSelection: model("claude-acp"),
      runtimeMode: "full-access",
      stepTimeoutMinutes: 30,
    }),
  );
  return until("the loop", async () => {
    const { run: now } = await runPromise(rpc[INTEGRATIONS_WS_METHODS.getRun]({ id: run.id }));
    return now.state === "succeeded" && now;
  });
};

const scan = async (commitSha: string, findings: typeof FINDINGS, rescanOf?: string) => {
  const { runId } = await runPromise(
    rpc[OPEN_KRITT_WS_METHODS.launch]({
      requestId: uuid(),
      projectId,
      source: { kind: "remote", repoFull: "example/trailhead", commitSha },
      configuration: {
        workflowId: kritt.responses.workflows[0]!.id,
        postScriptIds: [kritt.responses.postScripts[0]!.id],
        agentSkillIds: [],
        severityRankerId: kritt.responses.severityRankers[0]!.id,
        providerId: "openrouter",
        modelId: "example/model-1",
        thinkingEffort: "high",
        jobLimit: 4,
      },
      ...(rescanOf === undefined ? {} : { rescanOf }),
    }),
  );
  const { scanId } = await runPromise(rpc[OPEN_KRITT_WS_METHODS.scan]({ runId }));
  fake.complete(String(scanId), findings);
  await until("the scan", async () => {
    const { state } = await runPromise(rpc[OPEN_KRITT_WS_METHODS.scan]({ runId }));
    return state === "succeeded";
  });
  return runId;
};

const task = async (
  title: string,
  prompt: string,
  modelSelection: ReturnType<typeof model>,
  schedule: Parameters<(typeof rpc)[typeof WS_METHODS.scheduledTasksUpsert]>[0]["schedule"],
  enabled = true,
) => {
  const { task: saved } = await runPromise(
    rpc[WS_METHODS.scheduledTasksUpsert]({
      title,
      prompt,
      enabled,
      schedule,
      projectId,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
  );
  if (enabled) await runPromise(rpc[WS_METHODS.scheduledTasksRunNow]({ id: saved.id }));
};

// Yesterday
await thread({
  agent: "pi-acp",
  title: "Fix GPX start times",
  message: "GPX files start an hour late when the file has no time zone. Please fix the import.",
});
await runPromise(
  rpc[OPEN_KRITT_WS_METHODS.configure]({
    settings: { enabled: true, serverUrl: fake.url, pollIntervalSeconds: 5 },
  }),
);
await setClock(26);
const firstScan = await scan(firstCommit, FINDINGS);
const [finding] = (await runPromise(rpc[OPEN_KRITT_WS_METHODS.findings]({ runId: firstScan })))
  .findings;
await runPromise(
  rpc[OPEN_KRITT_WS_METHODS.remediate]({
    requestId: uuid(),
    runId: firstScan,
    findingId: finding!.id,
    modelSelection: model("codex-acp"),
    runtimeMode: "full-access",
  }),
);

// This morning
await setClock(9);
await task(
  "Morning issue triage",
  "Read the issues that are new since yesterday. Label them and tell me what is urgent.",
  model("claude-acp", 1),
  { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
);
await task(
  "Update dependencies",
  "Update the dependencies with small version changes. Run the tests and list what you left out.",
  model("codex-acp"),
  { type: "fixed_time", timeOfDay: "06:00", weekdays: [1] },
);
await task(
  "Look for flaky tests",
  "Run the test suite five times. Report each test that does not always pass.",
  model("opencode"),
  { type: "fixed_time", timeOfDay: "22:00" },
);
await task(
  "Draft release notes",
  "Collect the merged changes of this week and draft the release notes.",
  model("pi-acp"),
  { type: "fixed_time", timeOfDay: "15:00", weekdays: [5] },
);
await task(
  "Review a new pull request",
  "Review pull request {{body.number}}. Write what must change and what is good.",
  model("claude-acp"),
  { type: "webhook" },
  false,
);

// The last hours
await setClock(2.2);
write(NodePath.join(project, "src/server/gpx.ts"), GPX_FIXED);
const secondCommit = commit("Accept plain GPX file names only");
await scan(secondCommit, FINDINGS.slice(1), firstScan);
await setClock(1.4);
await loop();
await settle([
  "Morning issue triage",
  "Update dependencies",
  "Look for flaky tests",
  "Draft release notes",
  "Fix and review 1.1",
  "Fix and review 1.2",
  "Fix and review 2.1",
  "Fix and review 2.2",
]);
await setClock(0.4);
const approval = await thread({
  agent: "grok-build",
  title: "Move the map to the new renderer",
  message: "Move the map to the new renderer. Keep the look of the routes.",
  branch: "feat/new-renderer",
  end: false,
  supervised: true,
});
await setClock(0.3);
await thread({
  agent: "claude-acp",
  title: "Make trail search faster",
  message: "The search feels slow on older phones. Find out why and fix it.",
  branch: "perf/trail-search",
  end: false,
});
await setClock(0.2);
const offline = await thread({
  agent: "codex-acp",
  title: "Save trails for offline use",
  message:
    "Hikers lose the map when they lose the signal. Let them save a trail with its map. Show the size before the download, and do not fill the phone.",
  branch: "feat/offline-trails",
});
await setClock(0.1);
const release = await thread({
  agent: "claude-acp",
  title: "Plan version 2.5",
  message: "Plan version 2.5. Find out what still blocks the release.",
});
await setClock(0);

write(at("demo.json"), JSON.stringify({ origin, home, offline, approval, release }));
console.log(`Ready at ${origin}. Press Ctrl-C to stop.`);
