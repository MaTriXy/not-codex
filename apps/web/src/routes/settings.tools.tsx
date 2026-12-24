import { createFileRoute } from "@tanstack/react-router";
import { DeviceSettingsPanel } from "../components/settings/SettingsPanels";
import { ToolsSettingsPanel } from "../components/settings/ToolsSettingsPanel";

export const Route = createFileRoute("/settings/tools")({
  component: () => <DeviceSettingsPanel Panel={ToolsSettingsPanel} />,
});
