import { useEffect, useState } from "react";

import { useAtomValue } from "@effect/atom-react";
import { primaryServerConfigAtom } from "../../state/server";
import {
  legacySettlementSettings,
  useClientSettings,
  useUpdatePrimarySettings,
} from "../../hooks/useSettings";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const AUTO_SETTLE_MIN_DAYS = 1;
const AUTO_SETTLE_MAX_DAYS = 90;
const AUTO_SETTLE_DEFAULT_DAYS = 3;

function AutoSettleDaysInput({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (days: number) => void;
}) {
  // Local draft so the field can be emptied mid-edit; the setting only moves
  // on valid input and snaps back to the persisted value on blur.
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <Input
      type="number"
      min={AUTO_SETTLE_MIN_DAYS}
      max={AUTO_SETTLE_MAX_DAYS}
      className="w-full sm:w-24"
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        // Number(), not parseInt: "3.5" must be rejected (not truncated to a
        // committed 3 while the field shows 3.5) — commit only when the
        // persisted value matches the displayed one.
        const parsed = Number(event.target.value);
        if (
          Number.isInteger(parsed) &&
          parsed >= AUTO_SETTLE_MIN_DAYS &&
          parsed <= AUTO_SETTLE_MAX_DAYS
        ) {
          onCommit(parsed);
        }
      }}
      onBlur={() => setDraft(String(value))}
      aria-label="Days of inactivity before auto-settle"
    />
  );
}

export function BetaSettingsPanel() {
  const sidebarV2Enabled = useClientSettings(
    (settings) => !settings.sidebarV2ConfiguredByUser || settings.sidebarV2Enabled,
  );
  const config = useAtomValue(primaryServerConfigAtom);
  const legacy = useClientSettings(legacySettlementSettings);
  const policy = config?.settings.threadSettlement ?? legacy;
  const {
    keepPullRequests,
    onMerge: sidebarAutoSettleOnMerge,
    afterDays: sidebarAutoSettleAfterDays,
  } = policy;
  const updateSettings = useUpdatePrimarySettings();
  const updateSettlement = (patch: Partial<typeof policy>) => {
    if (config?.environment.capabilities.threadAutoSettlement) {
      updateSettings({ threadSettlement: { ...policy, ...patch } });
    } else {
      updateSettings({
        ...(patch.onMerge !== undefined ? { sidebarAutoSettleOnMerge: patch.onMerge } : {}),
        ...(patch.afterDays !== undefined ? { sidebarAutoSettleAfterDays: patch.afterDays } : {}),
        ...(patch.keepPullRequests !== undefined
          ? { sidebarAutoSettleKeepPullRequests: patch.keepPullRequests }
          : {}),
      });
    }
  };
  return (
    <SettingsPageContainer>
      <SettingsSection title="Beta features">
        <SettingsRow
          title="Sidebar v2"
          description="One flat thread list in creation order. Active work renders as rich cards; settled threads collapse to compact rows. Settling requires an up-to-date server — on older servers threads simply stay active. Switch back any time."
          control={
            <Switch
              checked={sidebarV2Enabled}
              onCheckedChange={(checked) =>
                updateSettings({
                  sidebarV2Enabled: Boolean(checked),
                  sidebarV2ConfiguredByUser: true,
                })
              }
              aria-label="Enable the sidebar v2 beta"
            />
          }
        />
        {sidebarV2Enabled ? (
          <>
            <SettingsRow
              title="Auto-settle threads after merge"
              description="Settle idle threads when their pull request merges. Closed pull requests still settle idle threads."
              control={
                <Switch
                  checked={sidebarAutoSettleOnMerge}
                  onCheckedChange={(checked) => updateSettlement({ onMerge: checked })}
                  aria-label="Auto-settle threads after merge"
                />
              }
            />
            {config?.environment.capabilities.threadAutoSettlement && (
              <SettingsRow
                title="Keep recent threads active for one hour"
                description="Wait an hour after the last activity before a merged or closed pull request settles its thread."
                control={
                  <Switch
                    checked={policy.waitForIdle !== false}
                    onCheckedChange={(checked) => updateSettlement({ waitForIdle: checked })}
                    aria-label="Keep recent threads active for one hour"
                  />
                }
              />
            )}
            <SettingsRow
              title="Auto-settle inactive threads"
              description={
                config?.environment.capabilities.threadAutoSettlement
                  ? "The primary server settles inactive threads for all connected devices."
                  : "Settle threads after the selected number of days without activity."
              }
              control={
                <Switch
                  checked={sidebarAutoSettleAfterDays !== null}
                  onCheckedChange={(checked) =>
                    updateSettlement({
                      afterDays: checked ? AUTO_SETTLE_DEFAULT_DAYS : null,
                    })
                  }
                  aria-label="Auto-settle inactive threads"
                />
              }
            />
            {sidebarAutoSettleAfterDays !== null ? (
              <>
                <SettingsRow
                  title="Days of inactivity before auto-settle"
                  description="Any new activity un-settles a thread automatically."
                  control={
                    <AutoSettleDaysInput
                      value={sidebarAutoSettleAfterDays}
                      onCommit={(days) => updateSettlement({ afterDays: days })}
                    />
                  }
                />
                <SettingsRow
                  title="Keep threads with a PR"
                  description="Keep threads with a pull request active during inactivity. Merge and close rules still apply."
                  control={
                    <Switch
                      checked={keepPullRequests}
                      aria-label="Keep threads with a PR"
                      onCheckedChange={(checked) => updateSettlement({ keepPullRequests: checked })}
                    />
                  }
                />
              </>
            ) : null}
          </>
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
