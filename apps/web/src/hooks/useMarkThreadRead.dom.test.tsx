// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { hasUnseenCompletion } from "../components/Sidebar.logic";
import { useDocumentActive } from "../lib/documentActivity";
import { isThreadMarkedUnread, useUiStateStore } from "../uiStateStore";
import { useMarkThreadRead } from "./useMarkThreadRead";

const requestedAt = "2026-01-01T10:00:00.000Z";
const completedAt = "2026-01-01T10:05:00.000Z";
const running = { requestedAt, completedAt: null };
const finished = { requestedAt, completedAt };

type Turn = typeof running | typeof finished;

let focused = true;
let root: Root;
const visits = () => useUiStateStore.getState().threadLastVisitedAtById;
const isDone = (key: string) =>
  hasUnseenCompletion({ latestTurn: finished, lastVisitedAt: visits()[key] } as never);

function Reader(props: { threadKey: string; latestTurn: Turn }) {
  useMarkThreadRead(props);
  return null;
}

function render(threadKey: string, latestTurn: Turn) {
  act(() => root.render(<Reader threadKey={threadKey} latestTurn={latestTurn} />));
}

function setFocused(next: boolean) {
  focused = next;
  act(() => {
    window.dispatchEvent(new Event(next ? "focus" : "blur"));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  useUiStateStore.setState({ threadLastVisitedAtById: {} });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useMarkThreadRead", () => {
  it("reads a completion at once while the window has focus", () => {
    render("a", finished);
    expect(visits().a).toBe(completedAt);
  });

  it("keeps a first run Done when it ends while the user is away, until they return", () => {
    render("a", running);
    setFocused(false);
    render("a", finished);
    expect(isDone("a")).toBe(true);
    setFocused(true);
    expect(isDone("a")).toBe(false);
  });

  it("does not undo Mark unread when the window regains focus", () => {
    render("a", finished);
    act(() => useUiStateStore.getState().markThreadUnread("a", completedAt));
    setFocused(false);
    setFocused(true);
    expect(isDone("a")).toBe(true);
    render("b", finished);
    render("a", finished);
    expect(isDone("a")).toBe(false);
  });

  it("reads a thread marked unread again after a visit to one that is still running", () => {
    render("a", finished);
    act(() => useUiStateStore.getState().markThreadUnread("a", completedAt));
    render("b", running);
    render("a", finished);
    expect(isDone("a")).toBe(false);
  });

  it("tells an explicit Mark unread from a completion that was not read yet", () => {
    expect(isThreadMarkedUnread(requestedAt, completedAt)).toBe(false);
    render("a", finished);
    expect(isThreadMarkedUnread(visits().a, completedAt)).toBe(false);
    act(() => useUiStateStore.getState().markThreadUnread("a", completedAt));
    expect(isThreadMarkedUnread(visits().a, completedAt)).toBe(true);
  });
});

describe("useDocumentActive", () => {
  it("follows focus only when enabled", () => {
    const host = document.createElement("div");
    const probe = createRoot(host);
    function Probe() {
      return <>{`${useDocumentActive(true)} ${useDocumentActive(false)}`}</>;
    }
    act(() => probe.render(<Probe />));
    expect(host.textContent).toBe("true false");
    setFocused(false);
    expect(host.textContent).toBe("false false");
    act(() => probe.unmount());
  });
});
