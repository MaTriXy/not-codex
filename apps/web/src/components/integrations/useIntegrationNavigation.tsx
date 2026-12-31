import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BlocksIcon, ShieldIcon } from "lucide-react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useEnvironmentQuery } from "../../state/query";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { integrationEnvironment } from "./state";

/** Sidebar links to the pages of the integrations that are on. The list is read once, not polled. */
export function useIntegrationNavigation() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const [hidden] = useHiddenNavigationEntries();
  const list = useEnvironmentQuery(
    environmentId === null ? null : integrationEnvironment.list({ environmentId, input: {} }),
  );
  const isOn = (id: "monkey-d-loopy" | "open-kritt") =>
    list.data?.integrations.some((entry) => entry.id === id && entry.state !== "disabled") === true;
  return [
    {
      entry: "integrationRuns" as const,
      isOn: isOn("monkey-d-loopy"),
      icon: <BlocksIcon />,
      label: gt`Integration runs`,
      open: () => void navigate({ to: "/integration-runs" }),
    },
    {
      entry: "security" as const,
      isOn: isOn("open-kritt"),
      icon: <ShieldIcon />,
      label: gt({ context: "page with the security scans" })`Security`,
      open: () => void navigate({ to: "/security" }),
    },
  ].filter((item) => item.isOn && !hidden.includes(item.entry));
}
