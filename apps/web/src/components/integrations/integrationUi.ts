import type { EnvironmentId, ProjectId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationDescriptor, IntegrationId } from "@notcodex/contracts/integrations/base";
import type { IntegrationRun } from "@notcodex/contracts/integrations/runs";
import type { ComponentType } from "react";

/** What one integration shows on the shared pages. */
export interface IntegrationUi {
  readonly id: IntegrationId;
  /** Its section on the Integrations settings page. */
  readonly Settings: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly integration: IntegrationDescriptor;
    /** The project that the settings page is narrowed to. */
    readonly projectId: ProjectId | undefined;
  }>;
  /** Parts of a run that only this integration has, under the shared parts. */
  readonly RunDetails?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly run: IntegrationRun;
  }>;
}

/** Product names, so they are not translated. */
export const INTEGRATION_NAMES: Readonly<Record<IntegrationId, string>> = {
  "monkey-d-loopy": "Monkey D. Loopy",
  "open-kritt": "Open Kritt",
};
