import { ClientSurface, type OrchestrationClientOrigin } from "@notcodex/contracts";
import * as Schema from "effect/Schema";

const isSurface = Schema.is(ClientSurface);

// Attribution is optional, self-reported and never used for authorization.
export function clientCommandOptions(
  surface: string | null | undefined,
  version?: string | null,
): { readonly origin: OrchestrationClientOrigin } | undefined {
  const appVersion = version?.trim();
  const origin = {
    ...(isSurface(surface) ? { surface } : {}),
    ...(appVersion && appVersion.length <= 64 && !/[\r\n]/.test(appVersion) ? { appVersion } : {}),
  };
  return origin.surface || origin.appVersion ? { origin } : undefined;
}
