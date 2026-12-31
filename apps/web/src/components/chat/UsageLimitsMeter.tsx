import { useAtomValue } from "@effect/atom-react";
import { deadlineStore } from "@notcodex/client-runtime/clock";
import {
  type UsageLimitsView,
  type UsageLimitTone,
  type UsageLimitView,
  viewUsageLimits,
} from "@notcodex/client-runtime/state/usageLimits";
import type { EnvironmentId, ProviderInstanceId, ProviderUsageLimits } from "@notcodex/contracts";
import type { TimestampFormat } from "@notcodex/contracts/settings";
import { GaugeIcon, TriangleAlertIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const TONE_TEXT: Record<UsageLimitTone, string> = {
  normal: "text-muted-foreground",
  warning: "text-warning-foreground",
  critical: "text-destructive-foreground",
};

const TONE_FILL: Record<UsageLimitTone, string> = {
  normal: "bg-info",
  warning: "bg-warning",
  critical: "bg-destructive",
};

export function UsageLimitsMeter(props: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  instanceName: string | null;
  timestampFormat: TimestampFormat;
}) {
  const usage = useAtomValue(
    serverEnvironment.usageLimitsAtom(props.environmentId, props.instanceId),
  );
  // Nothing to show means no clock either.
  return usage === null ? null : (
    <CurrentUsageLimits
      usage={usage}
      instanceName={props.instanceName}
      timestampFormat={props.timestampFormat}
    />
  );
}

function CurrentUsageLimits(props: {
  usage: ProviderUsageLimits;
  instanceName: string | null;
  timestampFormat: TimestampFormat;
}) {
  const minuteMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const upcoming = viewUsageLimits(props.usage, minuteMs);
  const resetAtMs = upcoming?.nextResetAtMs ?? null;
  // The minute tick can be a minute late, and an old percentage must go at the reset itself.
  const deadline = deadlineStore(resetAtMs);
  const hasReset = useSyncExternalStore(
    deadline.subscribe,
    deadline.getSnapshot,
    deadline.getSnapshot,
  );
  const nowMs = hasReset && resetAtMs !== null ? resetAtMs : minuteMs;
  const view = hasReset ? viewUsageLimits(props.usage, nowMs) : upcoming;
  return view === null ? null : <UsageLimitsPopover {...props} view={view} nowMs={nowMs} />;
}

export function UsageLimitsPopover(props: {
  usage: ProviderUsageLimits;
  view: UsageLimitsView;
  nowMs: number;
  instanceName: string | null;
  timestampFormat: TimestampFormat;
}) {
  const { view } = props;
  const { headline } = view;
  const Icon = view.tone === "normal" ? GaugeIcon : TriangleAlertIcon;
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={0}
        render={
          <button
            type="button"
            className={cn(
              "inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-full px-1 text-[11px] font-medium whitespace-nowrap tabular-nums outline-none transition-colors",
              "hover:bg-accent data-[pressed]:bg-accent",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
              TONE_TEXT[view.tone],
            )}
            aria-label={view.description}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            {headline !== null && headline.usedPercent !== null ? (
              <span>
                {headline.shortLabel ? (
                  <span className="hidden sm:inline">{headline.shortLabel} </span>
                ) : null}
                {Math.floor(headline.usedPercent)}%
              </span>
            ) : null}
          </button>
        }
      />
      <PopoverPopup
        tooltipStyle
        side="top"
        align="end"
        className="w-64 max-w-[calc(100vw-1rem)] p-0"
      >
        <div className="flex flex-col gap-3 p-3">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="shrink-0 font-medium text-muted-foreground">Usage limits</div>
            {props.instanceName ? (
              <div className="min-w-0 truncate text-[11px] text-muted-foreground/70">
                {props.instanceName}
              </div>
            ) : null}
          </div>
          {view.limits.map((limit, index) => (
            <UsageLimitRow
              key={limit.id}
              limit={limit}
              resetsAt={props.usage.windows[index]?.resetsAt}
              nowMs={props.nowMs}
              timestampFormat={props.timestampFormat}
            />
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function UsageLimitRow(props: {
  limit: UsageLimitView;
  resetsAt: string | undefined;
  nowMs: number;
  timestampFormat: TimestampFormat;
}) {
  const { limit } = props;
  return (
    <div className="flex flex-col gap-1 text-[11px] leading-4">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-foreground">{limit.label}</span>
        <span className="font-medium tabular-nums text-muted-foreground">{limit.usedText}</span>
      </div>
      {limit.usedPercent === null ? null : (
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted/60"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(limit.usedPercent)}
          aria-label={limit.label}
        >
          <div
            className={cn("h-full rounded-full", TONE_FILL[limit.tone])}
            style={{ width: `${limit.usedPercent}%` }}
          />
        </div>
      )}
      {limit.warning ? (
        <div className={cn("font-medium", TONE_TEXT[limit.tone])}>{limit.warning}</div>
      ) : null}
      {limit.resetText ? (
        <div className="text-pretty text-muted-foreground/80">
          {limit.resetText}
          {limit.usedPercent !== null && props.resetsAt
            ? ` (${formatUpcomingTimestamp(props.resetsAt, props.timestampFormat, props.nowMs)})`
            : null}
        </div>
      ) : null}
    </div>
  );
}
