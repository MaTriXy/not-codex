import type { ScopedProjectRef } from "@notcodex/contracts";
import { useEffect } from "react";

// The sidebar owns the project filter, while the New thread shortcut lives in
// the chat route. The mounted sidebar publishes the one project its filter
// resolves to; the shortcut reads it at key press, so nothing re-renders.
let current: ScopedProjectRef | null = null;

export function readSidebarNewThreadProject(): ScopedProjectRef | null {
  return current;
}

export function usePublishSidebarNewThreadProject(projectRef: ScopedProjectRef | null): void {
  useEffect(() => {
    current = projectRef;
    return () => {
      current = null;
    };
  }, [projectRef]);
}
