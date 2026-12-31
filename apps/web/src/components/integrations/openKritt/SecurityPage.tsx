import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@notcodex/contracts/baseSchemas";
import type { OpenKrittScan } from "@notcodex/contracts/integrations/openKritt";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowLeftIcon, PlusIcon, ShieldIcon } from "lucide-react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { useProjects } from "../../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../../state/environments";
import { useEnvironmentQuery } from "../../../state/query";
import { PageEmptyState } from "../../PageEmptyState";
import { RelativeTime } from "../../RelativeTime";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SidebarInset } from "../../ui/sidebar";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { NewScanForm } from "./NewScanForm";
import { scanStatus } from "./openKritt.logic";
import { ScanDetails } from "./ScanDetails";
import { openKrittEnvironment } from "./state";

/** The security scans of one project, what they found, and a form to start one. */
export function SecurityPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/security" });
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connected = environments.filter(({ connection }) => connection.phase === "connected");
  const environment =
    search.env === undefined
      ? (connected.find(({ environmentId }) => environmentId === primaryEnvironmentId) ??
        connected[0])
      : connected.find(({ environmentId }) => environmentId === search.env);
  const environmentId = environment?.environmentId;
  const projects = useProjects().filter(
    (candidate) =>
      candidate.environmentId === environmentId &&
      (candidate.archivedAt == null || candidate.id === search.project),
  );
  const project =
    projects.find(({ id }) => id === search.project) ??
    (projects.length === 1 ? projects[0] : undefined);

  return (
    <SidebarInset
      {...workspaceAreaProps("security", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            <T context="page with the security scans">Security</T>
          </h1>
          {connected.length > 1 ? (
            <Select
              value={environmentId ?? null}
              onValueChange={(env: EnvironmentId | null) => {
                if (env !== null) void navigate({ to: "/security", search: { env } });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-56 max-sm:hidden"
                aria-label={gt({ context: "a Not Codex server to pick" })`Environment`}
              >
                <SelectValue>{environment?.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((candidate) => (
                  <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {projects.length === 0 ? null : (
            <Select
              value={project?.id ?? null}
              onValueChange={(id: string | null) => {
                if (id !== null) {
                  void navigate({ to: "/security", search: { env: environmentId, project: id } });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Project`}>
                <SelectValue placeholder={gt`Select a project`}>{project?.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map(({ id, title }) => (
                  <SelectItem key={id} value={id}>
                    {title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
        </WorkspacePageHeader>
        {environmentId === undefined ? (
          <Centered>
            <PageEmptyState
              icon={<ShieldIcon />}
              title={gt`This environment is not connected`}
              description={gt`Its scans show again when it reconnects.`}
            />
          </Centered>
        ) : project === undefined ? (
          <Centered>
            <PageEmptyState
              icon={<ShieldIcon />}
              title={gt`Select a project`}
              description={gt`Each project has its own security scans.`}
            />
          </Centered>
        ) : (
          <ProjectScans
            key={`${environmentId}:${project.id}`}
            environmentId={environmentId}
            projectId={project.id}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function Centered({ children }: { readonly children: React.ReactNode }) {
  return <div className="flex min-h-0 flex-1 items-center justify-center p-6">{children}</div>;
}

function ProjectScans({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/security" });
  const status = useEnvironmentQuery(openKrittEnvironment.status({ environmentId, input: {} }));
  const query = useEnvironmentQuery(
    openKrittEnvironment.scans({ environmentId, input: { projectId } }),
  );
  const mayLaunch = useAtomValue(openKrittEnvironment.launch.permissionAtom(environmentId));
  const place = { env: environmentId, project: projectId };
  const scans = query.data?.scans;
  const enabled = status.data?.settings.enabled === true;
  const problem = query.error ?? status.data?.problem ?? null;

  if (scans === undefined || status.data === null) {
    const failure = query.error ?? status.error;
    return (
      <p
        className={cn(
          "p-6 text-sm",
          failure === null ? "text-muted-foreground" : "text-destructive-foreground",
        )}
        role={failure === null ? "status" : "alert"}
      >
        {failure ?? gt`Loading scans…`}
      </p>
    );
  }
  if (!enabled && scans.length === 0) {
    return (
      <Centered>
        <PageEmptyState
          icon={<ShieldIcon />}
          title={gt`Open Kritt is off`}
          description={gt`Open Kritt is a separate program that finds security problems in code. Connect your server to scan this project.`}
        >
          <Button size="sm" render={<Link to="/settings/agent-integrations" hash="open-kritt" />}>
            <T>Set up Open Kritt</T>
          </Button>
        </PageEmptyState>
      </Centered>
    );
  }
  const opensForm = search.new === true && enabled && mayLaunch;
  const showsRight = opensForm || search.scan !== undefined;
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={gt`Security scans`}
        className={cn(
          "min-h-0 w-full space-y-2 overflow-y-auto p-2 md:w-80 md:shrink-0 md:border-e",
          showsRight && "max-md:hidden",
        )}
      >
        <Button
          size="sm"
          className="w-full"
          disabled={!enabled || !mayLaunch}
          render={<Link to="/security" search={{ ...place, new: true }} />}
        >
          <PlusIcon />
          <T>New scan</T>
        </Button>
        {problem === null ? null : (
          <p className="px-3 text-xs text-destructive-foreground" role="alert">
            {problem}
          </p>
        )}
        {scans.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">
            <T>No scans yet.</T>
          </p>
        ) : (
          <ul className="space-y-0.5">
            {scans.map((scan) => (
              <ScanRow
                key={scan.runId}
                scan={scan}
                place={place}
                selected={!opensForm && scan.runId === search.scan}
              />
            ))}
          </ul>
        )}
      </nav>
      <div className={cn("min-h-0 min-w-0 flex-1 overflow-y-auto", !showsRight && "max-md:hidden")}>
        {showsRight ? (
          <Button
            size="sm"
            variant="ghost"
            className="m-2 md:hidden"
            render={<Link to="/security" search={place} />}
          >
            <ArrowLeftIcon />
            <T context="back to the list of security scans">All scans</T>
          </Button>
        ) : null}
        {opensForm ? (
          <NewScanForm
            key={search.scan ?? "new"}
            environmentId={environmentId}
            projectId={projectId}
            scans={scans}
            rescanOf={scans.find(({ runId }) => runId === search.scan) ?? null}
            onLaunched={query.refresh}
          />
        ) : search.scan === undefined ? (
          <p className="p-6 text-sm text-muted-foreground">
            <T>Select a scan to see what it found.</T>
          </p>
        ) : (
          <ScanDetails
            key={search.scan}
            environmentId={environmentId}
            runId={search.scan}
            findingId={search.finding}
          />
        )}
      </div>
    </div>
  );
}

function ScanRow({
  scan,
  place,
  selected,
}: {
  readonly scan: OpenKrittScan;
  readonly place: { readonly env: EnvironmentId; readonly project: ProjectId };
  readonly selected: boolean;
}) {
  const m = useMessages();
  const { label, badge } = scanStatus(scan);
  return (
    <li>
      <Link
        to="/security"
        search={{ ...place, scan: scan.runId }}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "block rounded-md px-3 py-2 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selected && "bg-accent",
        )}
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm">
            {scan.source.commitSha === null ? (
              <T context="copy of project files that was scanned">Snapshot</T>
            ) : (
              <T>
                Commit <Var>{scan.source.commitSha.slice(0, 7)}</Var>
              </T>
            )}
          </span>
          <Badge size="sm" variant={badge}>
            {m(label)}
          </Badge>
        </span>
        <span className="flex gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {scan.findingCount === null ? null : (
              <T>
                Findings: <Var>{scan.findingCount}</Var>
              </T>
            )}
          </span>
          <RelativeTime timestamp={scan.createdAt} />
        </span>
      </Link>
    </li>
  );
}
