import { describe, expect, it } from "vite-plus/test";
import * as EffectAcpErrors from "effect-acp/errors";
import { ProviderDriverKind, ThreadId } from "@notcodex/contracts";

import { acpPermissionOutcome, mapAcpToAdapterError } from "./AcpAdapterSupport.ts";

describe("AcpAdapterSupport", () => {
  it.each(["cursor", "grok"])(
    "explains blocked %s command sandboxes on open and prompt without exposing native details",
    (provider) => {
      const nested = new Error("sandboxing is not supported on private-host");
      for (const details of [
        { method: "session/new", data: { details: "sandboxing is not supported on private-host" } },
        { method: "session/prompt", cause: new Error("wrapped", { cause: nested }) },
      ]) {
        const error = mapAcpToAdapterError(
          ProviderDriverKind.make(provider),
          ThreadId.make("t"),
          details.method,
          new EffectAcpErrors.AcpRequestError({
            code: -32603,
            errorMessage: "private-host",
            ...details,
          }),
        );
        expect(error.message).toContain("command sandbox");
        expect(error.message).toContain("reconnect");
        expect(error.message).not.toContain("private-host");
        expect("cause" in error ? error.cause : undefined).toBeUndefined();
      }
    },
  );
  it("maps ACP approval decisions to permission outcomes", () => {
    expect(acpPermissionOutcome("accept")).toBe("allow-once");
    expect(acpPermissionOutcome("acceptForSession")).toBe("allow-always");
    expect(acpPermissionOutcome("decline")).toBe("reject-once");
  });

  it.each(["session/new", "session/load", "session/resume", "session/fork"])(
    "explains MCP initialization failures in %s without exposing private agent output",
    (method) => {
      const error = mapAcpToAdapterError(
        ProviderDriverKind.make("cursor"),
        ThreadId.make("thread-1"),
        "session/start",
        new EffectAcpErrors.AcpRequestError({
          method,
          code: -32603,
          errorMessage: "Private agent output",
          data: { details: "MCP private-name initialize failed: HTTP 401: private details" },
        }),
      );
      expect(error.message).toContain("MCP server");
      expect(error.message).not.toContain("private");
      expect(error.message).not.toContain("Private");
      expect("cause" in error ? error.cause : undefined).toBeUndefined();
    },
  );

  it.each([
    ["session/prompt", -32603, "MCP private-name initialize failed: offline"],
    ["session/new", -32603, "other failure"],
    ["session/load", -32602, "MCP private-name initialize failed: offline"],
  ] as const)("preserves unrelated request failures for %s", (method, code, details) => {
    const error = mapAcpToAdapterError(
      ProviderDriverKind.make("grok"),
      ThreadId.make("thread-1"),
      method,
      new EffectAcpErrors.AcpRequestError({
        method,
        code,
        errorMessage: "Ordinary failure",
        data: { details },
      }),
    );
    expect(error.message).toContain("Ordinary failure");
  });

  it("maps ACP request errors to provider adapter request errors", () => {
    const error = mapAcpToAdapterError(
      ProviderDriverKind.make("cursor"),
      "thread-1" as never,
      "session/prompt",
      new EffectAcpErrors.AcpRequestError({
        code: -32602,
        errorMessage: "Invalid params",
      }),
    );

    expect(error._tag).toBe("ProviderAdapterRequestError");
    expect(error.message).toContain("Invalid params");
  });
});
