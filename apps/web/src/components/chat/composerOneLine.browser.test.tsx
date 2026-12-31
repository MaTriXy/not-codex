import { useRef } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import {
  canComposerRestOnOneLine,
  useComposerOneLine,
  useShortComposerHint,
} from "./composerOneLine";

const conversation = {
  isInConversation: true,
  isNarrow: false,
  needsFooter: false,
  hasAttachments: false,
};

describe("canComposerRestOnOneLine", () => {
  it("rests on one line in a conversation", () => {
    expect(canComposerRestOnOneLine(conversation)).toBe(true);
  });

  it.each([
    { isInConversation: false },
    { isNarrow: true },
    { needsFooter: true },
    { hasAttachments: true },
  ])("keeps the full box for %o", (state) => {
    expect(canComposerRestOnOneLine({ ...conversation, ...state })).toBe(false);
  });
});

function Harness(props: { prompt: string; targetKey?: string; allowed?: boolean }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const oneLine = useComposerOneLine({
    allowed: props.allowed ?? true,
    targetKey: props.targetKey ?? "a",
    prompt: props.prompt,
    surfaceRef,
  });
  return (
    // The full box is wider, so text that wrapped on one line can fit again there.
    <div ref={surfaceRef} data-one-line={oneLine} className={oneLine ? "w-40" : "w-96"}>
      <div data-testid="composer-editor" className="py-1 text-sm leading-6">
        {props.prompt || "Ask anything"}
      </div>
    </div>
  );
}

const LONG_DRAFT = "text that does not fit in the narrow line";

describe("useComposerOneLine", () => {
  const isOneLine = () => document.querySelector("[data-one-line]")?.getAttribute("data-one-line");

  it("keeps wrapped text in the full box until the prompt is empty", async () => {
    await using screen = await render(<Harness prompt="short" />);
    expect(isOneLine()).toBe("true");
    await screen.rerender(<Harness prompt={LONG_DRAFT} />);
    await expect.poll(isOneLine).toBe("false");
    await screen.rerender(<Harness prompt="s" />);
    expect(isOneLine()).toBe("false");
    await screen.rerender(<Harness prompt="" />);
    expect(isOneLine()).toBe("true");
  });

  it("leaves one line at once for a prompt with several lines", async () => {
    await using _screen = await render(<Harness prompt={"one\ntwo"} />);
    expect(isOneLine()).toBe("false");
  });

  it("does not carry the full box to another thread, and measures again on return", async () => {
    await using screen = await render(<Harness prompt={LONG_DRAFT} />);
    await expect.poll(isOneLine).toBe("false");
    await screen.rerender(<Harness prompt="short" targetKey="b" />);
    expect(isOneLine()).toBe("true");
    await screen.rerender(<Harness prompt={LONG_DRAFT} />);
    await expect.poll(isOneLine).toBe("false");
  });

  it("stays in the full box where one line is not allowed", async () => {
    await using _screen = await render(<Harness prompt="short" allowed={false} />);
    expect(isOneLine()).toBe("false");
  });
});

function HintHarness(props: { width: number; oneLine?: boolean }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const short = useShortComposerHint(surfaceRef, props.oneLine ?? true);
  return (
    <div ref={surfaceRef} data-short-hint={short} style={{ width: props.width }}>
      hint
    </div>
  );
}

describe("useShortComposerHint", () => {
  const isShort = () =>
    document.querySelector("[data-short-hint]")?.getAttribute("data-short-hint");

  it("shortens the hint only while the one line is narrow", async () => {
    await using screen = await render(<HintHarness width={600} />);
    await expect.poll(isShort).toBe("true");
    await screen.rerender(<HintHarness width={760} />);
    await expect.poll(isShort).toBe("false");
    await screen.rerender(<HintHarness width={600} />);
    await expect.poll(isShort).toBe("true");
    await screen.rerender(<HintHarness width={600} oneLine={false} />);
    expect(isShort()).toBe("false");
  });
});
