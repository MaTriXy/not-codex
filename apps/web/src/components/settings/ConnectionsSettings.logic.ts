import type {
  AdvertisedEndpoint,
  DesktopServerExposureState,
  DesktopBridge,
  DesktopWslState,
} from "@notcodex/contracts";
import type { EnvironmentConnectionPhase } from "@notcodex/client-runtime/connection";

type WslEnableBridge = Pick<DesktopBridge, "setWslBackendEnabled" | "setWslDistro" | "setWslOnly">;

export async function applyWslEnableSelection(input: {
  readonly bridge: WslEnableBridge;
  readonly mode: "both" | "wsl-only";
  readonly nextDistro: string | null;
  readonly persistedDistro: string | null;
}): Promise<DesktopWslState> {
  const { bridge, mode, nextDistro, persistedDistro } = input;

  // Stage every preference before enabling. The desktop only relaunches for
  // mode/distro changes while WSL is active, so the final enable observes the
  // complete selection and is the only call that may relaunch.
  await bridge.setWslOnly(mode === "wsl-only");
  if (persistedDistro !== nextDistro) {
    await bridge.setWslDistro(nextDistro);
  }
  return await bridge.setWslBackendEnabled(true);
}

export interface SavedBackendRowActions {
  readonly showRemove: boolean;
  readonly removeDisabled: boolean;
  readonly removeLabel: "Remove" | "Removing…";
  readonly primaryDisabled: boolean;
  readonly primaryLabel: "Connect" | "Connecting…" | "Disconnect" | "Disconnecting…";
  readonly primaryAction: "connect" | "remove";
}

export function presentSavedBackendRowActions(
  phase: EnvironmentConnectionPhase,
  isRemoving: boolean,
): SavedBackendRowActions {
  const isConnected = phase === "connected";
  const isConnecting = phase === "connecting" || phase === "reconnecting";

  return {
    showRemove: !isConnected,
    removeDisabled: isRemoving,
    removeLabel: isRemoving ? "Removing…" : "Remove",
    primaryDisabled: isConnecting || isRemoving,
    primaryLabel: isConnected
      ? isRemoving
        ? "Disconnecting…"
        : "Disconnect"
      : isConnecting
        ? "Connecting…"
        : "Connect",
    primaryAction: isConnected ? "remove" : "connect",
  };
}

export function presentTailscaleServe(
  state: Pick<DesktopServerExposureState, "mode" | "tailscaleServeEnabled"> | null,
  endpoint: Pick<AdvertisedEndpoint, "status" | "httpBaseUrl"> | null,
) {
  // Desktop avoids the macOS permission prompt until the user opts in.
  // An unchecked local-only server can still offer the setup dialog.
  const checked = state?.tailscaleServeEnabled === true;
  const skipped = state?.mode === "local-only" && !checked;
  const disabled = !state || (!checked && !skipped && !endpoint);
  const description =
    endpoint?.status === "available"
      ? endpoint.httpBaseUrl
      : checked
        ? "Not connected"
        : disabled
          ? "Start Tailscale to set up HTTPS access through MagicDNS."
          : "Use Tailscale Serve to expose this backend through a MagicDNS HTTPS URL.";
  return { checked, disabled, description };
}

export function isWslSettingsRowVisible(input: {
  readonly state: DesktopWslState | null;
  readonly error: string | null;
}): boolean {
  const { state, error } = input;
  return state ? state.available || state.enabled || state.wslOnly : error !== null;
}
