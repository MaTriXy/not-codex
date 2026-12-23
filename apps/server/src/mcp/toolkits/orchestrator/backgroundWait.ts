import { TrimmedNonEmptyString } from "@notcodex/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/unstable/ai";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { backgroundWaitFor } from "../../McpProviderSession.ts";

// EnabledWhen only receives a client profile. Resolve the authenticated
// request for discovery and recheck its binding on every invocation.
const canWait = () => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return !!scope && backgroundWaitFor(scope) !== undefined;
};

const toolkit = Toolkit.make(
  Tool.make("background_wait", {
    description:
      "Keep this thread working until listed background commands finish. Use task IDs from Claude. Set waiting=false to clear a wait. Set needsUserAction=true only when the user must act, such as signing in.",
    parameters: Schema.Struct({
      taskIds: Schema.Array(TrimmedNonEmptyString).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(20),
      ),
      waiting: Schema.optional(Schema.Boolean),
      needsUserAction: Schema.optional(Schema.Boolean),
    }),
    success: Schema.Struct({
      matched: Schema.Array(Schema.String),
      unmatched: Schema.Array(Schema.String),
    }),
    failure: Schema.String,
    dependencies: [McpInvocationContext],
  })
    .annotate(Tool.Title, "Wait on background work")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
    .annotate(McpSchema.EnabledWhen, canWait),
);

export const BackgroundWaitRegistrationLive = McpServer.toolkit(toolkit).pipe(
  Layer.provide(
    toolkit.toLayer({
      background_wait: (input) =>
        McpInvocationContext.use((scope) => {
          const wait = backgroundWaitFor(scope);
          return wait
            ? wait(input)
            : Effect.fail("Background waits are unavailable for this session.");
        }),
    }),
  ),
);
