import { createFileRoute } from "@tanstack/react-router";

import { IntegrationsSettings } from "../components/integrations/IntegrationsSettings";

export const Route = createFileRoute("/_chat/settings/agent-integrations")({
  component: IntegrationsSettings,
});
