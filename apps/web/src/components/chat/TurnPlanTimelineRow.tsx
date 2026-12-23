import { memo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { ActivePlanState } from "../../session-logic";
import { cn } from "~/lib/utils";

export const TurnPlanTimelineRow = memo(function TurnPlanTimelineRow({
  steps,
}: {
  readonly steps: ActivePlanState["steps"];
}) {
  const [expanded, setExpanded] = useState(false);
  // Providers can repeat a task title. Count occurrences independently of
  // status so a step keeps its identity when progress changes.
  const occurrences = new Map<string, number>();
  const entries = steps.map((step) => {
    const index = occurrences.get(step.step) ?? 0;
    occurrences.set(step.step, index + 1);
    return { step, key: step.step + "-" + index };
  });
  const completedCount = steps.filter(({ status }) => status === "completed").length;
  const allDone = completedCount === steps.length;
  const label =
    steps.find(({ status }) => status === "inProgress")?.step ??
    steps.find(({ status }) => status === "pending")?.step ??
    steps.at(-1)?.step ??
    "Plan";
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div className="min-w-0 px-1 py-0.5">
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-0.5 py-0.5 text-left text-[12px] leading-5 transition-colors duration-150 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        aria-expanded={expanded}
        aria-label={`${expanded ? "Collapse" : "Expand"} tasks, ${completedCount} of ${steps.length} completed. ${label}`}
        onClick={() => setExpanded((value) => !value)}
      >
        <Chevron className="size-3.5 shrink-0 text-muted-foreground/65" />
        {steps.length > 12 ? (
          <span
            aria-hidden
            className="h-[3px] w-16 max-w-[25%] shrink-0 overflow-hidden rounded-full bg-muted-foreground/25"
          >
            <span
              className="block h-full bg-success"
              style={{ width: `${(completedCount / steps.length) * 100}%` }}
            />
          </span>
        ) : steps.length > 1 ? (
          <span
            aria-hidden
            className="flex max-w-[25%] shrink-0 items-center overflow-hidden gap-0.5"
          >
            {entries.map(({ step, key }) => (
              <span
                key={key}
                className={cn(
                  "h-[3px] w-2.5 rounded-full",
                  step.status === "completed"
                    ? "bg-success"
                    : step.status === "inProgress"
                      ? "bg-primary"
                      : "bg-muted-foreground/25",
                )}
              />
            ))}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 truncate",
            allDone ? "text-muted-foreground/65" : "font-medium text-foreground/85",
          )}
        >
          {label}
        </span>
        {steps.length > 1 ? (
          <span className="shrink-0 text-muted-foreground/50 tabular-nums">
            {completedCount}/{steps.length}
          </span>
        ) : null}
      </button>
      {expanded ? (
        <ol
          aria-label={`Task list, ${completedCount} of ${steps.length} completed`}
          tabIndex={0}
          className="mt-0.5 max-h-[min(24rem,40dvh)] space-y-px overflow-y-auto overscroll-contain pl-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {entries.map(({ step, key }) => (
            <li key={key} className="flex items-baseline gap-2 text-[12px] leading-5">
              <span
                className={cn(
                  "w-3 shrink-0 text-center font-mono text-[10px]",
                  step.status === "completed"
                    ? "text-success"
                    : step.status === "inProgress"
                      ? "text-primary"
                      : "text-muted-foreground/40",
                )}
                aria-hidden
              >
                {step.status === "completed" ? "✓" : step.status === "inProgress" ? "●" : "○"}
              </span>
              <span className="sr-only">
                {step.status === "inProgress"
                  ? "In progress"
                  : step.status === "completed"
                    ? "Completed"
                    : "Pending"}{" "}
              </span>
              <span
                dir="auto"
                className={cn(
                  "min-w-0 wrap-anywhere",
                  step.status === "completed"
                    ? "text-muted-foreground/55"
                    : step.status === "inProgress"
                      ? "text-foreground/90"
                      : "text-muted-foreground/70",
                )}
              >
                {step.step}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
});
