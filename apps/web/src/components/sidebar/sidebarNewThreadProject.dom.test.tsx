// @vitest-environment happy-dom
import { scopeProjectRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ProjectId, type ScopedProjectRef } from "@notcodex/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  readSidebarNewThreadProject,
  usePublishSidebarNewThreadProject,
} from "./sidebarNewThreadProject";

it("publishes the filtered project only while the sidebar is mounted", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const alpha = scopeProjectRef(EnvironmentId.make("env"), ProjectId.make("alpha"));
  function Sidebar(props: { projectRef: ScopedProjectRef | null }) {
    usePublishSidebarNewThreadProject(props.projectRef);
    return null;
  }
  act(() => root.render(<Sidebar projectRef={alpha} />));
  expect(readSidebarNewThreadProject()).toEqual(alpha);
  act(() => root.render(<Sidebar projectRef={null} />));
  expect(readSidebarNewThreadProject()).toBeNull();
  act(() => root.render(<Sidebar projectRef={alpha} />));
  act(() => root.unmount());
  expect(readSidebarNewThreadProject()).toBeNull();
  vi.unstubAllGlobals();
});
