import type { DesktopWslState } from "@notcodex/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  applyWslEnableSelection,
  isWslSettingsRowVisible,
  presentTailscaleServe,
  presentSavedBackendRowActions,
} from "./ConnectionsSettings.logic";

const baseWslState: DesktopWslState = {
  enabled: false,
  distro: null,
  available: true,
  wslOnly: true,
  distros: [],
  preflightError: null,
};

describe("applyWslEnableSelection", () => {
  it("clears WSL-only and updates the distro before enabling both backends", async () => {
    const calls: Array<string> = [];
    let persistedWslOnly = true;
    let persistedDistro: string | null = "Ubuntu";
    const setWslDistro = vi.fn(async (distro: string | null) => {
      calls.push(`setWslDistro:${distro ?? "default"}`);
      persistedDistro = distro;
      return { ...baseWslState, distro, wslOnly: persistedWslOnly };
    });
    const setWslBackendEnabled = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslBackendEnabled:${enabled}`);
      return {
        ...baseWslState,
        enabled,
        distro: persistedDistro,
        wslOnly: persistedWslOnly,
      };
    });
    const setWslOnly = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslOnly:${enabled}`);
      persistedWslOnly = enabled;
      return { ...baseWslState, distro: persistedDistro, wslOnly: enabled };
    });

    const state = await applyWslEnableSelection({
      bridge: { setWslDistro, setWslBackendEnabled, setWslOnly },
      mode: "both",
      nextDistro: "Debian",
      persistedDistro: "Ubuntu",
    });

    expect(calls).toEqual(["setWslOnly:false", "setWslDistro:Debian", "setWslBackendEnabled:true"]);
    expect(state).toMatchObject({ enabled: true, distro: "Debian", wslOnly: false });
  });

  it("stages WSL-only before enabling without rewriting an unchanged distro", async () => {
    const calls: Array<string> = [];
    let persistedWslOnly = false;
    const setWslDistro = vi.fn(async () => baseWslState);
    const setWslOnly = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslOnly:${enabled}`);
      persistedWslOnly = enabled;
      return { ...baseWslState, wslOnly: enabled };
    });
    const setWslBackendEnabled = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslBackendEnabled:${enabled}`);
      return { ...baseWslState, enabled, wslOnly: persistedWslOnly };
    });

    const state = await applyWslEnableSelection({
      bridge: { setWslDistro, setWslBackendEnabled, setWslOnly },
      mode: "wsl-only",
      nextDistro: null,
      persistedDistro: null,
    });

    expect(calls).toEqual(["setWslOnly:true", "setWslBackendEnabled:true"]);
    expect(setWslDistro).not.toHaveBeenCalled();
    expect(state).toMatchObject({ enabled: true, wslOnly: true });
  });
});

describe("presentSavedBackendRowActions", () => {
  it("offers removal alongside reconnecting environments", () => {
    expect(presentSavedBackendRowActions("reconnecting", false)).toEqual({
      showRemove: true,
      removeDisabled: false,
      removeLabel: "Remove",
      primaryDisabled: true,
      primaryLabel: "Connecting…",
      primaryAction: "connect",
    });
  });

  it("offers removal alongside failed environments", () => {
    expect(presentSavedBackendRowActions("error", false)).toEqual({
      showRemove: true,
      removeDisabled: false,
      removeLabel: "Remove",
      primaryDisabled: false,
      primaryLabel: "Connect",
      primaryAction: "connect",
    });
  });

  it("keeps connected removal presented as disconnect", () => {
    expect(presentSavedBackendRowActions("connected", true)).toEqual({
      showRemove: false,
      removeDisabled: true,
      removeLabel: "Removing…",
      primaryDisabled: true,
      primaryLabel: "Disconnecting…",
      primaryAction: "remove",
    });
  });
});

describe("presentTailscaleServe", () => {
  const local = { mode: "local-only", tailscaleServeEnabled: false } as const;
  it("offers setup before probing Tailscale in local-only mode", () => {
    expect(presentTailscaleServe(local, null)).toMatchObject({ checked: false, disabled: false });
  });
  it("waits for desktop settings and requires a detected endpoint after probing", () => {
    expect(presentTailscaleServe(null, null).disabled).toBe(true);
    expect(presentTailscaleServe({ ...local, mode: "network-accessible" }, null).disabled).toBe(
      true,
    );
  });
  it("allows disabling an enabled but disconnected service", () => {
    expect(presentTailscaleServe({ ...local, tailscaleServeEnabled: true }, null)).toEqual({
      checked: true,
      disabled: false,
      description: "Not connected",
    });
  });
  it("shows a working HTTPS address and keeps the disable action", () => {
    expect(
      presentTailscaleServe(
        { ...local, tailscaleServeEnabled: true },
        { status: "available", httpBaseUrl: "https://machine.example" },
      ),
    ).toEqual({ checked: true, disabled: false, description: "https://machine.example" });
  });
});
describe("WSL settings visibility", () => {
  it("includes recovery controls but skips unused or loading backends", () => {
    const unavailable = { ...baseWslState, available: false, wslOnly: false };
    const visible = (state: DesktopWslState | null, error: string | null = null) =>
      isWslSettingsRowVisible({ state, error });
    expect(visible(null)).toBe(false);
    expect(visible(null, "offline")).toBe(true);
    expect(visible(unavailable)).toBe(false);
    expect(visible({ ...unavailable, enabled: true })).toBe(true);
    expect(visible({ ...unavailable, wslOnly: true })).toBe(true);
    expect(visible(baseWslState)).toBe(true);
  });
});
