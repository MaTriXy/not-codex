import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ComposerPrimaryActions, formatPendingPrimaryActionLabel } from "./ComposerPrimaryActions";

const renderPendingActions = (
  isRunning: boolean,
  overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {},
) =>
  renderToStaticMarkup(
    createElement(ComposerPrimaryActions, {
      compact: false,
      pendingAction: {
        questionIndex: 0,
        isLastQuestion: true,
        canAdvance: true,
        isResponding: false,
        isComplete: true,
      },
      isRunning,
      showPlanFollowUpPrompt: false,
      promptHasText: false,
      isSendBusy: false,
      isConnecting: false,
      isEnvironmentUnavailable: false,
      isPreparingWorktree: false,
      hasSendableContent: false,
      onPreviousPendingQuestion: () => undefined,
      onInterrupt: () => undefined,
      onImplementPlanInNewThread: () => undefined,
      ...overrides,
    }),
  );

describe("ComposerPrimaryActions", () => {
  it("offers a separate queue button only for supported active turns with content", () => {
    const options = { pendingAction: null, hasSendableContent: true, onQueue: () => undefined };
    const label = 'aria-label="Queue after current run"';
    const enabled = renderPendingActions(true, options);
    const more = 'aria-label="More follow-up actions"';
    expect(enabled).not.toContain(more);
    const withRestart = { ...options, onRestart: () => undefined };
    expect(renderPendingActions(true, withRestart)).toContain(more);
    expect(renderPendingActions(true, { ...withRestart, hasSendableContent: false })).not.toContain(
      more,
    );
    expect(renderPendingActions(false, withRestart)).not.toContain(more);
    expect(enabled).toContain(label);
    expect(enabled).toContain('aria-label="Stop generation"');
    expect(enabled).not.toContain('type="submit"');
    expect(renderPendingActions(false, options)).not.toContain(label);
    expect(renderPendingActions(true, { ...options, onQueue: undefined })).not.toContain(label);
    expect(renderPendingActions(true, { ...options, hasSendableContent: false })).not.toContain(
      label,
    );
    expect(renderPendingActions(true, { ...options, showPlanFollowUpPrompt: true })).not.toContain(
      label,
    );
    expect(renderPendingActions(true, { ...options, isEnvironmentUnavailable: true })).toContain(
      "disabled",
    );
    expect(
      renderPendingActions(true, { onQueue: options.onQueue, hasSendableContent: true }),
    ).not.toContain(label);
  });

  it("keeps Stop generation available while user input is pending", () => {
    expect(renderPendingActions(true)).toContain('aria-label="Stop generation"');
  });

  it("does not show Stop generation for pending input after the turn stops", () => {
    expect(renderPendingActions(false)).not.toContain('aria-label="Stop generation"');
  });
});

describe("formatPendingPrimaryActionLabel", () => {
  it("returns 'Submitting...' while responding", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: false,
        isLastQuestion: false,
        isResponding: true,
        questionIndex: 0,
      }),
    ).toBe("Submitting...");
  });

  it("returns 'Submitting...' while responding regardless of other flags", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: true,
        isLastQuestion: true,
        isResponding: true,
        questionIndex: 3,
      }),
    ).toBe("Submitting...");
  });

  it("returns 'Submit' in compact mode on the last question", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: true,
        isLastQuestion: true,
        isResponding: false,
        questionIndex: 0,
      }),
    ).toBe("Submit");
  });

  it("returns 'Next' in compact mode when not the last question", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: true,
        isLastQuestion: false,
        isResponding: false,
        questionIndex: 1,
      }),
    ).toBe("Next");
  });

  it("returns 'Next question' when not the last question", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: false,
        isLastQuestion: false,
        isResponding: false,
        questionIndex: 0,
      }),
    ).toBe("Next question");
  });

  it("returns singular 'Submit answer' on the last question when it is the only question", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: false,
        isLastQuestion: true,
        isResponding: false,
        questionIndex: 0,
      }),
    ).toBe("Submit answer");
  });

  it("returns plural 'Submit answers' on the last question when there are multiple questions", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: false,
        isLastQuestion: true,
        isResponding: false,
        questionIndex: 1,
      }),
    ).toBe("Submit answers");
  });

  it("returns plural 'Submit answers' for higher question indices", () => {
    expect(
      formatPendingPrimaryActionLabel({
        compact: false,
        isLastQuestion: true,
        isResponding: false,
        questionIndex: 5,
      }),
    ).toBe("Submit answers");
  });
});
