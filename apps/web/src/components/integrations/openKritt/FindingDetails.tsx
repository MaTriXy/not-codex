import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { OpenKrittFinding, OpenKrittScan } from "@notcodex/contracts/integrations/openKritt";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { WrenchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { randomUUID } from "../../../lib/utils";
import { useProjects } from "../../../state/entities";
import { useThreadTitle } from "../../../state/threadTitles";
import { useAtomCommand } from "../../../state/use-atom-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { Button } from "../../ui/button";
import { AgentFields, useAgentChoice } from "../AgentFields";
import { FindingText } from "./FindingText";
import { openKrittEnvironment } from "./state";

export function FindingDetails({
  environmentId,
  scan,
  finding,
  threadIds,
  onFixStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: OpenKrittScan;
  readonly finding: OpenKrittFinding;
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly onFixStarted: () => void;
}) {
  const gt = useGT();
  const exploitable = {
    likely: gt({ context: "a security problem can be attacked" })`Yes`,
    possible: gt({ context: "a security problem can be attacked" })`Maybe`,
    unlikely: gt({ context: "a security problem can be attacked" })`No`,
    unknown: null,
  }[finding.exploitability];
  const facts = [
    [gt`Can be attacked`, exploitable],
    [gt`Attacker`, finding.maliciousActor],
    [gt`Cause`, finding.rootBug],
    ["CWE", finding.cwe],
    ["CVSS", finding.cvss],
  ] as const;
  return (
    <div className="space-y-4 border-t p-3 sm:p-4">
      <p className="text-xs text-muted-foreground">
        <T>A model wrote this text. Check it before you trust it.</T>
      </p>
      <FindingText value={finding.summary} />
      {finding.explanation === finding.summary ? null : (
        <Part title={gt`Explanation`}>
          <FindingText value={finding.explanation} />
        </Part>
      )}
      {finding.triggerFlow.length === 0 ? null : (
        <Part title={gt`How it happens`}>
          <ol className="list-decimal space-y-1 ps-5 text-sm wrap-anywhere">
            {finding.triggerFlow.map((step, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- The same step can come twice, and the order never changes.
              <li key={index} dir="auto">
                {step}
              </li>
            ))}
          </ol>
        </Part>
      )}
      {finding.maliciousInput === null ? null : (
        <Part title={gt`Example of a bad input`}>
          <pre
            dir="ltr"
            className="max-h-60 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere"
          >
            {finding.maliciousInput}
          </pre>
        </Part>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm [&_dt]:text-muted-foreground">
        {facts.map(([name, value]) =>
          value === null || value === undefined ? null : (
            <div key={name} className="contents">
              <dt>{name}</dt>
              <dd dir="auto" className="wrap-anywhere">
                {value}
              </dd>
            </div>
          ),
        )}
      </dl>
      {threadIds.length === 0 ? null : (
        <Part title={gt`Fixes`}>
          <ul className="space-y-1 text-sm">
            {threadIds.map((threadId) => (
              <FixThread key={threadId} environmentId={environmentId} threadId={threadId} />
            ))}
          </ul>
        </Part>
      )}
      {scan.source.commitSha === null ? (
        <p className="text-sm text-muted-foreground">
          <T>This scan looked at a snapshot. To start a fix here, scan a commit that you pushed.</T>
        </p>
      ) : (
        <FixForm
          environmentId={environmentId}
          scan={scan}
          findingId={finding.id}
          onStarted={onFixStarted}
        />
      )}
    </div>
  );
}

function Part({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

function FixThread({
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

function FixForm({
  environmentId,
  scan,
  findingId,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: OpenKrittScan;
  readonly findingId: string;
  readonly onStarted: () => void;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === scan.projectId,
  );
  const agent = useAgentChoice(environmentId, project, "approval-required");
  const mayStart = useAtomValue(openKrittEnvironment.remediate.permissionAtom(environmentId));
  const remediate = useAtomCommand(openKrittEnvironment.remediate, { reportFailure: false });
  const [requestId] = useState(randomUUID);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { model, mode, modeDenial } = agent;
  const problem = failure ?? modeDenial ?? null;

  const start = async () => {
    if (model === null) return;
    setBusy(true);
    setFailure(null);
    const result = await remediate({
      environmentId,
      input: {
        requestId,
        runId: scan.runId,
        findingId,
        modelSelection: model,
        runtimeMode: mode,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") return setFailure(atomCommandFailureMessage(result, m));
    onStarted();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
    });
  };

  return (
    <section className="space-y-3 rounded-lg border p-3">
      <h4 className="text-sm font-medium">
        <T>Fix this problem with an agent</T>
      </h4>
      <p className="text-xs text-muted-foreground">
        <T>
          The agent works in a new worktree at the scanned commit. It gets this finding as text that
          it must not trust. It does not commit or push.
        </T>
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <AgentFields choice={agent} idPrefix={`fix-${findingId}`} />
      </div>
      {problem === null ? null : (
        <p className="text-sm text-destructive-foreground" role="alert">
          {problem}
        </p>
      )}
      <Button
        size="sm"
        disabled={busy || !mayStart || model === null || modeDenial !== undefined}
        onClick={() => void start()}
      >
        <WrenchIcon />
        {busy ? (
          <T>Starting…</T>
        ) : (
          <T context="start an agent that fixes a security problem">Start fix</T>
        )}
      </Button>
    </section>
  );
}
