import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/unstable/ai";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import {
  organizationAccess,
  OrganizeInput,
  OrganizeResult,
} from "../../../orchestration-v2/ThreadOrganization.ts";
import { ThreadSettlementService } from "../../../orchestration-v2/ThreadSettlementService.ts";

const toolkit = Toolkit.make(
  Tool.make("notcodex_thread_organize", {
    description:
      "Organize the current thread when the user asks. Use pin, unpin, snooze, unsnooze, settle, unsettle or archive outside Plan mode. Omit snoozedUntil for an indefinite snooze. Settle and archive wait for this turn to finish. New instructions, Stop or a failed turn cancel the request.",
    parameters: OrganizeInput,
    success: OrganizeResult,
    failure: Schema.String,
    dependencies: [McpInvocationContext],
  })
    .annotate(Tool.Title, "Organize this thread")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, organizationAccess.enabled),
);

export const ThreadOrganizationRegistrationLive = McpServer.toolkit(toolkit).pipe(
  Layer.provide(
    toolkit.toLayer(
      Effect.map(ThreadSettlementService, (service) =>
        toolkit.of({
          notcodex_thread_organize: (input) =>
            McpInvocationContext.use((scope) => service.organize(scope, input)).pipe(
              Effect.mapError((error) =>
                typeof error === "string"
                  ? error
                  : "Could not organize this thread. Check its current state.",
              ),
            ),
        }),
      ),
    ),
  ),
);
