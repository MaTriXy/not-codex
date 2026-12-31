import { OPEN_KRITT_WS_METHODS as KRITT } from "@notcodex/contracts/integrations/openKritt";
import type {
  OpenKrittCatalog,
  OpenKrittFinding,
  OpenKrittFindingsResult,
  OpenKrittScan,
  OpenKrittStatus,
} from "@notcodex/contracts/integrations/openKritt";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
} from "../../../../test/fakeEnvironment";
import { openApp } from "../../../../test/openApp";
// The route loads the page lazily; importing it here keeps its first transform out of the test's timeout.
import "./SecurityPage";

// oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- The socket is the only fake layer, as in the other tests that open the whole app.
vi.mock(
  "../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const at = "2026-12-01T10:00:00.000Z";
const COMMIT = "dabd3d5f82e759bf783955ecc245fea3a984cd38";
const scan: OpenKrittScan = {
  runId: "open-kritt-1",
  projectId: PROJECT_ID,
  state: "succeeded",
  parentRunId: null,
  scanId: "5",
  resolution: "accepted",
  fieldErrors: [],
  source: { kind: "remote", name: "owner/name", commitSha: COMMIT },
  configuration: {
    workflowId: "2",
    postScriptIds: ["6"],
    agentSkillIds: [],
    severityRankerId: "1",
    providerId: "openrouter",
    modelId: "vendor/model",
    thinkingEffort: "medium",
    jobLimit: 1,
  },
  status: "completed",
  progress: 100,
  findingCount: 1,
  duplicateCount: 1,
  canPause: false,
  otherServer: false,
  createdAt: at,
  updatedAt: at,
};
const finding: OpenKrittFinding = {
  id: "11",
  scanId: "5",
  severity: "high",
  rank: 1,
  type: "command-injection",
  summary: "Input reaches a shell command.",
  explanation: "See [this](https://attacker.example) and <img src=x onerror=alert(1)>.",
  location: { path: "src/run.js", line: 42, column: null },
  triggerFlow: ["request.query", "exec()"],
  maliciousInput: "$(id)",
  exploitability: "likely",
  maliciousActor: "remote user",
  canonical: true,
  duplicateOf: null,
  rootBug: null,
  triage: "untriaged",
  source: { commitSha: COMMIT, snapshotId: null },
};
const status: OpenKrittStatus = {
  settings: {
    enabled: true,
    serverUrl: "http://localhost:3000",
    authMode: "none",
    snapshotRoot: null,
    allowedPrivateAddresses: [],
    pollIntervalSeconds: 15,
  },
  tokenConfigured: false,
  health: "healthy",
  problem: null,
  lastContactAt: at,
  compatibleRelease: "1.2.0",
};
const catalog: OpenKrittCatalog = {
  workflows: [{ id: "2", name: "Full review" }],
  postScripts: [{ id: "6", name: "In scope" }],
  agentSkills: [],
  severityRankers: [{ id: "1", name: "Triage" }],
  modelProviders: [{ id: "openrouter", name: "openrouter", models: [] }],
};

/** A server with these scans. `sent` holds what the page asked it to change. */
function serveSecurity(
  scans: ReadonlyArray<OpenKrittScan>,
  options: {
    readonly status?: OpenKrittStatus;
    readonly findings?: Partial<OpenKrittFindingsResult>;
  } = {},
) {
  const all = new Map(scans.map((value) => [value.runId, value]));
  const sent: Array<{ readonly method: string; readonly input: unknown }> = [];
  const stack = new DisposableStack();
  stack.use(installFakeEnvironment([]));
  const answer = (method: string, value: (input: never) => unknown) =>
    stack.use(answerRpc(method, (input) => Effect.sync(() => value(input as never))));
  const change = (method: string, value: (input: never) => unknown) =>
    answer(method, (input) => {
      sent.push({ method, input });
      return value(input);
    });
  answer(KRITT.status, () => options.status ?? status);
  answer(KRITT.scans, () => ({ scans: [...all.values()] }));
  answer(KRITT.scan, ({ runId }: { readonly runId: string }) => all.get(runId));
  answer(KRITT.catalog, () => catalog);
  answer(KRITT.projectSource, () => ({
    remote: { repoFull: "owner/name", commitSha: COMMIT, dirty: true, unpushed: false },
    snapshots: true,
  }));
  answer(KRITT.findings, () => ({
    findings: [finding, { ...finding, id: "12", canonical: false, duplicateOf: "11" }],
    stale: false,
    complete: true,
    scanUrl: "http://localhost:3000/scans/5",
    fixes: [],
    ...options.findings,
  }));
  change(KRITT.launch, ({ requestId }: { readonly requestId: string }) => {
    const started = { ...scan, runId: `open-kritt-${requestId}`, state: "queued" } as const;
    all.set(started.runId, started);
    return started;
  });
  change(KRITT.choosePolicy, ({ runId }: { readonly runId: string }) => {
    const chosen = { ...scan, runId, state: "queued", status: "queued" } as const;
    all.set(runId, chosen);
    return chosen;
  });
  change(KRITT.previewSnapshot, () => ({
    manifestDigest: "digest",
    fileCount: 1,
    byteCount: 10,
    includedPaths: ["src/run.js"],
    excludedPaths: [".env"],
  }));
  change(KRITT.createSnapshot, () => ({ snapshotId: "notcodex-1" }));
  return { sent, [Symbol.dispose]: () => stack.dispose() };
}
const address = (rest = "") => `/security?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}${rest}`;

it("shows a finding as text that nobody can click", async () => {
  using _server = serveSecurity([scan]);
  await using _app = await openApp(address());
  await userEvent.click(page.getByRole("link", { name: /Commit dabd3d5/ }));
  await userEvent.click(page.getByRole("link", { name: /command-injection/ }));
  await expect.element(page.getByText(/\[this\]\(https:\/\/attacker\.example\)/)).toBeVisible();
  expect(document.querySelector('a[href*="attacker"], img[src="x"]')).toBeNull();
  await expect.element(page.getByRole("button", { name: "Start fix" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /Show repeated findings/ }));
  await expect.element(page.getByText("Repeated", { exact: true })).toBeVisible();
});

it("says when findings are old, and when nothing was found", async () => {
  using _server = serveSecurity([{ ...scan, runId: "open-kritt-old" }], {
    findings: { findings: [], stale: true },
  });
  await using _app = await openApp(address("&scan=open-kritt-old"));
  await expect.element(page.getByText(/Open Kritt does not answer/)).toBeVisible();
  await expect.element(page.getByText(/does not prove that the code is safe/)).toBeVisible();
});

it("starts a scan with the settings of the last one", async () => {
  using server = serveSecurity([scan]);
  await using app = await openApp(address("&new=true"));
  await expect.element(page.getByText(/changes that are not in the commit/)).toBeVisible();
  await expect.element(page.getByLabelText("Model", { exact: true })).toHaveValue("vendor/model");
  await userEvent.click(page.getByRole("button", { name: "Start scan" }));
  await expect.poll(() => app.router.state.location.search.scan).toMatch(/^open-kritt-/);
  expect(server.sent).toHaveLength(1);
  expect(server.sent[0]?.input).toMatchObject({
    projectId: PROJECT_ID,
    source: { kind: "remote", repoFull: "owner/name", commitSha: COMMIT },
    configuration: scan.configuration,
  });
});

it("copies files only after a person looked at them", async () => {
  using server = serveSecurity([scan]);
  await using _app = await openApp(address("&new=true"));
  await userEvent.click(page.getByRole("radio", { name: /A copy of the files/ }));
  const start = page.getByRole("button", { name: "Start scan" });
  await expect.element(start).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Look at the files" }));
  await expect.element(page.getByText(".env")).toBeVisible();
  await userEvent.click(start);
  await expect
    .poll(() => server.sent.map(({ method }) => method))
    .toEqual([KRITT.previewSnapshot, KRITT.createSnapshot, KRITT.launch]);
  expect(server.sent[1]?.input).toMatchObject({ manifestDigest: "digest" });
  expect(server.sent[2]?.input).toMatchObject({
    source: { kind: "local", snapshotId: "notcodex-1" },
  });
});

it("asks how to start next to another scan", async () => {
  using server = serveSecurity([
    {
      ...scan,
      runId: "open-kritt-policy",
      state: "waiting",
      scanId: null,
      status: null,
      resolution: "policy-required",
    },
  ]);
  await using _app = await openApp(address("&scan=open-kritt-policy"));
  await userEvent.click(page.getByRole("button", { name: "Wait for the other scan" }));
  await expect
    .poll(() => server.sent)
    .toEqual([
      { method: KRITT.choosePolicy, input: { runId: "open-kritt-policy", policy: "queue" } },
    ]);
  await expect
    .element(page.getByRole("button", { name: "Wait for the other scan" }))
    .not.toBeInTheDocument();
});

it("leads to the settings when Open Kritt is off", async () => {
  using _server = serveSecurity([], {
    status: {
      ...status,
      health: "disabled",
      settings: { ...status.settings, enabled: false },
    },
  });
  await using app = await openApp(address());
  await userEvent.click(page.getByRole("link", { name: "Set up Open Kritt" }));
  await expect.poll(() => app.router.state.location.pathname).toBe("/settings/agent-integrations");
});
