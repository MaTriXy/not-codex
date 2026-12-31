// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type ComposerLayout,
  resolveComposerLayoutBase,
  useComposerLayout,
} from "./composerLayout";

const conversation = {
  isInConversation: true,
  isNarrow: false,
  needsFullFooter: false,
  hasAttachmentsOrContexts: false,
};

describe("resolveComposerLayoutBase", () => {
  it("rests on one line in a conversation and stacks for attachments", () => {
    expect(resolveComposerLayoutBase(conversation)).toBe("inline");
    expect(resolveComposerLayoutBase({ ...conversation, hasAttachmentsOrContexts: true })).toBe(
      "stacked",
    );
  });

  it.each([{ isInConversation: false }, { isNarrow: true }, { needsFullFooter: true }])(
    "keeps the full layout for %o",
    (state) => {
      expect(
        resolveComposerLayoutBase({ ...conversation, hasAttachmentsOrContexts: true, ...state }),
      ).toBe("classic");
    },
  );
});

describe("useComposerLayout", () => {
  let resizeCallbacks: Set<ResizeObserverCallback>;
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    resizeCallbacks = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
          resizeCallbacks.add(this.callback);
        }
        disconnect() {
          resizeCallbacks.delete(this.callback);
        }
      },
    );
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  function Harness(props: { base: ComposerLayout; targetKey: string; prompt: string }) {
    const editorFrameRef = useRef<HTMLDivElement>(null);
    const layout = useComposerLayout({ ...props, editorFrameRef });
    return (
      <div data-layout={layout}>
        <div ref={editorFrameRef}>
          <input />
        </div>
      </div>
    );
  }

  const render = (prompt: string, targetKey = "a", base: ComposerLayout = "inline") => {
    act(() => root.render(<Harness base={base} targetKey={targetKey} prompt={prompt} />));
    return host.querySelector("[data-layout]")!.getAttribute("data-layout");
  };
  const reportHeight = (height: number) => {
    act(() => {
      for (const callback of resizeCallbacks) {
        callback(
          [{ contentRect: { height } } as ResizeObserverEntry],
          undefined as unknown as ResizeObserver,
        );
      }
    });
    return host.querySelector("[data-layout]")!.getAttribute("data-layout");
  };

  it("stacks wrapped text until the prompt is empty, and keeps the focused editor", () => {
    expect(render("short")).toBe("inline");
    const editor = host.querySelector("input")!;
    editor.focus();
    expect(reportHeight(23)).toBe("inline");
    expect(reportHeight(46)).toBe("stacked");
    expect(resizeCallbacks.size).toBe(0);
    expect(render("s")).toBe("stacked");
    expect(render("")).toBe("inline");
    expect(render("s")).toBe("inline");
    expect(host.querySelector("input")).toBe(editor);
    expect(document.activeElement).toBe(editor);
  });

  it("stacks a prompt with several lines without a measurement", () => {
    expect(render("one\ntwo")).toBe("stacked");
    expect(render("one")).toBe("stacked");
    expect(render("")).toBe("inline");
  });

  it("does not carry a stacked box to another thread and measures again on return", () => {
    render("a long draft");
    expect(reportHeight(46)).toBe("stacked");
    expect(render("short", "b")).toBe("inline");
    expect(render("a long draft", "a")).toBe("inline");
    expect(resizeCallbacks.size).toBe(1);
    expect(reportHeight(46)).toBe("stacked");
  });

  it("leaves the full layout alone", () => {
    expect(render("one\ntwo", "a", "classic")).toBe("classic");
    expect(resizeCallbacks.size).toBe(0);
    expect(render("one\ntwo", "a")).toBe("stacked");
  });
});
