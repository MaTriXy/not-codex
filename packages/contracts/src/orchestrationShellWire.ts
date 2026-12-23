import type { OrchestrationProjectShell, OrchestrationThreadShell } from "./orchestration.ts";

import { isRow, type Row, snapshotStrings, withSnapshotWire } from "./orchestrationWire.ts";
import type * as Schema from "effect/Schema";

// Version 1 omits only required values that can be reconstructed exactly.
// Missing optional fields stay missing, including pins, snoozes and agent state.
const threadDefaults = {
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  session: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
} satisfies Partial<OrchestrationThreadShell>;
const projectDefaults = {
  defaultModelSelection: null,
} satisfies Partial<OrchestrationProjectShell>;
const threadKeys = ["projectId", "branch", "worktreePath"] as const;
const projectKeys = ["id", "workspaceRoot"] as const;

// Only these schema-defined strings can be encoded as dictionary positions.
// Do not traverse arbitrary model options or text supplied by the user.
function visitStrings(row: Row, project: boolean, visit: (record: Row, key: string) => void) {
  for (const key of project ? projectKeys : threadKeys) visit(row, key);
  const model = project ? row.defaultModelSelection : row.modelSelection;
  if (isRow(model)) {
    visit(model, "instanceId");
    visit(model, "model");
  }
}

function transformRow(
  input: unknown,
  project: boolean,
  compact: boolean,
  encode: boolean,
  ref?: (row: Row, key: string) => void,
) {
  if (!isRow(input)) return input;
  const row = { ...input };
  if (compact) {
    for (const [key, value] of Object.entries(project ? projectDefaults : threadDefaults)) {
      if (encode) {
        if (row[key] === value) delete row[key];
      } else if (!Object.hasOwn(row, key)) row[key] = value;
    }
    if (encode) {
      if (row.updatedAt === row.createdAt) delete row.updatedAt;
      if (project && Array.isArray(row.scripts) && row.scripts.length === 0) delete row.scripts;
    } else {
      if (!Object.hasOwn(row, "updatedAt")) row.updatedAt = row.createdAt;
      if (project && !Object.hasOwn(row, "scripts")) row.scripts = [];
    }
  }
  if (ref) {
    const key = project ? "defaultModelSelection" : "modelSelection";
    if (isRow(row[key])) row[key] = { ...row[key] };
    visitStrings(row, project, ref);
  }
  return row;
}

function transformShell(input: unknown, encode: boolean): unknown {
  if (!isRow(input)) return input;
  const compact = input.compactShell === true;
  const dictionary = encode ? input.idTable === true : Array.isArray(input.ids);
  if (!compact && !dictionary) return input;
  const { idTable: _idTable, ids: table, compactShell: _compact, ...out } = input;
  if (compact && encode) out.compactShell = true;
  if (input.kind === "thread-upserted" || input.kind === "project-upserted") {
    const project = input.kind === "project-upserted";
    const key = project ? "project" : "thread";
    out[key] = transformRow(out[key], project, compact, encode);
    return out;
  }
  const snapshot = input.kind === "snapshot" ? out.snapshot : out;
  if (!isRow(snapshot)) return out;
  const rows = { ...snapshot };
  const { count, ref, ids } = snapshotStrings(encode, table);
  if (encode && dictionary) {
    for (const key of ["projects", "threads"]) {
      const list = rows[key];
      if (Array.isArray(list))
        for (const row of list) if (isRow(row)) visitStrings(row, key === "projects", count);
    }
  }
  for (const key of ["projects", "threads"]) {
    const list = rows[key];
    if (Array.isArray(list)) {
      if (compact && encode && list.length === 0) delete rows[key];
      else
        rows[key] = list.map((row) =>
          transformRow(row, key === "projects", compact, encode, dictionary ? ref : undefined),
        );
    } else if (compact && !encode && !Object.hasOwn(rows, key)) rows[key] = [];
  }
  const result = input.kind === "snapshot" ? { ...out, snapshot: rows } : rows;
  if (ids.length > 0) result.ids = ids;
  return result;
}

export function withShellWire<T, E>(schema: Schema.Codec<T, E>) {
  return withSnapshotWire(schema, transformShell);
}
