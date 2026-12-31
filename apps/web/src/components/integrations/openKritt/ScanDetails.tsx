import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import type {
  OpenKrittFinding,
  OpenKrittLaunchPolicy,
  OpenKrittScan,
} from "@notcodex/contracts/integrations/openKritt";
import { isFinishedIntegrationRun } from "@notcodex/contracts/integrations/runs";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CircleStopIcon,
  ExternalLinkIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { cn, randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { integrationEnvironment } from "../state";
import { FindingDetails } from "./FindingDetails";
import {
  comparisonReason,
  CONCLUSIONS,
  locationText,
  scanStatus,
  SEVERITIES,
} from "./openKritt.logic";
import { openKrittEnvironment } from "./state";

/** One scan: what it does, what it found, and how it compares with the scan that it repeats. */
export function ScanDetails({
  environmentId,
  runId,
  findingId,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly findingId: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(openKrittEnvironment.scan({ environmentId, input: { runId } }));
  const run = useEnvironmentQuery(
    integrationEnvironment.run({ environmentId, input: { id: runId } }),
  );
  const scan = query.data;
  if (scan === null) {
    return (
      <p
        className={cn(
          "p-6 text-sm",
          query.error === null ? "text-muted-foreground" : "text-destructive-foreground",
        )}
        role={query.error === null ? "status" : "alert"}
      >
        {query.error ?? gt`Loading the scan…`}
      </p>
    );
  }
  const { label, badge } = scanStatus(scan);
  const reason = run.data?.run.failure ?? run.data?.run.waitingFor ?? null;
  return (
    <article className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 dir="auto" className="min-w-0 text-base font-semibold wrap-anywhere">
            {scan.source.commitSha === null ? gt`Snapshot of the project` : scan.source.name}
          </h2>
          <Badge variant={badge}>{m(label)}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {scan.source.commitSha === null ? null : (
            <>
              <T>
                Commit <Var>{scan.source.commitSha}</Var>
              </T>
              {" · "}
            </>
          )}
          <T>
            Model <Var>{scan.configuration.modelId}</Var>
          </T>
          {scan.configuration.scope === undefined ? null : (
            <>
              {" · "}
              <T>
                Only <Var>{scan.configuration.scope}</Var>
              </T>
            </>
          )}
        </p>
        {scan.progress === null || isFinishedIntegrationRun(scan) ? null : (
          <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
            <progress
              className="block h-1 w-full max-w-80 appearance-none overflow-hidden rounded-full bg-muted forced-colors:border [&::-moz-progress-bar]:bg-primary forced-colors:[&::-moz-progress-bar]:bg-[Highlight] [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary forced-colors:[&::-webkit-progress-value]:bg-[Highlight]"
              max={100}
              value={scan.progress}
              aria-label={gt`Progress of the scan`}
            />
            {scan.progress}%
          </div>
        )}
        {reason === null ? null : (
          <p
            className={cn(
              "text-sm",
              scan.state === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
            )}
            role="status"
          >
            {reason}
          </p>
        )}
        {scan.fieldErrors.length === 0 ? null : (
          <ul className="list-disc space-y-1 ps-5 text-sm text-destructive-foreground">
            {scan.fieldErrors.map(({ field, message }) => (
              <li key={`${field}:${message}`}>
                <code className="font-mono text-xs">{field}</code> {message}
              </li>
            ))}
          </ul>
        )}
        {scan.otherServer ? (
          <p className="text-sm text-muted-foreground">
            <T>
              This scan is on an Open Kritt server that is no longer set. Its saved results show.
            </T>
          </p>
        ) : null}
        <ScanActions
          environmentId={environmentId}
          scan={scan}
          canRetry={run.data?.operations.includes("retry") === true}
          refresh={() => {
            query.refresh();
            run.refresh();
          }}
        />
      </header>
      {scan.parentRunId === null || scan.state === "failed" || scan.state === "cancelled" ? null : (
        <Comparison environmentId={environmentId} runId={runId} />
      )}
      {scan.scanId === null ? null : (
        <Findings environmentId={environmentId} scan={scan} findingId={findingId} />
      )}
    </article>
  );
}

function ScanActions({
  environmentId,
  scan,
  canRetry,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: OpenKrittScan;
  readonly canRetry: boolean;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const mayOperate = useAtomValue(openKrittEnvironment.launch.permissionAtom(environmentId));
  const options = { reportFailure: false } as const;
  const choosePolicy = useAtomCommand(openKrittEnvironment.choosePolicy, options);
  const pause = useAtomCommand(openKrittEnvironment.pause, options);
  const cancel = useAtomCommand(integrationEnvironment.cancelRun, options);
  const resume = useAtomCommand(integrationEnvironment.resumeRun, options);
  const retry = useAtomCommand(integrationEnvironment.retryRun, options);
  // One id while this scan is shown, so that a repeated press starts one new scan.
  const [requestId] = useState(randomUUID);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { runId } = scan;
  const disabled = busy || !mayOperate;

  const act = async (command: () => ReturnType<typeof choosePolicy> | ReturnType<typeof pause>) => {
    setBusy(true);
    setProblem(null);
    const result = await command();
    setBusy(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    refresh();
  };
  const choose = (policy: OpenKrittLaunchPolicy) =>
    act(() => choosePolicy({ environmentId, input: { runId, policy } }));
  const stop = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Stop this scan? It cannot continue after that.`,
      {
        variant: "destructive",
      },
    );
    if (confirmed === true) await act(() => cancel({ environmentId, input: { id: runId } }));
  };
  const again = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Start this scan again with the same settings? Open Kritt uses its model provider again, and that can cost money.`,
    );
    if (confirmed !== true) return;
    setBusy(true);
    const result = await retry({ environmentId, input: { id: runId, requestId } });
    setBusy(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    void navigate({
      to: "/security",
      search: { env: environmentId, project: scan.projectId, scan: result.value.run.id },
    });
  };

  const active = !isFinishedIntegrationRun(scan);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {active && scan.resolution === "policy-required" ? (
          <>
            <Button size="sm" disabled={disabled} onClick={() => void choose("queue")}>
              <T>Wait for the other scan</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void choose("immediate")}
            >
              <PlayIcon />
              <T>Start now, next to the other scan</T>
            </Button>
          </>
        ) : null}
        {active && scan.status === "paused" ? (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => void act(() => resume({ environmentId, input: { id: runId } }))}
          >
            <PlayIcon />
            <T context="resume a paused scan">Continue</T>
          </Button>
        ) : null}
        {scan.canPause ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void act(() => pause({ environmentId, input: { runId } }))}
          >
            <PauseIcon />
            <T context="pause a scan">Pause</T>
          </Button>
        ) : null}
        {active ? (
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={disabled}
            onClick={() => void stop()}
          >
            <CircleStopIcon />
            <T>Stop scan</T>
          </Button>
        ) : null}
        {canRetry ? (
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => void again()}>
            <RotateCcwIcon />
            <T>Scan again</T>
          </Button>
        ) : null}
        {scan.state === "succeeded" && !scan.otherServer ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            render={
              <Link
                to="/security"
                search={{ env: environmentId, project: scan.projectId, scan: runId, new: true }}
              />
            }
          >
            <RefreshCwIcon />
            <T>Check a fix with a new scan</T>
          </Button>
        ) : null}
      </div>
      {problem === null ? null : (
        <p className="text-sm text-destructive-foreground" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function Comparison({
  environmentId,
  runId,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { data } = useEnvironmentQuery(
    openKrittEnvironment.compare({ environmentId, input: { runId } }),
  );
  // A scan that was tried again after a failure has no finished scan to compare with.
  if (data === null) return null;
  const { label, badge } = CONCLUSIONS[data.conclusion];
  const reason = comparisonReason(data);
  return (
    <section className="space-y-2 rounded-lg border p-3 sm:p-4">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <T>Compared with the earlier scan</T>
        <Badge size="sm" variant={badge}>
          {m(label)}
        </Badge>
      </h3>
      {reason === null ? null : <p className="text-sm text-muted-foreground">{m(reason)}</p>}
      {(
        [
          [gt`Still there`, data.stillPresent],
          [gt`Not found again`, data.disappeared],
        ] as const
      ).map(([title, findings]) =>
        findings.length === 0 ? null : (
          <div key={title} className="space-y-1 text-sm">
            <h4 className="text-xs text-muted-foreground">{title}</h4>
            <ul className="space-y-1">
              {findings.map((finding) => (
                <li key={finding.findingId} className="wrap-anywhere">
                  {finding.type}{" "}
                  <code dir="ltr" className="font-mono text-xs text-muted-foreground">
                    {locationText(finding)}
                  </code>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
    </section>
  );
}

function Findings({
  environmentId,
  scan,
  findingId,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: OpenKrittScan;
  readonly findingId: string | undefined;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    openKrittEnvironment.findings({ environmentId, input: { runId: scan.runId } }),
  );
  const [showsCopies, setShowsCopies] = useState(false);
  if (query.data === null) {
    return query.error === null ? (
      <p className="text-sm text-muted-foreground" role="status">
        <T>Loading findings…</T>
      </p>
    ) : (
      <p className="text-sm text-destructive-foreground" role="alert">
        {query.error}
      </p>
    );
  }
  const { findings, stale, complete, scanUrl, fixes } = query.data;
  const copies = findings.filter(({ canonical }) => !canonical);
  const shown = showsCopies ? findings : findings.filter(({ canonical }) => canonical);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="flex-1 text-sm font-medium">
          <T context="security problems that a scan found">Findings</T>
        </h3>
        {copies.length === 0 ? null : (
          <Button size="xs" variant="ghost" onClick={() => setShowsCopies(!showsCopies)}>
            {showsCopies ? (
              <T>Hide repeated findings</T>
            ) : (
              <T>
                Show repeated findings (<Var>{copies.length}</Var>)
              </T>
            )}
          </Button>
        )}
        {scanUrl === null ? null : (
          <a
            href={scanUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            <T>Open in Open Kritt</T>
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        )}
      </div>
      {stale && !scan.otherServer ? (
        <p className="text-sm text-warning-foreground" role="status">
          <T>Open Kritt does not answer. These are the last findings that this server saw.</T>
        </p>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {complete ? (
            <T>This scan found nothing. That does not prove that the code is safe.</T>
          ) : (
            <T>Nothing found yet.</T>
          )}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label={gt`Findings`}>
          {shown.map((finding) => (
            <FindingRow
              key={finding.id}
              environmentId={environmentId}
              scan={scan}
              finding={finding}
              open={finding.id === findingId}
            >
              <FindingDetails
                environmentId={environmentId}
                scan={scan}
                finding={finding}
                threadIds={fixes.flatMap((fix) =>
                  fix.findingId === finding.id ? fix.threadId : [],
                )}
                onFixStarted={query.refresh}
              />
            </FindingRow>
          ))}
        </ul>
      )}
    </section>
  );
}

function FindingRow({
  environmentId,
  scan,
  finding,
  open,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: OpenKrittScan;
  readonly finding: OpenKrittFinding;
  readonly open: boolean;
  readonly children: React.ReactNode;
}) {
  const m = useMessages();
  const { label, badge } = SEVERITIES[finding.severity];
  return (
    <li>
      <Link
        to="/security"
        search={{
          env: environmentId,
          project: scan.projectId,
          scan: scan.runId,
          finding: open ? undefined : finding.id,
        }}
        replace
        aria-expanded={open}
        className={cn(
          "block p-3 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          open && "bg-accent/50",
        )}
      >
        <span className="flex items-center gap-2">
          <Badge size="sm" variant={badge}>
            {m(label)}
          </Badge>
          <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
            {finding.type}
          </span>
          {finding.canonical ? null : (
            <Badge size="sm" variant="outline">
              <T context="the same security problem was found before">Repeated</T>
            </Badge>
          )}
        </span>
        <span dir="auto" className="mt-1 line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
          {finding.summary}
        </span>
        <code dir="ltr" className="block truncate font-mono text-xs text-muted-foreground">
          {locationText(finding.location)}
        </code>
      </Link>
      {open ? children : null}
    </li>
  );
}
