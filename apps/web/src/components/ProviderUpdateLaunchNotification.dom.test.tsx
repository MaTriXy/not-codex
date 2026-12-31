// @vitest-environment happy-dom
import {
  type EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@notcodex/contracts";
import { AsyncResult } from "effect/unstable/reactivity";
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { LocalEnvironmentUpdateGroup } from "./ProviderUpdateLaunchNotification.logic";

const state = vi.hoisted(() => ({
  hasSecondary: false,
  providers: [] as unknown[],
  groups: [] as unknown[],
  navigate: vi.fn(),
  updateProvider: vi.fn(),
  listeners: new Set<() => void>(),
}));

function useMockState<K extends "providers" | "groups">(key: K) {
  return useSyncExternalStore(
    (onChange) => {
      state.listeners.add(onChange);
      return () => state.listeners.delete(onChange);
    },
    () => state[key],
  );
}

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  useParams: () => null,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => useMockState("providers") }));
vi.mock("~/state/server", () => ({
  primaryServerProvidersAtom: Symbol("providers"),
  serverEnvironment: { updateProvider: Symbol("updateProvider") },
}));
vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({
    environments: state.hasSecondary ? [{ entry: { target: "local" } }] : [],
  }),
  usePrimaryEnvironment: () => ({ environmentId: "env-primary" }),
}));
vi.mock("~/connection/desktopLocal", () => ({ isDesktopLocalConnectionTarget: () => true }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.updateProvider }));
vi.mock("~/composerDraftStore", () => ({ useComposerDraftStore: () => null }));
vi.mock("./ProviderUpdateLaunchNotification.environments", () => ({
  useLocalEnvironmentUpdateGroups: () => ({
    groups: useMockState("groups"),
    isAnySettling: false,
  }),
}));

const DAY_MS = 24 * 60 * 60_000;
const STORAGE_KEY = "notcodex:provider-update-dismissals:v1";
const start = Date.parse("2026-12-31T10:00:00.000Z");

function provider(
  driver: string,
  latestVersion: string,
  currentVersion: string | null = "1.0.0",
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: currentVersion,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-31T09:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion,
      latestVersion,
      updateCommand: `update ${driver}`,
      canUpdate: true,
      checkedAt: "2026-12-31T09:00:00.000Z",
      message: null,
    },
  };
}

function group(id: string, label: string, providers: ServerProvider[]) {
  return {
    environmentId: id as EnvironmentId,
    label,
    isPrimary: id === "env-primary",
    isSettling: false,
    candidates: providers as LocalEnvironmentUpdateGroup["candidates"],
    providers,
  } satisfies LocalEnvironmentUpdateGroup;
}

let host: HTMLDivElement;
let root: Root;

/** Loads fresh modules, like a page reload. Local storage stays. */
async function openApp() {
  vi.resetModules();
  const { ToastProvider } = await import("./ui/toast");
  const { ProviderUpdateLaunchNotification } = await import("./ProviderUpdateLaunchNotification");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  // The toast layer listens only after it has mounted, so mount it first.
  await act(async () => root.render(<ToastProvider>{null}</ToastProvider>));
  await act(async () => {
    root.render(
      <ToastProvider>
        <ProviderUpdateLaunchNotification />
      </ToastProvider>,
    );
  });
  await settle();
}

async function serverSends(next: Partial<Pick<typeof state, "providers" | "groups">>) {
  await act(async () => {
    Object.assign(state, next);
    for (const listener of state.listeners) listener();
  });
  await settle();
}

async function closeApp() {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
}

async function settle(ms = 1_000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const notices = () =>
  [...document.querySelectorAll('[data-slot="toast-title"]')].filter(
    (title) => !title.closest("[data-ending-style]"),
  );
const noticeText = () => document.querySelector('[data-slot="toast-description"]')?.textContent;
const button = (name: string) => {
  const match = [...document.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
  );
  if (!match) throw new Error(`No button named ${name}`);
  return match;
};
async function click(name: string) {
  await act(async () => button(name).click());
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  state.hasSecondary = false;
  state.navigate.mockReset();
  state.updateProvider.mockReset();
  state.providers = [provider("codex", "1.1.0"), provider("cursor", "2.0.0", null)];
  state.groups = [];
});
afterEach(async () => {
  await closeApp();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("single environment notice", () => {
  it("shows the current and the new version for each provider", async () => {
    await openApp();
    expect(notices()).toHaveLength(1);
    expect(noticeText()).toContain("Codex v1.0.0 to v1.1.0");
    expect(noticeText()).toContain("Cursor v2.0.0 (current version unknown)");
  });

  it.each(["Later", "Dismiss notification"])(
    "%s hides the notice for one day, then shows it again",
    async (name) => {
      await openApp();
      await click(name);
      expect(notices()).toHaveLength(0);
      await settle(DAY_MS - 10_000);
      expect(notices()).toHaveLength(0);
      await settle(10_000);
      expect(notices()).toHaveLength(1);
    },
  );

  it("keeps Later over a reload", async () => {
    await openApp();
    await click("Later");
    await closeApp();
    vi.setSystemTime(start + DAY_MS / 2);
    await openApp();
    expect(notices()).toHaveLength(0);
    await closeApp();
    vi.setSystemTime(start + DAY_MS + 10_000);
    await openApp();
    expect(notices()).toHaveLength(1);
  });

  it("skips these versions for good and shows a newer one alone", async () => {
    await openApp();
    await click("Skip these versions");
    await closeApp();
    vi.setSystemTime(start + 400 * DAY_MS);
    await openApp();
    expect(notices()).toHaveLength(0);

    await serverSends({
      providers: [provider("codex", "1.2.0"), provider("cursor", "2.0.0", null)],
    });
    expect(notices()).toHaveLength(1);
    expect(noticeText()).toContain("Codex v1.0.0 to v1.2.0");
    expect(noticeText()).not.toContain("Cursor");
    expect(button("Skip this version")).toBeTruthy();
  });

  it("does not count opening settings as Later", async () => {
    await openApp();
    await click("Settings");
    expect(notices()).toHaveLength(0);
    expect(state.navigate).toHaveBeenCalledWith({ to: "/settings/providers" });
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("honors a stored dismissal from an older version", async () => {
    localStorage.setItem(STORAGE_KEY, '{"keys":["codex:1.1.0|cursor:2.0.0"]}');
    await openApp();
    expect(notices()).toHaveLength(0);
  });

  it("recovers from damaged stored data", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY, '{"keys":7}');
    await openApp();
    expect(notices()).toHaveLength(1);
    await click("Later");
    expect(notices()).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).laterUntil).toHaveProperty([
      "codex:1.1.0",
    ]);
    errors.mockRestore();
  });

  it("updates only the providers in the notice", async () => {
    localStorage.setItem(STORAGE_KEY, '{"keys":["cursor:2.0.0"]}');
    state.updateProvider.mockResolvedValue(
      AsyncResult.success({ providers: [provider("codex", "1.1.0")] }),
    );
    await openApp();
    await click("Update");
    expect(state.updateProvider).toHaveBeenCalledOnce();
    expect(state.updateProvider.mock.calls[0]![0].input.instanceId).toBe("codex");
  });
});

