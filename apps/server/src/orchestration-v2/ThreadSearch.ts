import type {
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
  OrchestrationThreadSearchMatch,
} from "@notcodex/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@notcodex/shared/composerTrigger";
import {
  compareMessageMatches,
  messageMatcher,
  messageSearchTokens,
} from "@notcodex/shared/messageSearch";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { isCjkWord } from "./messageSearchIndex.ts";
import { buildSearchSnippet } from "./SearchSnippet.ts";

type Candidate = Pick<
  OrchestrationThreadSearchMatch,
  "threadId" | "projectId" | "source" | "messageCreatedAt" | "messageId"
> & { text: string };
const MAX_HITS = 2000;
const MAX_CANDIDATES = 10000;
const MAX_SCAN = 20000;

export const searchThreadMessages = Effect.fn("ThreadSearch.messages")(function* (
  sql: SqlClient.SqlClient,
  input: OrchestrationSearchThreadsInput,
) {
  const { long } = messageSearchTokens(input.query);
  if (!long.length || input.query.includes("\0")) return { matches: [] };
  const tokens = long.flatMap((token) =>
    Array.from(token).length >= 3 ? [token] : isCjkWord(token) ? [" " + token] : [],
  );
  const indexed =
    tokens.length > 0 &&
    (yield* sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='orchestration_v2_message_search'`)
      .length > 0;
  // Quote every term so punctuation, operators and user quotes stay literal.
  const expression = tokens.map((token) => '"' + token.replaceAll('"', '""') + '"').join(" ");
  const candidates = indexed
    ? sql`SELECT k.message_id FROM orchestration_v2_message_search f
      CROSS JOIN orchestration_v2_search_keys k ON k.id=f.rowid
      WHERE orchestration_v2_message_search MATCH ${expression}
      ORDER BY f.rowid DESC LIMIT ${MAX_CANDIDATES}`
    : sql`SELECT message_id FROM projection_thread_messages
      WHERE is_streaming=0 AND role IN ('assistant','user')
      ORDER BY created_at DESC,message_id DESC LIMIT ${MAX_SCAN}`;
  const match = messageMatcher(input.query);
  const best = new Map<string, OrchestrationThreadSearchMatch>();
  let hits = 0;
  // Read small batches. Avoid loading thousands of full transcripts on the synchronous SQLite connection.
  const ids = yield* sql<{ id: string }>`WITH candidates AS MATERIALIZED (${candidates})
    SELECT m.message_id AS id FROM candidates c
    CROSS JOIN projection_thread_messages m ON m.message_id=c.message_id
    CROSS JOIN projection_threads t ON t.thread_id=m.thread_id
    JOIN projection_projects p ON p.project_id=t.project_id AND p.deleted_at IS NULL
    WHERE t.archived_at IS NULL AND t.deleted_at IS NULL AND t.thread_id NOT GLOB 'task-*'
      AND NOT EXISTS(SELECT 1 FROM orchestration_v2_thread_forks f WHERE f.thread_id=t.thread_id
        AND json_type(f.source_json,'$.sideChatOf')='object')
      AND NOT EXISTS(SELECT 1 FROM peer_received_tasks r WHERE r.thread_id=t.thread_id)
      ${input.projectId ? sql`AND t.project_id=${input.projectId}` : sql``}
    ORDER BY m.created_at DESC,m.message_id DESC`;
  for (let i = 0; i < ids.length && hits < MAX_HITS; i += 128) {
    const rows =
      yield* sql<Candidate>`SELECT m.message_id AS messageId,m.thread_id AS threadId,t.project_id AS projectId,
      m.created_at AS messageCreatedAt,m.role AS source,coalesce(m.search_text,m.text) AS text
      FROM projection_thread_messages m JOIN projection_threads t ON t.thread_id=m.thread_id
      WHERE m.message_id IN ${sql.in(ids.slice(i, i + 128).map((row) => row.id))}
        AND t.deleted_at IS NULL AND t.archived_at IS NULL AND m.is_streaming=0 AND m.role IN ('assistant','user')
        AND m.text!=${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}
      ORDER BY m.created_at DESC,m.message_id DESC`;
    for (const { text, ...message } of rows) {
      const result = match(text);
      if (!result) continue;
      const previous = best.get(message.threadId);
      const count = (previous?.hits ?? 0) + 1;
      best.set(
        message.threadId,
        previous && (previous.quality ?? 0) >= result.quality
          ? { ...previous, hits: count }
          : {
              ...message,
              quality: result.quality,
              hits: count,
              snippet: buildSearchSnippet(text, result.offset),
            },
      );
      if (++hits >= MAX_HITS) break;
    }
    if (i + 128 < ids.length) yield* Effect.yieldNow;
  }
  const matches = Array.from(best.values())
    .sort(compareMessageMatches)
    .slice(0, input.limit ?? 20);
  return { matches } satisfies OrchestrationSearchThreadsResult;
});
