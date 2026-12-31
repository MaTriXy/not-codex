import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/** Every integration, also the ones a server does not serve yet, so old clients can decode new rows. */
export const IntegrationId = Schema.Literals(["monkey-d-loopy", "loopany", "open-kritt"]);
export type IntegrationId = typeof IntegrationId.Type;

export const IntegrationState = Schema.Literals([
  "disabled",
  "disconnected",
  "connecting",
  "ready",
  "error",
]);
export type IntegrationState = typeof IntegrationState.Type;

export const IntegrationDescriptor = Schema.Struct({
  id: IntegrationId,
  state: IntegrationState,
  /** The version of the bundled engine or of the connected server. */
  version: Schema.NullOr(TrimmedNonEmptyString),
  /** Why the integration is not ready. Never holds a credential. */
  detail: Schema.NullOr(Schema.String),
});
export type IntegrationDescriptor = typeof IntegrationDescriptor.Type;

export const IntegrationListResult = Schema.Struct({
  integrations: Schema.Array(IntegrationDescriptor),
});
export type IntegrationListResult = typeof IntegrationListResult.Type;

export const IntegrationRequestErrorCode = Schema.Literals([
  "invalid-config",
  "invalid-spec",
  "not-found",
  "not-allowed",
  "busy",
  "recovery-data-missing",
  "version-mismatch",
  "connection-failed",
  "execution-failed",
]);
export type IntegrationRequestErrorCode = typeof IntegrationRequestErrorCode.Type;

/** `reason` is shown to people. It never holds a credential, an input value or a raw cause. */
export class IntegrationRequestError extends Schema.TaggedError<IntegrationRequestError>()(
  "IntegrationRequestError",
  {
    code: IntegrationRequestErrorCode,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
