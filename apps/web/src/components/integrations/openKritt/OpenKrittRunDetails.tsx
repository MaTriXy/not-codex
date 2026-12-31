import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationRun } from "@notcodex/contracts/integrations/runs";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { ShieldIcon } from "lucide-react";

import { Button } from "../../ui/button";

export function OpenKrittRunDetails({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: IntegrationRun;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      render={
        <Link
          to="/security"
          search={{ env: environmentId, project: run.projectId ?? undefined, scan: run.id }}
        />
      }
    >
      <ShieldIcon />
      <T>Show the scan and its findings</T>
    </Button>
  );
}
