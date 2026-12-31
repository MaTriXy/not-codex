import {
  AuthRelayConfigureScope,
  type AuthEnvironmentScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
} from "@notcodex/contracts/auth";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";

const RELAY_SCOPES = new Set<AuthEnvironmentScope>([
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthRelayConfigureScope,
]);

/** Without Not Codex Connect a relay permission does nothing, so a pairing link does not offer it. */
export function usablePairingScopes(
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  hasConnect = hasCloudPublicConfig(),
): ReadonlyArray<AuthEnvironmentScope> {
  return hasConnect ? scopes : scopes.filter((scope) => !RELAY_SCOPES.has(scope));
}
