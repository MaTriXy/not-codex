import type {
  IntegrationRunEventKind,
  IntegrationRunState,
} from "@notcodex/contracts/integrations/runs";
import { msg, type Msg } from "gt-react";

type RunBadgeVariant = "outline" | "info" | "warning" | "success" | "error";

export const RUN_STATES: Readonly<
  Record<IntegrationRunState, { readonly label: string | Msg; readonly badge: RunBadgeVariant }>
> = {
  queued: { label: msg({ context: "state of a run" })`Queued`, badge: "outline" },
  running: { label: msg({ context: "state of a run" })`Running`, badge: "info" },
  waiting: { label: msg({ context: "state of a run" })`Waiting for you`, badge: "warning" },
  interrupted: { label: msg({ context: "state of a run" })`Interrupted`, badge: "warning" },
  succeeded: { label: msg({ context: "state of a run" })`Done`, badge: "success" },
  failed: { label: msg({ context: "state of a run" })`Failed`, badge: "error" },
  cancelled: { label: msg({ context: "state of a run" })`Stopped`, badge: "outline" },
};

export const RUN_EVENTS: Readonly<Record<IntegrationRunEventKind, string | Msg>> = {
  queued: msg({ context: "event in a run's history" })`Created`,
  started: msg({ context: "event in a run's history" })`Started`,
  resumed: msg({ context: "event in a run's history" })`Continued`,
  waiting: msg({ context: "event in a run's history" })`Asked you a question`,
  interrupted: msg({ context: "event in a run's history" })`Interrupted by a server stop`,
  succeeded: msg({ context: "event in a run's history" })`Done`,
  failed: msg({ context: "event in a run's history" })`Failed`,
  cancelled: msg({ context: "event in a run's history" })`Stopped`,
};

export interface IntegrationRunsSearch {
  readonly env?: string | undefined;
  readonly run?: string | undefined;
}

export const readIntegrationRunsSearch = (raw: Record<string, unknown>): IntegrationRunsSearch => {
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" && value.length <= 200 ? value : undefined;
  // Always set, so that a bad value in the address does not fall through from the raw search.
  return { env: text(raw.env), run: text(raw.run) };
};
