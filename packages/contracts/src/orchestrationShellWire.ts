import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import type { OrchestrationProjectShell, OrchestrationThreadShell } from "./orchestration.ts";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  const ids: string[] = [];
  if (encode && dictionary) {
    const count = (row: Row, key: string) => {
      const value = row[key];
      if (typeof value === "string" && value.length >= 8)
        counts.set(value, (counts.get(value) ?? 0) + 1);
    };
    for (const key of ["projects", "threads"]) {
      const list = rows[key];
      if (Array.isArray(list))
        for (const row of list) if (isRow(row)) visitStrings(row, key === "projects", count);
    }
  }
  const ref = (row: Row, key: string) => {
    const value = row[key];
    if (encode) {
      if (typeof value !== "string" || (counts.get(value) ?? 0) < 2) return;
      let index = positions.get(value);
      if (index === undefined) {
        index = ids.length;
        positions.set(value, index);
        ids.push(value);
      }
      row[key] = index;
    } else if (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      Array.isArray(table) &&
      typeof table[value] === "string"
    ) {
      row[key] = table[value];
    }
  };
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

// Decode through the original schema after expanding references. Invalid
// dictionary positions stay numeric and fail the field's string schema.
export function withShellWire<T, E>(schema: Schema.Codec<T, E>) {
  const codec = Schema.toCodecJson(schema);
  // The inner codec validates the expanded values. Avoid a second traversal
  // of the entire parsed JSON document by the outer transport codec.
  return Schema.Any.pipe(
    Schema.decodeTo(codec, {
      decode: SchemaGetter.transform(
        (value: unknown) => transformShell(value, false) as typeof codec.Encoded,
      ),
      encode: SchemaGetter.transform((value: typeof codec.Encoded) => transformShell(value, true)),
    }),
  );
}
