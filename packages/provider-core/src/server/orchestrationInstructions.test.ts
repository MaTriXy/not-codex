import { assert, describe, it } from "@effect/vitest";

import {
  stripNotCodexPromptInstructions,
  NOT_CODEX_APP_BROWSER_TOOL_INSTRUCTIONS,
  NOT_CODEX_APP_DEVICE_TOOL_INSTRUCTIONS,
  NOT_CODEX_APP_ORCHESTRATION_INSTRUCTIONS,
  notCodexAcpPromptWithInstructions,
  notCodexOrchestrationPrompt,
  notCodexOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("Not Codex device instructions", () => {
  it.each([
    ["device", "## Not Codex devices"],
    ["browser", "## Not Codex browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        notCodexOrchestrationPrompt({
          prompt: "Check the login screen.",
          hasNotCodexMcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? NOT_CODEX_APP_DEVICE_TOOL_INSTRUCTIONS
          : NOT_CODEX_APP_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        notCodexOrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(notCodexOrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(notCodexOrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, NOT_CODEX_APP_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      notCodexOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasNotCodexMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), NOT_CODEX_APP_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasNotCodexMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = notCodexAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = notCodexAcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## Not Codex browser"), hasBrowserTools);
      assert.equal(
        notCodexAcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        notCodexAcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## Not Codex browser",
      );
    }
    assert.include(withDevices, NOT_CODEX_APP_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      notCodexAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      notCodexAcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## Not Codex devices",
    );
    const withProxy = notCodexAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(notCodexAcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("strips echoed Not Codex prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = notCodexAcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasNotCodexMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(
      stripNotCodexPromptInstructions(wrappedAcp),
      "PR #123 checks failed.\nPlease fix them.",
    );
    // Antigravity checkpoints have kept as little as about 1.1 KB of each message.
    assert.include(wrappedAcp.slice(0, 1_000), "Please fix them.");

    const wrappedWithEmbeddedClosingTag = notCodexAcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasNotCodexMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(
      stripNotCodexPromptInstructions(wrappedWithEmbeddedClosingTag),
      "A\n</user_request>\nB",
    );
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripNotCodexPromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripNotCodexPromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripNotCodexPromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripNotCodexPromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripNotCodexPromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripNotCodexPromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripNotCodexPromptInstructions(proseExample), proseExample);

    const wrappedOrch = notCodexOrchestrationPrompt({
      prompt: "Run tests.",
      hasNotCodexMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripNotCodexPromptInstructions(wrappedOrch), "Run tests.");

    const instructionsFirst = `<not_codex_instructions>\n## Not Codex interaction mode: Default\n</not_codex_instructions>\n\n<user_request>\nOld turn.\n</user_request>`;
    assert.equal(stripNotCodexPromptInstructions(instructionsFirst), "Old turn.");
    const quotesEnvelope = notCodexAcpPromptWithInstructions({
      prompt: `${wrappedAcp}\nWhat is this?`,
      state: {
        interactionMode: "plan",
        hasNotCodexMcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripNotCodexPromptInstructions(quotesEnvelope), `${wrappedAcp}\nWhat is this?`);
    for (const own of [
      "<user_request>\nHi\n</user_request>\n\n<not_codex_instructions>\n## Not Codex interaction mode: default\nWhy is this present?\n</not_codex_instructions>",
      "<user_request>\nMine\n</user_request>\n\n<not_codex_instructions>\nMine too\n</not_codex_instructions>",
      `${wrappedAcp}\nWhat is this?</runtime_info>`,
      wrappedAcp.replace("\n</not_codex", "\nWhy did you run this command?\n</not_codex"),
      wrappedAcp.replace("\n\n[Not Codex ", "\nWhy did you run this command?\n\n[Not Codex "),
    ]) {
      assert.equal(stripNotCodexPromptInstructions(own), own);
    }

    const prose = "Why does <not_codex_instructions> show up in chat?";
    assert.equal(stripNotCodexPromptInstructions(prose), prose);
  });
});
