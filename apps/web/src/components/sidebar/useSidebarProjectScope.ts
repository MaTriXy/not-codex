import { useCallback, useEffect, useState } from "react";

// An empty value means the user explicitly selected All projects. Only
// tabs without their own setting inherit the last choice for this origin.
const key = "notcodex:sidebar-project-scope:v1";
function read(scope: "sessionStorage" | "localStorage") {
  try {
    return window[scope].getItem(key);
  } catch {
    return null;
  }
}
function write(scope: "sessionStorage" | "localStorage", value: string | null) {
  try {
    window[scope].setItem(key, value ?? "");
  } catch {
    // Filtering still works in memory if browser storage is unavailable.
  }
}

export function useSidebarProjectScope(groups: ReadonlyMap<string, unknown>) {
  const [saved, setSaved] = useState(
    () => (read("sessionStorage") ?? read("localStorage")) || null,
  );
  useEffect(() => write("sessionStorage", saved), [saved]);
  const select = useCallback((value: string | null) => {
    setSaved(value);
    write("localStorage", value);
  }, []);
  // Environments can reconnect in any order. Keep the preference while
  // its project is absent and expose only a scope the sidebar can render.
  return [saved && groups.has(saved) ? saved : null, select] as const;
}
