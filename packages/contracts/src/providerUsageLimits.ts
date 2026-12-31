import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** One usage limit of an account. The id is stable, so sparse updates replace only their own window. */
export const ProviderUsageWindow = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["session", "weekly", "monthly", "other"]),
  label: TrimmedNonEmptyString,
  usedPercent: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  /** The reading no longer applies after this time. */
  resetsAt: Schema.optionalKey(IsoDateTime),
  windowDurationMins: Schema.optionalKey(PositiveInt),
  /** When the provider first reported this reading. */
  observedAt: IsoDateTime,
});
export type ProviderUsageWindow = typeof ProviderUsageWindow.Type;

/** The latest limits of one configured provider instance. Two instances never share an entry. */
export const ProviderUsageLimits = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  windows: ForwardCompatibleArray(ProviderUsageWindow),
});
export type ProviderUsageLimits = typeof ProviderUsageLimits.Type;

/** Every event is complete, so a reconnecting client needs no replay. */
export const ProviderUsageLimitsSnapshot = Schema.Struct({
  providers: ForwardCompatibleArray(ProviderUsageLimits),
});
export type ProviderUsageLimitsSnapshot = typeof ProviderUsageLimitsSnapshot.Type;
