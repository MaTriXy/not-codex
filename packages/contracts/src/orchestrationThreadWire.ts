import type * as Schema from "effect/Schema";
import { isRow, type Row, snapshotStrings, withSnapshotWire } from "./orchestrationWire.ts";

// Only visit direct fields of known records. In particular, opaque activity
// payloads, attachments and provider options may have their own numeric IDs.
const lists = [
  "messages",
  "activities",
  "proposedPlans",
  "checkpoints",
  "waitingRuns",
  "additionalPullRequests",
];
const records = ["session", "latestTurn", "linkedPullRequest", "titleRegeneration"];

function visitIds(row: Row, visit: (row: Row, key: string) => void) {
  for (const key of Object.keys(row)) {
    if (key === "id" || key.endsWith("Id")) visit(row, key);
  }
}

function transformThread(input: unknown, encode: boolean): unknown {
  if (!isRow(input) || (encode ? input.idTable !== true : !Array.isArray(input.ids))) return input;
  const { idTable: _idTable, ids: table, ...out } = input;
  const snapshot = input.kind === "snapshot" ? out.snapshot : out;
  if (!isRow(snapshot) || !isRow(snapshot.thread)) return out;
  const { count, ref, ids } = snapshotStrings(encode, table);
  const source = snapshot.thread;
  if (encode) {
    visitIds(source, count);
    for (const key of records) if (isRow(source[key])) visitIds(source[key], count);
    for (const key of lists) {
      const list = source[key];
      if (Array.isArray(list)) for (const row of list) if (isRow(row)) visitIds(row, count);
    }
  }
  const copy = (row: Row) => {
    const next = { ...row };
    visitIds(next, ref);
    return next;
  };
  const thread = copy(source);
  for (const key of records) if (isRow(source[key])) thread[key] = copy(source[key]);
  for (const key of lists) {
    const list = source[key];
    if (Array.isArray(list)) thread[key] = list.map((row) => (isRow(row) ? copy(row) : row));
  }
  if (input.kind === "snapshot") out.snapshot = { ...snapshot, thread };
  else out.thread = thread;
  if (ids.length > 0) out.ids = ids;
  return out;
}

export function withThreadWire<T, E>(schema: Schema.Codec<T, E>) {
  return withSnapshotWire(schema, transformThread);
}
