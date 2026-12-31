import type { OpenKrittFinding } from "@notcodex/contracts/integrations/openKritt";

import { toOpenKrittFinding } from "../findings.ts";
import { decodeOpenKrittFindingDetail } from "../schemas.ts";
import { findingResponse, FULL_COMMIT_SHA } from "./fixtures.ts";

/** A finding as the server keeps it. */
export const finding = (changes: Partial<OpenKrittFinding> = {}): OpenKrittFinding => ({
  ...toOpenKrittFinding(decodeOpenKrittFindingDetail(findingResponse), {
    commitSha: FULL_COMMIT_SHA,
    snapshotId: null,
  }),
  ...changes,
});
