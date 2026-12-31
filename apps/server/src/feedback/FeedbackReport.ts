import { AgentFeedbackKind, AgentFeedbackTrace } from "@notcodex/contracts/agentFeedback";
import { resolveNotCodexMcpToolId } from "@notcodex/shared/notCodexMcpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "Not Codex tool name, `notcodex` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `notcodex_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in Not Codex under Settings > Maintenance, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `notcodex feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `notcodex feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "notcodex feedback cli";

/** Listed `notcodex` command paths a report may name. */
const NOT_CODEX_CORE_CLI_COMMANDS: ReadonlyArray<string> = [
  "notcodex",
  "notcodex help",
  "notcodex serve",
  "notcodex app",
  "notcodex pair",
  "notcodex auth",
  "notcodex auth connect-device",
  "notcodex auth connect-device approve",
  "notcodex auth connect-device list",
  "notcodex auth connect-device revoke",
  "notcodex auth pairing",
  "notcodex auth pairing create",
  "notcodex auth pairing list",
  "notcodex auth pairing revoke",
  "notcodex auth session",
  "notcodex auth session issue",
  "notcodex auth session list",
  "notcodex auth session revoke",
  "notcodex environment",
  "notcodex environment name",
  "notcodex environment link",
  "notcodex environment list",
  "notcodex environment unlink",
  "notcodex mcp",
  "notcodex mcp url",
  "notcodex browser",
  "notcodex browser open",
  "notcodex browser setup",
  "notcodex project",
  "notcodex project add",
  "notcodex project remove",
  "notcodex project rename",
  "notcodex thread",
  "notcodex thread list",
  "notcodex thread start",
  "notcodex thread send",
  "notcodex thread show",
  "notcodex thread configure",
  "notcodex thread settle",
  "notcodex thread unsettle",
  "notcodex usage",
  "notcodex usage limits",
  "notcodex usage tokens",
  "notcodex usage cost",
  "notcodex feedback",
  "notcodex feedback list",
  "notcodex workflow",
  "notcodex workflow start",
  "notcodex workflow list",
  "notcodex workflow show",
  "notcodex workflow resume",
  "notcodex workflow cancel",
  "notcodex workflow signal",
  "notcodex workflow withdraw",
  "notcodex workflow questions",
  "notcodex workflow hooks",
  "notcodex workflow store",
  "notcodex workflow store list",
  "notcodex workflow store set",
  "notcodex workflow store delete",
  "notcodex up",
  "notcodex status",
  "notcodex service",
  "notcodex service install",
  "notcodex service restart",
  "notcodex service uninstall",
  "notcodex service status",
  "notcodex service protect",
  "notcodex update",
  "notcodex install",
  "notcodex uninstall",
  "notcodex theme",
  "notcodex theme set",
  "notcodex theme clear",
  "notcodex theme show",
  "notcodex trace",
  "notcodex trace summary",
  "notcodex doctor",
  "notcodex policy",
  "notcodex policy show",
  "notcodex policy check",
  "notcodex policy templates",
  "notcodex policy settings",
  "notcodex policy sign",
  "notcodex triage",
  "notcodex connect",
  "notcodex connect link",
  "notcodex connect login",
  "notcodex connect logout",
  "notcodex connect publish",
  "notcodex connect request",
  "notcodex connect request status",
  "notcodex connect request cancel",
  "notcodex connect status",
  "notcodex connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `not-codex-direct` for Not Codex tools it keeps out of Code Mode.
const NOT_CODEX_CORE_PREFIX = /^(?:mcp[-_]{1,2})?not[-_]codex(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered Not Codex tool however a provider prefixed it, else undefined. */
export const resolveNotCodexToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveNotCodexMcpToolId(name) ?? name.replace(NOT_CODEX_CORE_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `not-codex-<thread>_`, underscores and all: the longest name wins.
  if (!/^not-codex-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a Not Codex tool, a `notcodex` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (NOT_CODEX_CORE_CLI_COMMANDS.includes(subject)) return subject;
  return resolveNotCodexToolName(subject, toolNames) ?? "general";
};
