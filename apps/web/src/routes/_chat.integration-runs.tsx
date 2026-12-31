import { createFileRoute } from "@tanstack/react-router";

import { IntegrationRunsPage } from "../components/integrations/IntegrationRunsPage";
import { readIntegrationRunsSearch } from "../components/integrations/runs.logic";

export const Route = createFileRoute("/_chat/integration-runs")({
  validateSearch: readIntegrationRunsSearch,
  component: IntegrationRunsPage,
});
