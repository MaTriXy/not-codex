import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type {
  IntegrationRunDetail,
  IntegrationRunOperation,
} from "@notcodex/contracts/integrations/runs";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { CircleStopIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useThreadTitle } from "../../state/threadTitles";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { INTEGRATION_NAMES } from "./integrationUi";
import { integrationUis } from "./integrationUis";
import { RUN_EVENTS, RUN_STATES } from "./runs.logic";
import { integrationEnvironment } from "./state";

/** What one run did, what it does now, and what the user can do with it. */
export function IntegrationRunDetails({
  environmentId,
  runId,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly onOpenRun: (runId: string) => void;
}) {
  const query = useEnvironmentQuery(
    integrationEnvironment.run({ environmentId, input: { id: runId } }),
  );
  if (query.data === null) {
    return query.error === null ? (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <T>Loading the run…</T>
      </p>
    ) : (
      <p className="p-6 text-sm text-destructive-foreground" role="alert">
        {query.error}
      </p>
    );
  }
  return (
    <RunReceipt
      environmentId={environmentId}
      detail={query.data}
      refresh={query.refresh}
      onOpenRun={onOpenRun}
    />
  );
}

function RunReceipt({
  environmentId,
  detail: { run, live, operations },
  refresh,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: IntegrationRunDetail;
  readonly refresh: () => void;
  readonly onOpenRun: (runId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === run.projectId,
  );
  const state = RUN_STATES[run.state];
  const RunDetails = integrationUis.find(({ id }) => id === run.source)?.RunDetails;
  const shownTime = (value: string) => formatDateTimeTimestamp(value, timestampFormat);
  return (
    <article className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 dir="auto" className="min-w-0 text-base font-semibold wrap-anywhere">
            {run.title}
          </h2>
          <Badge variant={state.badge}>{m(state.label)}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {[INTEGRATION_NAMES[run.source], project?.title, shownTime(run.createdAt)]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <RunActions
          environmentId={environmentId}
          runId={run.id}
          operations={operations}
          approves={run.state === "waiting" && run.source === "monkey-d-loopy"}
          refresh={refresh}
          onOpenRun={onOpenRun}
        />
      </header>

      {run.waitingFor === null ? null : (
        <Section title={run.source === "open-kritt" ? gt`Why it waits` : gt`The run asks`}>
          <p dir="auto" className="text-sm whitespace-pre-wrap wrap-anywhere">
            {run.waitingFor}
          </p>
        </Section>
      )}
      {run.state === "interrupted" ? (
        <p className="text-sm text-muted-foreground">
          <T>
            The server stopped while this run was active. Continue it, and finished steps are not
            done again.
          </T>
        </p>
      ) : null}
      {live === null ? null : (
        <Section title={gt`Now`}>
          <p className="text-sm" role="status">
            <T>
              Agent steps finished: <Var>{live.agentCallsCompleted}</Var> of{" "}
              <Var>{live.agentCallsStarted}</Var> started
            </T>
          </p>
          {live.needsAnswer ? (
            <p className="text-sm text-warning-foreground">
              <T>The agent asks you something. Open its thread to answer.</T>
            </p>
          ) : null}
          {live.wakesAt === null ? null : (
            <p className="text-sm text-muted-foreground">
              <T>
                The loop sleeps until <Var>{shownTime(live.wakesAt)}</Var>.
              </T>
            </p>
          )}
        </Section>
      )}
      {run.failure === null ? null : (
        <Section title={gt`Why it stopped`}>
          <p
            dir="auto"
            className="text-sm text-destructive-foreground whitespace-pre-wrap wrap-anywhere"
          >
            {run.failure}
          </p>
        </Section>
      )}
      {run.output === null ? null : (
        <Section
          title={
            run.state === "succeeded"
              ? gt({ context: "what a run returned" })`Result`
              : gt`Last answer`
          }
        >
          <div className="max-h-96 overflow-auto rounded-lg border bg-muted/30 p-3 wrap-anywhere">
            <ChatMarkdown
              text={run.output}
              cwd={undefined}
              className="text-sm"
              lineBreaks
              parseRawHtml={false}
            />
          </div>
        </Section>
      )}
      {RunDetails === undefined ? null : <RunDetails environmentId={environmentId} run={run} />}
      {run.threadIds.length === 0 ? null : (
        <Section title={gt`Threads`}>
          <ul className="space-y-1 text-sm">
            {run.threadIds.map((threadId) => (
              <RunThread key={threadId} environmentId={environmentId} threadId={threadId} />
            ))}
          </ul>
        </Section>
      )}
      <Section title={gt({ context: "events of a run, in time order" })`History`}>
        <ol className="space-y-1 text-sm">
          {run.timeline.map(({ kind, occurredAt }) => (
            <li key={`${occurredAt}:${kind}`} className="flex flex-wrap justify-between gap-x-4">
              <span>{m(RUN_EVENTS[kind])}</span>
              <time dateTime={occurredAt} className="text-muted-foreground tabular-nums">
                {shownTime(occurredAt)}
              </time>
            </li>
          ))}
        </ol>
      </Section>
      <Section title={gt`Details`}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm [&_dt]:text-muted-foreground">
          <dt>
            <T context="identifier of a run">Run</T>
          </dt>
          <dd className="font-mono text-xs leading-5 wrap-anywhere select-all">{run.id}</dd>
          {run.parentRunId === null ? null : (
            <>
              <dt>{run.attempt > 1 ? <T>Retry of</T> : <T>Earlier run</T>}</dt>
              <dd>
                <Link
                  to="/integration-runs"
                  search={{ env: environmentId, run: run.parentRunId }}
                  className="font-mono text-xs underline underline-offset-2 wrap-anywhere"
                >
                  {run.parentRunId}
                </Link>
              </dd>
            </>
          )}
          {run.verification === null ? null : (
            <>
              <dt>
                <T context="version of the program that ran a loop">Engine</T>
              </dt>
              <dd>{run.verification.engineVersion}</dd>
              {run.verification.score === null ? null : (
                <>
                  <dt>
                    <T context="quality score of a loop">Score</T>
                  </dt>
                  <dd>{run.verification.score}</dd>
                </>
              )}
            </>
          )}
        </dl>
      </Section>
    </article>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function RunThread({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useThreadTitle(ref, environmentId);
  return (
    <li>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(ref)}
        dir="auto"
        className="underline underline-offset-2 wrap-anywhere hover:text-foreground"
      >
        {title ?? gt`Open thread`}
      </Link>
    </li>
  );
}

function RunActions({
  environmentId,
  runId,
  operations,
  approves,
  refresh,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly operations: ReadonlyArray<IntegrationRunOperation>;
  /** Continuing also approves what the run asks. */
  readonly approves: boolean;
  readonly refresh: () => void;
  readonly onOpenRun: (runId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const mayOperate = useAtomValue(integrationEnvironment.cancelRun.permissionAtom(environmentId));
  const cancel = useAtomCommand(integrationEnvironment.cancelRun, { reportFailure: false });
  const resume = useAtomCommand(integrationEnvironment.resumeRun, { reportFailure: false });
  const retry = useAtomCommand(integrationEnvironment.retryRun, { reportFailure: false });
  // One id for this receipt, so that a repeated press starts one new run.
  const [requestId] = useState(randomUUID);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (operations.length === 0) return null;

  const act = async (operation: IntegrationRunOperation) => {
    if (operation !== "resume") {
      const confirmed = await requestConfirmDialog(
        operation === "cancel"
          ? gt`Stop this run? Its active work stops.`
          : gt`Start this run again from the beginning? All its work is done again, and that uses your provider.`,
        operation === "cancel" ? { variant: "destructive" } : undefined,
      );
      if (confirmed !== true) return;
    }
    setBusy(true);
    setProblem(null);
    const input = { id: runId };
    const result = await (operation === "cancel"
      ? cancel({ environmentId, input })
      : operation === "resume"
        ? resume({ environmentId, input })
        : retry({ environmentId, input: { ...input, requestId } }));
    setBusy(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    if (operation === "retry") onOpenRun(result.value.run.id);
    else refresh();
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {operations.includes("resume") ? (
          <Button size="sm" disabled={busy || !mayOperate} onClick={() => void act("resume")}>
            <PlayIcon />
            {approves ? <T>Approve and continue</T> : <T context="resume a run">Continue</T>}
          </Button>
        ) : null}
        {operations.includes("retry") ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !mayOperate}
            onClick={() => void act("retry")}
          >
            <RotateCcwIcon />
            <T context="start a run again from the beginning">Run again</T>
          </Button>
        ) : null}
        {operations.includes("cancel") ? (
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={busy || !mayOperate}
            onClick={() => void act("cancel")}
          >
            <CircleStopIcon />
            <T>Stop run</T>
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
