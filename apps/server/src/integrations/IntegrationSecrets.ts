import type { IntegrationId } from "@notcodex/contracts/integrations/base";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

/** The message names the integration, never the value or the reason a file could not be read. */
export class IntegrationSecretError extends Schema.TaggedError<IntegrationSecretError>()(
  "IntegrationSecretError",
  {
    integration: Schema.String,
    operation: Schema.Literals(["read", "save", "remove"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} private data of the ${this.integration} integration.`;
  }
}

/**
 * Private data of the integrations: access tokens, and what a run needs to continue. It is stored in
 * the server's secret store, as files that only the owner of the server can read, and never in the
 * database, a log or an RPC result.
 */
export class IntegrationSecrets extends Context.Service<
  IntegrationSecrets,
  {
    readonly get: (
      integration: IntegrationId,
      name: string,
    ) => Effect.Effect<Option.Option<string>, IntegrationSecretError>;
    readonly set: (
      integration: IntegrationId,
      name: string,
      value: string,
    ) => Effect.Effect<void, IntegrationSecretError>;
    readonly remove: (
      integration: IntegrationId,
      name: string,
    ) => Effect.Effect<void, IntegrationSecretError>;
  }
>()("notcodex/integrations/IntegrationSecrets") {}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const secretName = (integration: IntegrationId, name: string) =>
    `integration-${integration}-${name}`;
  const failed = (integration: IntegrationId, operation: "read" | "save" | "remove") =>
    Effect.mapError(
      (cause: ServerSecretStore.SecretStoreError) =>
        new IntegrationSecretError({ integration, operation, cause }),
    );
  return IntegrationSecrets.of({
    get: Effect.fn("IntegrationSecrets.get")((integration: IntegrationId, name: string) =>
      store
        .get(secretName(integration, name))
        .pipe(
          Effect.map(Option.map((bytes) => decoder.decode(bytes))),
          failed(integration, "read"),
        ),
    ),
    set: Effect.fn("IntegrationSecrets.set")(
      (integration: IntegrationId, name: string, value: string) =>
        store
          .set(secretName(integration, name), encoder.encode(value))
          .pipe(failed(integration, "save")),
    ),
    remove: Effect.fn("IntegrationSecrets.remove")((integration: IntegrationId, name: string) =>
      store.remove(secretName(integration, name)).pipe(failed(integration, "remove")),
    ),
  });
});

export const layer = Layer.effect(IntegrationSecrets, make);
