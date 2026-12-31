// @vitest-environment happy-dom
import { EnvironmentId, ProjectId } from "@notcodex/contracts";
import { SCRATCH_PROJECT_PREFIX } from "@notcodex/shared/path";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const environmentId = EnvironmentId.make("local");
const scratchId = ProjectId.make(SCRATCH_PROJECT_PREFIX + "11111111-1111-4111-8111-111111111111");
const mocks = vi.hoisted(() => ({
  environments: [] as unknown[],
  projects: [] as unknown[],
  ensureScratch: vi.fn(),
  handleNewThread: vi.fn(),
  toast: vi.fn(),
  router: { state: { location: { pathname: "/draft/first" } } },
}));

vi.mock("@tanstack/react-router", () => ({ useRouter: () => mocks.router }));
vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.environments }),
}));
vi.mock("~/state/entities", () => ({
  useProjects: () => mocks.projects,
  useThreadShells: () => [],
}));
vi.mock("~/state/projects", () => ({ projectEnvironment: {} }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => mocks.ensureScratch }));
vi.mock("~/hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => mocks.handleNewThread,
}));
vi.mock("~/components/ui/toast", () => ({
  stackedThreadToast: (value: unknown) => value,
  toastManager: { add: mocks.toast },
}));

import { DraftHeroHeadline } from "./DraftHeroHeadline";

const environment = (id: string, label: string, scratchProjects: boolean, primary = false) => ({
  environmentId: EnvironmentId.make(id),
  label,
  entry: { target: { _tag: primary ? "PrimaryConnectionTarget" : "Remote" } },
  serverConfig: { environment: { capabilities: { scratchProjects } } },
});
const project = (id: string, title: string) => ({
  id: ProjectId.make(id),
  environmentId,
  title,
  workspaceRoot: "/" + id,
  createdAt: "2026-12-23T00:00:00Z",
  updatedAt: "2026-12-23T00:00:00Z",
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.environments = [environment("local", "Laptop", true, true)];
  mocks.projects = [project("alpha", "Alpha"), project(scratchId, "No project")];
  mocks.ensureScratch.mockReset().mockResolvedValue(AsyncResult.success({ projectId: scratchId }));
  mocks.handleNewThread.mockReset().mockResolvedValue({});
  mocks.toast.mockReset();
  mocks.router.state.location.pathname = "/draft/first";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = async (projectId = "alpha", title = "Alpha") => {
  await act(async () =>
    root.render(
      <DraftHeroHeadline
        activeProjectRef={{ environmentId, projectId: ProjectId.make(projectId) }}
        activeProjectTitle={title}
      />,
    ),
  );
  await act(async () => host.querySelector("button")!.click());
};
const items = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].map(
    (item) => item.textContent,
  );
const choose = (text: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === text)!
      .click(),
  );

it("moves the draft to No project and keeps its content", async () => {
  await open();
  expect(items()).toEqual(["Alpha", "No project", "New project"]);
  await choose("No project");
  expect(mocks.ensureScratch).toHaveBeenCalledWith({ environmentId, input: {} });
  expect(mocks.handleNewThread).toHaveBeenCalledWith(
    { environmentId, projectId: scratchId },
    { replace: true, carryComposerContent: true },
  );
});

it("does not move another draft when the user leaves while the folder is created", async () => {
  mocks.ensureScratch.mockImplementation(async () => {
    mocks.router.state.location.pathname = "/draft/second";
    return AsyncResult.success({ projectId: scratchId });
  });
  await open();
  await choose("No project");
  expect(mocks.ensureScratch).toHaveBeenCalledOnce();
  expect(mocks.handleNewThread).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("leaves the draft in place and explains a failed folder", async () => {
  mocks.ensureScratch.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("Disk is full"))));
  await open();
  await choose("No project");
  expect(mocks.handleNewThread).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Could not open No project", description: "Disk is full" }),
  );
});

it("names the machine when several can hold the thread", async () => {
  mocks.environments = [
    environment("server", "Server", true),
    environment("old", "Old", false),
    ...mocks.environments,
  ];
  await open();
  expect(items()).toEqual(["Alpha", "No project on Laptop", "No project on Server", "New project"]);
});

it("hides the item on a draft that already has no project", async () => {
  await open(scratchId, "No project");
  expect(items()).toEqual(["Alpha", "New project"]);
});

it("hides the item on servers without the capability", async () => {
  mocks.environments = [environment("local", "Laptop", false, true)];
  mocks.projects = [project("alpha", "Alpha")];
  await open();
  expect(items()).toEqual(["Alpha", "New project"]);
});
