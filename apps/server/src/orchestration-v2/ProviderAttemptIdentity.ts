import type { ProviderSession } from "@notcodex/contracts";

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
