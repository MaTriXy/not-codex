import type { BackgroundTaskRef, OrchestrationThreadActivity } from "@notcodex/contracts";
import { useMemo } from "react";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { Button } from "../ui/button";

interface Props {
  readonly tasks: readonly BackgroundTaskRef[];
  readonly activities: readonly OrchestrationThreadActivity[];
}

function TaskRows({ tasks, activities }: Props) {
  const now = useRelativeTimeTick();
  const rows = useMemo(() => {
    const byId = new Map(activities.map((activity) => [activity.id, activity.payload]));
    return tasks.map((task) => {
      const entry = byId.get(task.activityId);
      const data =
        entry && typeof entry === "object" && Reflect.get(entry, "taskId") === task.taskId
          ? entry
          : null;
      const command = data && Reflect.get(data, "backgroundCommand");
      const title = data && (Reflect.get(data, "title") ?? Reflect.get(data, "detail"));
      return {
        ...task,
        title:
          typeof title === "string"
            ? title
            : task.taskType === "local_bash"
              ? "Shell command"
              : "MCP task",
        command: typeof command === "string" ? command : null,
      };
    });
  }, [tasks, activities]);
  return (
    <ul
      aria-label="Background work"
      className="max-h-[min(50dvh,22rem)] overflow-y-auto divide-y divide-border"
    >
      {rows.map((row) => (
        <li key={row.taskId} className="py-2 first:pt-0 last:pb-0">
          <div className="flex items-baseline gap-3 text-xs">
            <span className="min-w-0 flex-1 break-words font-medium">{row.title}</span>
            <time
              className="shrink-0 text-muted-foreground tabular-nums"
              dateTime={row.startedAt}
              title={new Date(row.startedAt).toLocaleString()}
            >
              {formatElapsedDurationLabel(row.startedAt, now)}
            </time>
          </div>
          {row.wait && (
            <div className="mt-1 text-xs text-muted-foreground">
              {row.wait === "input" ? "Needs your input" : "Waiting for completion"}
            </div>
          )}
          {row.command && row.command !== row.title && (
            <code className="mt-1 block whitespace-pre-wrap break-all text-xs text-muted-foreground">
              {row.command}
            </code>
          )}
        </li>
      ))}
    </ul>
  );
}

export function BackgroundTasks(props: Props) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="xs" variant="outline" aria-label="Show background work">
            Details
          </Button>
        }
      />
      <PopoverPopup side="top" align="end" className="w-[min(22rem,90vw)]">
        <TaskRows {...props} />
      </PopoverPopup>
    </Popover>
  );
}
