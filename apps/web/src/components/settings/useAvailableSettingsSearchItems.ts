import { useRouter } from "@tanstack/react-router";
import { scrollToSettingsTarget } from "./settingsLayout";
import { useCallback, useMemo } from "react";
import { AuthAccessWriteScope } from "@notcodex/contracts";

import { HOSTED_APP_CHANNEL } from "../../branding";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { usePrimarySessionState } from "../../environments/primary";
import { useThreadSettlementSettings, usePrimarySettings } from "../../hooks/useSettings";
import { isMacOsDesktop, isWindowsPlatform } from "../../lib/utils";
import { desktopWslStateAtom } from "../../state/desktopWslState";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { isWslSettingsRowVisible } from "./ConnectionsSettings.logic";
import { filterAvailableSettingsSearchItems, type SettingsSearchItem } from "./settingsSearch";

export function useAvailableSettingsSearchItems() {
  const primary = usePrimaryEnvironmentId() !== null;
  const { environments } = useEnvironments();
  const device = environments.some(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const session = usePrimarySessionState().data;
  const bridge = typeof window !== "undefined" ? window.desktopBridge : undefined;
  const desktop = Boolean(bridge);
  const windows = isWindowsPlatform(typeof navigator === "undefined" ? "" : navigator.platform);
  const macos = typeof navigator !== "undefined" && isMacOsDesktop(navigator);
  const manage =
    desktop || Boolean(session?.authenticated && session.scopes?.includes(AuthAccessWriteScope));
  const state = useEnvironmentQuery(desktop && windows ? desktopWslStateAtom : null);
  const wsl = isWslSettingsRowVisible({ state: state.data, error: state.error });
  const worktrees = usePrimarySettings((settings) => settings.defaultThreadEnvMode === "worktree");
  const { sidebarV2Enabled: settlement, policy, serverManaged } = useThreadSettlementSettings();
  const days = settlement && policy.afterDays !== null;
  const delay = settlement && serverManaged;
  const preview = Boolean(bridge?.preview);
  return useMemo(
    () =>
      filterAvailableSettingsSearchItems({
        primary,
        device,
        desktop,
        windows,
        macos,
        manage,
        wsl,
        worktrees,
        settlement,
        days,
        delay,
        preview,
        updates: desktop || Boolean(HOSTED_APP_CHANNEL),
        cloud: hasCloudPublicConfig(),
      }),
    [
      primary,
      device,
      desktop,
      windows,
      macos,
      manage,
      wsl,
      worktrees,
      settlement,
      days,
      delay,
      preview,
    ],
  );
}

export function useNavigateToSetting() {
  const router = useRouter();
  return useCallback(
    async (item: SettingsSearchItem) => {
      const { pathname, hash } = router.state.location;
      if (pathname === item.to && hash === item.id && scrollToSettingsTarget(item.id)) return;
      await router.navigate({
        to: item.to,
        hash: item.id,
        replace: pathname.startsWith("/settings/"),
        hashScrollIntoView: false,
      });
    },
    [router],
  );
}