describe("notice with several environments", () => {
  beforeEach(() => {
    state.hasSecondary = true;
    state.groups = [
      group("env-primary", "Windows", [provider("codex", "1.1.0")]),
      group("env-wsl", "WSL", [provider("codex", "1.1.0", "0.9.0")]),
    ];
  });

  it("shows the versions for each environment and returns after Later", async () => {
    await openApp();
    expect(noticeText()).toContain("WindowsCodex v1.0.0 to v1.1.0");
    expect(noticeText()).toContain("WSLCodex v0.9.0 to v1.1.0");
    await click("Later");
    expect(notices()).toHaveLength(0);
    await settle(DAY_MS);
    expect(notices()).toHaveLength(1);
  });

  it.each(["Later", "Skip this version"])(
    "%s still covers the primary environment when a second one appears or leaves",
    async (name) => {
      state.hasSecondary = false;
      state.providers = [provider("codex", "1.1.0")];
      await openApp();
      await click(name);
      await closeApp();

      // The second environment has its own copy, so only that one is offered.
      state.hasSecondary = true;
      await openApp();
      expect(notices()).toHaveLength(1);
      expect(noticeText()).toContain("WSLCodex v0.9.0 to v1.1.0");
      expect(noticeText()).not.toContain("Windows");
      await closeApp();

      localStorage.clear();
      await openApp();
      await click(name === "Later" ? name : "Skip these versions");
      await closeApp();
      state.hasSecondary = false;
      await openApp();
      expect(notices()).toHaveLength(0);
    },
  );

  it("honors a stored dismissal from an older version", async () => {
    localStorage.setItem(STORAGE_KEY, '{"keys":["env-primary=codex:1.1.0|env-wsl=codex:1.1.0"]}');
    await openApp();
    expect(notices()).toHaveLength(0);
  });

  it("closes the notice when another window puts it off", async () => {
    await openApp();
    await act(async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          keys: [],
          laterUntil: { "codex:1.1.0": start + DAY_MS, "env-wsl=codex:1.1.0": start + DAY_MS },
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY }));
    });
    await settle();
    expect(notices()).toHaveLength(0);
    await settle(DAY_MS);
    expect(notices()).toHaveLength(1);
  });

  it("does not put off an update that finished before the notice was closed", async () => {
    const updated = { ...provider("codex", "1.1.0", "1.1.0") };
    updated.versionAdvisory = { ...updated.versionAdvisory!, status: "current" };
    state.updateProvider.mockResolvedValue(AsyncResult.success({ providers: [updated] }));
    await openApp();
    await click("Update");
    await serverSends({
      groups: [
        { ...group("env-primary", "Windows", [updated]), candidates: [] },
        group("env-wsl", "WSL", [provider("codex", "1.1.0", "0.9.0")]),
      ],
    });
    expect(notices()).toHaveLength(1);
    await click("Later");
    expect(Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY)!).laterUntil)).toEqual([
      "env-wsl=codex:1.1.0",
    ]);
  });

  it("shows a newer version in one environment after a skip", async () => {
    await openApp();
    await click("Skip these versions");
    expect(notices()).toHaveLength(0);
    await serverSends({
      groups: [
        group("env-primary", "Windows", [provider("codex", "1.1.0")]),
        group("env-wsl", "WSL", [provider("codex", "1.2.0", "0.9.0")]),
      ],
    });
    expect(notices()).toHaveLength(1);
    expect(noticeText()).toContain("WSLCodex v0.9.0 to v1.2.0");
    expect(noticeText()).not.toContain("Windows");
  });
});
