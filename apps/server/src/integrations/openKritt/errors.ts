import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

import type { WorkspaceReadError } from "../WorkspaceReads.ts";
import type { IntegrationRunStoreError } from "../IntegrationRunStore.ts";
import type { IntegrationSecretError } from "../IntegrationSecrets.ts";
import type { OpenKrittStoreError } from "./OpenKrittStore.ts";
import type { SnapshotFolderError } from "./snapshotFolder.ts";

export const failWith = (
  code: IntegrationRequestError["code"],
  reason: string,
  cause?: unknown,
): IntegrationRequestError =>
  new IntegrationRequestError({ code, reason, ...(cause === undefined ? {} : { cause }) });

const isRequestError = Schema.is(IntegrationRequestError);

/** These errors have a message for people, except the one of the database. */
export const asRequestError = Effect.mapError(
  (
    cause:
      | IntegrationRequestError
      | IntegrationRunStoreError
      | IntegrationSecretError
      | OpenKrittStoreError
      | SqlError.SqlError
      | SnapshotFolderError
      | WorkspaceReadError,
  ) =>
    isRequestError(cause)
      ? cause
      : failWith(
          "execution-failed",
          SqlError.isSqlError(cause) ? "The change could not be saved." : cause.message,
          cause,
        ),
);
