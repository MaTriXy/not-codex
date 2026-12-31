import type { AuthAccessTokenResult, AuthClientMetadata } from "@notcodex/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";

export interface ConnectRenewalRequest {
  /** The device's last Not Codex Connect session token, even an expired one. */
  readonly accessToken: string;
  /** Proves the device's account sign-in is live. */
  readonly accountToken: string;
  readonly proofKeyThumbprint: string;
  readonly consumeProof: Effect.Effect<
    void,
    EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
  >;
  readonly requestMetadata: AuthClientMetadata;
}

/**
 * Lets a device Not Codex Connect approved in again while Not Codex Connect is out. Refuses everyone unless
 * `cloud/ConnectRenewal.ts` is provided.
 */
export class ConnectRenewal extends Context.Reference<{
  readonly renew: (
    request: ConnectRenewalRequest,
  ) => Effect.Effect<
    AuthAccessTokenResult,
    | EnvironmentAuth.ServerAuthInvalidCredentialError
    | EnvironmentAuth.ServerAuthInvalidRequestError
    | EnvironmentAuth.ServerAuthConnectApprovalPendingError
    | EnvironmentAuth.ServerAuthInternalError
  >;
}>("notcodex/auth/ConnectRenewal", {
  defaultValue: () => ({
    renew: () => Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
  }),
}) {}
