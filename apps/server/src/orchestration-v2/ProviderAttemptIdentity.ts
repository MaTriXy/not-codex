import { ModelSelection, type RuntimeMode, type ProviderSession } from "@notcodex/contracts";
import type * as Crypto from "effect/Crypto";
import * as Encoding from "effect/Encoding";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProviderInstanceRoutingInfo } from "../provider/Services/ProviderAdapterRegistry.ts";

// A resume cursor may include credentials or transcript state. Project only
// the native conversation identifier for drivers whose cursor format we know.
// Claude's threadId is the app thread and is not its SDK session identifier.
export function nativeThreadIdForSession(
  session: Pick<ProviderSession, "provider" | "resumeCursor">,
): string | undefined {
  const cursor = session.resumeCursor;
  if (!cursor || typeof cursor !== "object") return undefined;
  const id = (() => {
    switch (session.provider) {
      case "codex":
        return "threadId" in cursor ? cursor.threadId : undefined;
      case "claudeAgent":
        if ("resume" in cursor && typeof cursor.resume === "string") return cursor.resume;
        return "sessionId" in cursor ? cursor.sessionId : undefined;
      case "pi":
      case "cursor":
      case "opencode":
      case "grok":
        return "sessionId" in cursor ? cursor.sessionId : undefined;
      default:
        return undefined;
    }
  })();
  return typeof id === "string" && id.trim() !== "" ? id : undefined;
}

// Never copy a provider's original cursor across switches. Reconstruct only
// the supported native id and let the adapter verify that it still exists.
export function resumeCursorForReturn(provider: ProviderSession["provider"], id: string) {
  if (!id.trim()) return undefined;
  switch (provider) {
    case "codex":
      return { threadId: id };
    case "claudeAgent":
      return { resume: id };
    case "pi":
    case "cursor":
    case "grok":
    case "opencode":
      return { schemaVersion: 1, sessionId: id };
    default:
      return undefined;
  }
}

const encodeIdentity = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      driver: Schema.String,
      key: Schema.String,
      workspace: Schema.String,
      runtimeMode: Schema.String,
      selection: ModelSelection,
    }),
  ),
);

// A configured instance can be repointed to another account or home.
// Do not store its raw continuation key in the run projection.
export const providerReturnIdentity = Effect.fn("providerReturnIdentity")(function* (
  crypto: Crypto.Crypto,
  routing: ProviderInstanceRoutingInfo,
  workspace: string | undefined,
  runtimeMode: RuntimeMode,
  selection: ModelSelection,
) {
  if (!workspace) return undefined;
  return yield* encodeIdentity({
    driver: routing.driverKind,
    key: routing.continuationIdentity.continuationKey,
    workspace,
    runtimeMode,
    selection,
  }).pipe(
    Effect.flatMap((value) => crypto.digest("SHA-256", new TextEncoder().encode(value))),
    Effect.map(Encoding.encodeHex),
    Effect.orElseSucceed(() => undefined),
  );
});
