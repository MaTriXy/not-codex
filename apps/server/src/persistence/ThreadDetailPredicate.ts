import type * as SqlClient from "effect/unstable/sql/SqlClient";

// Paging watermarks and socket replay must describe exactly the same events
// as the live isThreadDetailEvent filter.
export const threadDetailPredicate = (sql: SqlClient.SqlClient) => sql`(event_type IN (
            'thread.message-sent',
            'thread.session-stop-requested',
            'thread.archived',
            'thread.proposed-plan-upserted',
            'thread.activity-appended',
            'thread.turn-diff-completed',
            'thread.reverted',
            'thread.session-set'
          )
          OR (event_type = 'thread.meta-updated' AND (
            json_type(payload_json,'$.workspaceMove')='object' OR json_extract(payload_json, '$.queueMove') IS NOT NULL OR json_type(payload_json,'$.queueRelease')='object'
            OR json_type(payload_json, '$.modelSelection') = 'object'
          ))
          OR (event_type = 'thread.turn-start-requested' AND (
            json_extract(payload_json, '$.queueAfterActive') = 1
            OR json_extract(payload_json, '$.releasedRunId') IS NOT NULL
          ))
          OR (event_type = 'thread.turn-interrupt-requested' AND (json_extract(payload_json, '$.turnId') IS NULL OR json_extract(payload_json,'$.holdQueue')=1)))`;
