import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import * as Schema from "effect/Schema";

export const PeerAccess = Schema.Literals([
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "full-access",
]);
export type PeerAccess = typeof PeerAccess.Type;
export const PeerLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  urls: Schema.NonEmptyArray(TrimmedNonEmptyString),
  access: PeerAccess,
  linkedAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
  lastReachedAt: Schema.NullOr(Schema.DateTimeUtc),
  lastError: Schema.NullOr(Schema.String),
});
export type PeerLink = typeof PeerLink.Type;
export const PeerLinkSummary = Schema.Struct({
  ...PeerLink.fields,
  status: Schema.Literals(["reachable", "unreachable", "expired"]),
});
export type PeerLinkSummary = typeof PeerLinkSummary.Type;
export const PeerLinkName = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
});
export const PeerLinkCreateInput = Schema.Struct({
  url: TrimmedNonEmptyString,
  alternateUrls: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(7)),
  ),
  pairingCode: TrimmedNonEmptyString,
  access: PeerAccess,
  expectedEnvironmentId: Schema.optionalKey(EnvironmentId),
});
export type PeerLinkCreateInput = typeof PeerLinkCreateInput.Type;
export const PeerLinkRemoveInput = Schema.Struct({ environmentId: EnvironmentId });
export const PeerLinkRemoveResult = Schema.Struct({
  removed: Schema.Boolean,
  endedThere: Schema.Boolean,
});
export class PeerLinkError extends Schema.TaggedErrorClass<PeerLinkError>()(
  "PeerLinkError",
  {
    reason: Schema.Literals([
      "unreachable",
      "incompatible",
      "self",
      "pairing_rejected",
      "expired",
      "unknown_link",
      "storage",
      "disabled",
    ]),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}
export const PeerClient = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  access: PeerAccess,
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
});
export const PeerConnections = Schema.Struct({
  links: Schema.Array(PeerLinkSummary),
  clients: Schema.Array(PeerClient),
});
export type PeerConnections = typeof PeerConnections.Type;
