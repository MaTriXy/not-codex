import { ChevronDownIcon, XIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { ComboboxTrigger } from "../ui/combobox";

export function SidebarProjectScopeTrigger({
  name,
  onClear,
  children,
}: {
  name: string | undefined;
  onClear: () => void;
  children?: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <ComboboxTrigger
        ref={trigger}
        aria-label={name ? `Filter threads by project, ${name}` : "Filter threads by project"}
        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
      >
        {children}
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {name ?? "All projects"}
        </span>
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-sidebar-muted-foreground/70" />
      </ComboboxTrigger>
      {name ? (
        <button
          type="button"
          aria-label="Show all projects"
          title="Show all projects"
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={(event) => {
            onClear();
            if (event.detail === 0) trigger.current?.focus();
          }}
        >
          <XIcon aria-hidden className="size-4" />
        </button>
      ) : null}
    </>
  );
}
