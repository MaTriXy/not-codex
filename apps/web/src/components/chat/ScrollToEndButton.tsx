import { ArrowDownIcon } from "lucide-react";
import { cn } from "~/lib/utils";

/**
 * Stays mounted so CSS alone can fade it out before `display: none` applies.
 * Browsers without discrete transitions hide it at once.
 */
export function ScrollToEndButton({
  visible,
  isWorking,
  bottom,
  onScrollToEnd,
}: {
  visible: boolean;
  isWorking: boolean;
  bottom: number;
  onScrollToEnd: () => void;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute left-1/2 z-30 -translate-x-1/2 py-1.5 transition-[opacity,display] transition-discrete duration-100 ease-out motion-reduce:transition-none",
        visible ? "block opacity-100 starting:opacity-0" : "hidden opacity-0",
      )}
      style={{ bottom }}
      inert={!visible}
    >
      <button
        type="button"
        aria-label="Scroll to end"
        title="Scroll to end"
        onClick={onScrollToEnd}
        className={cn(
          "chat-composer-glass flex size-10 cursor-pointer flex-col items-center justify-center gap-1 rounded-full border border-border/60 text-muted-foreground shadow-sm transition-colors hover:border-border hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:size-9 dark:shadow-none",
          visible && "pointer-events-auto",
        )}
      >
        <ArrowDownIcon aria-hidden className="size-4 shrink-0" />
        {isWorking ? (
          <span aria-hidden data-working-dots className="flex shrink-0 gap-0.5">
            <span className="scroll-to-end-dot" />
            <span className="scroll-to-end-dot [animation-delay:160ms]" />
            <span className="scroll-to-end-dot [animation-delay:320ms]" />
          </span>
        ) : null}
      </button>
    </div>
  );
}
