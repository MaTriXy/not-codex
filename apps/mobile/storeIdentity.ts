/** Placeholders that no Expo or Apple account owns. */
const PLACEHOLDER_EAS_PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const PLACEHOLDER_APPLE_TEAM_ID = "XXXXXXXXXX";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The Expo project and Apple team that own the mobile app. They have no default, because an app
 * that is built or updated under a wrong account reaches the wrong users. Local builds work
 * without them. A build on Expo's servers stops.
 */
export function resolveStoreIdentity(env: Environment) {
  const easProjectId = env.NOT_CODEX_EAS_PROJECT_ID?.trim();
  const easOwner = env.NOT_CODEX_EAS_OWNER?.trim();
  const appleTeamId = env.NOT_CODEX_APPLE_TEAM_ID?.trim();

  const missing = [
    ...(easProjectId ? [] : ["NOT_CODEX_EAS_PROJECT_ID"]),
    ...(easOwner ? [] : ["NOT_CODEX_EAS_OWNER"]),
    ...(appleTeamId ? [] : ["NOT_CODEX_APPLE_TEAM_ID"]),
  ];
  if (missing.length > 0 && env.EAS_BUILD === "true") {
    throw new Error(
      `Set ${missing.join(", ")} before you build with EAS. Not Codex ships no Expo or Apple ids. ` +
        "See docs/upstream/hosted-services.md.",
    );
  }

  return {
    configured: missing.length === 0,
    easProjectId: easProjectId || PLACEHOLDER_EAS_PROJECT_ID,
    easOwner: easOwner || "matrixy",
    appleTeamId: appleTeamId || PLACEHOLDER_APPLE_TEAM_ID,
  };
}
