import type { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

// A delete removes V2 runs, so ordinary run recovery can no longer find their
// work. During bootstrap use the final thread projection, never an intermediate
// deletion in the event log. A later create can reuse the same thread ID.
export const retireDeletedProviderWork = Effect.fn("retireDeletedProviderWork")(function* (
  sql: SqlClient.SqlClient,
  deletion?: { readonly threadId: ThreadId; readonly deletedAt: string },
) {
  const endedAt = deletion
    ? sql`${deletion.deletedAt}`
    : sql`(SELECT t.deleted_at FROM projection_threads t WHERE t.thread_id = work.thread_id)`;
  const deleted = deletion
    ? sql`work.thread_id = ${deletion.threadId}`
    : sql`${endedAt} IS NOT NULL`;

  yield* sql`UPDATE orchestration_v2_effect_outbox AS work
    SET status='cancelled', updated_at=${endedAt}, completed_at=${endedAt},
      lease_owner=NULL, lease_expires_at=NULL
    WHERE status IN ('pending','running') AND ${deleted}`;
  yield* sql`DELETE FROM projection_turns AS work
    WHERE state='pending' AND turn_id IS NULL AND checkpoint_turn_count IS NULL AND ${deleted}`;
  yield* sql`UPDATE projection_turns AS work
    SET state='interrupted', completed_at=${endedAt}
    WHERE state='running' AND ${deleted}`;
  yield* sql`UPDATE projection_thread_sessions AS work
    SET status='stopped', active_turn_id=NULL, updated_at=${endedAt}
    WHERE (status IN ('starting','running','ready') OR active_turn_id IS NOT NULL) AND ${deleted}`;

  // Retain the binding for the live adapter shutdown and preserve resume data.
  yield* sql`UPDATE provider_session_runtime AS work
    SET status='stopped', last_seen_at=${endedAt},
      runtime_payload_json=CASE WHEN json_valid(runtime_payload_json)
        THEN json_set(runtime_payload_json,'$.activeTurnId',NULL) ELSE runtime_payload_json END
    WHERE status IN ('starting','running') AND ${deleted}`;
});
