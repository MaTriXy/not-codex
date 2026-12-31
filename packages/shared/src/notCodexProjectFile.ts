import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  NotCodexProjectFile,
  NOT_CODEX_CORE_PROJECT_FILE_SCHEMA_URL,
} from "@notcodex/contracts/notCodexProjectFile";

import { fromLenientJson } from "./schemaJson.ts";

export const NotCodexProjectFileFromJson = fromLenientJson(NotCodexProjectFile);

const decodeNotCodexProjectFile = Schema.decodeExit(NotCodexProjectFileFromJson);

export function parseNotCodexProjectFile(contents: string): NotCodexProjectFile | null {
  const decoded = decodeNotCodexProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildNotCodexProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(NotCodexProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: NOT_CODEX_CORE_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
