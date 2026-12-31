import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import { IntegrationId } from "@notcodex/contracts/integrations/base";
import {
  IntegrationRunState,
  type IntegrationRun,
  type IntegrationRunCursor,
} from "@notcodex/contracts/integrations/runs";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, BlocksIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { PageEmptyState } from "../PageEmptyState";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { IntegrationRunDetails } from "./IntegrationRunDetails";
import { INTEGRATION_NAMES } from "./integrationUi";
import { RUN_STATES } from "./runs.logic";
import { integrationEnvironment } from "./state";

interface RunFilter {
  readonly source?: IntegrationId;
  readonly state?: IntegrationRunState;
}

export function IntegrationRunsPage() {
  const gt = useGT();
  const m = useMessages();
  const search = useSearch({ from: "/_chat/integration-runs" });
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const [filter, setFilter] = useState<RunFilter>({});
  const connected = environments.filter(({ connection }) => connection.phase === "connected");
  const environment =
    search.env === undefined
      ? (connected.find(({ environmentId }) => environmentId === primaryEnvironmentId) ??
        connected[0])
      : environments.find(({ environmentId }) => environmentId === search.env);
  const reachable = environment?.connection.phase === "connected";
  const open = (run?: string) =>
    void navigate({
      to: "/integration-runs",
      search: { env: environment?.environmentId, run },
    });

  return (
    <SidebarInset
      {...workspaceAreaProps("integration-runs", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            <T>Integration runs</T>
          </h1>
          <Select<IntegrationId | "all">
            value={filter.source ?? "all"}
            onValueChange={(value) =>
              setFilter(({ source: _, ...rest }) =>
                value === null || value === "all" ? rest : { ...rest, source: value },
              )
            }
          >
            <SelectTrigger size="sm" className="w-auto max-sm:hidden" aria-label={gt`Integration`}>
              <SelectValue>
                {filter.source === undefined
                  ? gt`All integrations`
                  : INTEGRATION_NAMES[filter.source]}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{gt`All integrations`}</SelectItem>
              {IntegrationId.literals.map((id) => (
                <SelectItem key={id} value={id}>
                  {INTEGRATION_NAMES[id]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select<IntegrationRunState | "all">
            value={filter.state ?? "all"}
            onValueChange={(value) =>
              setFilter(({ state: _, ...rest }) =>
                value === null || value === "all" ? rest : { ...rest, state: value },
              )
            }
          >
            <SelectTrigger
              size="sm"
              className="w-auto"
              aria-label={gt({ context: "filter runs by their state" })`State`}
            >
              <SelectValue>
                {filter.state === undefined
                  ? gt({ context: "filter runs by their state" })`All states`
                  : m(RUN_STATES[filter.state].label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">
                {gt({ context: "filter runs by their state" })`All states`}
              </SelectItem>
              {IntegrationRunState.literals.map((state) => (
                <SelectItem key={state} value={state}>
                  {m(RUN_STATES[state].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {connected.length > 1 ? (
            <Select
              value={environment?.environmentId ?? null}
              onValueChange={(env: EnvironmentId | null) => {
                if (env !== null) void navigate({ to: "/integration-runs", search: { env } });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-56"
                aria-label={gt({ context: "a Not Codex server to pick" })`Environment`}
              >
                <SelectValue>{environment?.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </WorkspacePageHeader>
        {environment === undefined || !reachable ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <PageEmptyState
              icon={<BlocksIcon />}
              title={gt`This environment is not connected`}
              description={gt`Its runs show again when it reconnects.`}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <nav
              aria-label={gt`Integration runs`}
              className={cn(
                "min-h-0 w-full overflow-y-auto p-2 md:w-80 md:shrink-0 md:border-e",
                search.run !== undefined && "max-md:hidden",
              )}
            >
              <RunRows
                key={`${environment.environmentId}:${filter.source}:${filter.state}`}
                environmentId={environment.environmentId}
                filter={filter}
                cursor={null}
                selected={search.run}
              />
            </nav>
            <div
              className={cn(
                "min-h-0 min-w-0 flex-1 overflow-y-auto",
                search.run === undefined && "max-md:hidden",
              )}
            >
              {search.run === undefined ? (
                <p className="p-6 text-sm text-muted-foreground">
                  <T>Select a run to see what it did.</T>
                </p>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="m-2 md:hidden"
                    onClick={() => open()}
                  >
                    <ArrowLeftIcon />
                    <T context="back to the list of runs">All runs</T>
                  </Button>
                  <IntegrationRunDetails
                    key={`${environment.environmentId}:${search.run}`}
                    environmentId={environment.environmentId}
                    runId={search.run}
                    onOpenRun={open}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

/** One page of runs. The next page renders under it once the user asks for it. */
function RunRows({
  environmentId,
  filter,
  cursor,
  selected,
}: {
  readonly environmentId: EnvironmentId;
  readonly filter: RunFilter;
  readonly cursor: IntegrationRunCursor | null;
  readonly selected: string | undefined;
}) {
  const gt = useGT();
  const [showsMore, setShowsMore] = useState(false);
  const query = useEnvironmentQuery(
    integrationEnvironment.runs({
      environmentId,
      input: { ...filter, ...(cursor === null ? {} : { cursor }), limit: 50 },
    }),
  );
  if (query.data === null) {
    return (
      <p
        className={cn(
          "p-3 text-sm",
          query.error === null ? "text-muted-foreground" : "text-destructive-foreground",
        )}
        role={query.error === null ? "status" : "alert"}
      >
        {query.error ?? gt`Loading runs…`}
      </p>
    );
  }
  const { runs, nextCursor } = query.data;
  if (runs.length === 0 && Object.keys(filter).length > 0 && cursor === null) {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        <T>No runs match these filters.</T>
      </p>
    );
  }
  if (runs.length === 0 && cursor === null) {
    return (
      <PageEmptyState
        className="px-3 py-12"
        icon={<BlocksIcon />}
        title={gt`No runs yet`}
        description={gt`Loops and security scans that you start show here.`}
      >
        <Button size="sm" render={<Link to="/settings/agent-integrations" hash="monkey-d-loopy" />}>
          <T>Start a loop</T>
        </Button>
      </PageEmptyState>
    );
  }
  return (
    <>
      <ul className="space-y-0.5">
        {runs.map((run) => (
          <RunRow
            key={run.id}
            environmentId={environmentId}
            run={run}
            selected={run.id === selected}
          />
        ))}
      </ul>
      {nextCursor === null ? null : showsMore ? (
        <RunRows
          environmentId={environmentId}
          filter={filter}
          cursor={nextCursor}
          selected={selected}
        />
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1 w-full"
          onClick={() => setShowsMore(true)}
        >
          <T>Show older runs</T>
        </Button>
      )}
    </>
  );
}

function RunRow({
  environmentId,
  run,
  selected,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: IntegrationRun;
  readonly selected: boolean;
}) {
  const m = useMessages();
  const { label, badge } = RUN_STATES[run.state];
  return (
    <li>
      <Link
        to="/integration-runs"
        search={{ env: environmentId, run: run.id }}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "block rounded-md px-3 py-2 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selected && "bg-accent",
        )}
      >
        <span className="flex items-center gap-2">
          <span dir="auto" className="min-w-0 flex-1 truncate text-sm">
            {run.title}
          </span>
          <Badge size="sm" variant={badge}>
            {m(label)}
          </Badge>
        </span>
        <span className="flex gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{INTEGRATION_NAMES[run.source]}</span>
          <RelativeTime timestamp={run.createdAt} />
        </span>
      </Link>
    </li>
  );
}
