import { ClientSettingsSchema, type ClientSettings } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fromLenientJson } from "./schemaJson.ts";

const ClientSettingsDocumentSchema = Schema.Struct({
  settings: ClientSettingsSchema,
});

const ClientSettingsJson = fromLenientJson(ClientSettingsSchema);
const LegacyClientSettingsDocumentJson = fromLenientJson(ClientSettingsDocumentSchema);
const decodeLegacyClientSettingsDocumentJson = Schema.decodeEffect(
  LegacyClientSettingsDocumentJson,
);
const decodeClientSettingsJsonValue = Schema.decodeEffect(ClientSettingsJson);
export const decodeClientSettingsJson = (
  raw: string,
): Effect.Effect<ClientSettings, Schema.SchemaError> =>
  decodeLegacyClientSettingsDocumentJson(raw).pipe(
    Effect.map((document) => document.settings),
    Effect.catchTags({
      SchemaError: () => decodeClientSettingsJsonValue(raw),
    }),
  );
export const encodeClientSettingsJson = Schema.encodeEffect(ClientSettingsJson);
