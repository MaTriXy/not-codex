import type { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Terminal notifications omit the task name. After restart or cache eviction
// use the latest usable title, including launches outside the detail window.
export const makeTaskTitleLookup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("TaskTitleLookup.find")(function* (threadId: ThreadId, taskId: string) {
    const [row] = yield* sql<{ title: string }>`
      SELECT CASE
        WHEN json_type(payload_json,'$.title')='text' THEN json_extract(payload_json,'$.title')
        WHEN kind='task.started' AND json_type(payload_json,'$.detail')='text'
          THEN json_extract(payload_json,'$.detail')
      END AS title
      FROM projection_thread_activities
      WHERE thread_id=${threadId} AND kind IN ('task.started','task.progress')
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.taskId') END = ${taskId}
        AND length(trim(title,char(9,10,11,12,13,32,160)))>0
      ORDER BY sequence DESC, created_at DESC, activity_id DESC LIMIT 1`;
    return row?.title;
  });
});
