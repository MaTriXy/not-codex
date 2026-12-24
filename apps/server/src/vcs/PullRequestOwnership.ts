import { matchesLinkedPullRequestUrl } from "@notcodex/shared/sourceControl";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

// Archived threads retain ownership. A supporting PR in a stack can reserve
// a branch result just like the primary link.
export function isPullRequestReserved(
  sql: SqlClient.SqlClient,
  pr: { readonly number: number; readonly url: string },
) {
  return sql<{
    url: string;
  }>`SELECT json_extract(linked_pull_request_json,'$.url') AS url
      FROM projection_threads WHERE linked_pull_request_json IS NOT NULL AND deleted_at IS NULL
      AND json_extract(linked_pull_request_json,'$.number')=${pr.number}
      UNION ALL SELECT owner.url FROM projection_additional_pr_owners owner
      JOIN projection_threads t ON owner.thread_id=t.thread_id
      WHERE owner.number=${pr.number} AND t.deleted_at IS NULL`.pipe(
    Effect.map((links) => links.some((link) => matchesLinkedPullRequestUrl(link, pr.url))),
    // A transient database failure should keep unlinked threads visible.
    Effect.orElseSucceed(() => true),
  );
}
