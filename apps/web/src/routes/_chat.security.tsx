import { createFileRoute } from "@tanstack/react-router";

import { readSecuritySearch } from "../components/integrations/openKritt/openKritt.logic";
import { SecurityPage } from "../components/integrations/openKritt/SecurityPage";

export const Route = createFileRoute("/_chat/security")({
  validateSearch: readSecuritySearch,
  component: SecurityPage,
});
