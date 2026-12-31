import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ListIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsSection,
} from "../settings/settingsLayout";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { useSearchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { integrationUis } from "./integrationUis";
import { integrationEnvironment } from "./state";

export function IntegrationsSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environment, connectedEnvironments } = useSettingsScope();
  const shown = environment ?? connectedEnvironments[0];
  const environmentId = shown?.environmentId;
  const query = useEnvironmentQuery(
    environmentId === undefined ? null : integrationEnvironment.list({ environmentId, input: {} }),
  );
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...setting("integrations")}
        variant="plain"
        description={gt`Start work in other tools and follow it here. Every agent step is an ordinary thread.`}
        headerAction={
          <Button
            size="sm"
            variant="outline"
            render={
              <Link
                to="/integration-runs"
                search={environmentId === undefined ? {} : { env: environmentId }}
              />
            }
          >
            <ListIcon />
            <T context="open the list of integration runs">Open runs</T>
          </Button>
        }
      >
        {environmentId === undefined ? (
          <p className="px-3 text-sm text-muted-foreground sm:px-4">
            <T>Connect an environment to use integrations.</T>
          </p>
        ) : query.data === null ? (
          query.error === null ? (
            <SettingsLoadingNotice />
          ) : (
            <p className="px-3 text-sm text-destructive-foreground sm:px-4" role="alert">
              {query.error}
            </p>
          )
        ) : environment === undefined && connectedEnvironments.length > 1 ? (
          <p className="px-3 text-xs text-muted-foreground sm:px-4">
            <T>
              Shown for <Var>{shown?.label}</Var>. Choose another environment above.
            </T>
          </p>
        ) : null}
      </SettingsSection>
      {environmentId === undefined
        ? null
        : integrationUis.map(({ id, Settings }) => {
            const integration = query.data?.integrations.find((entry) => entry.id === id);
            return integration === undefined ? null : (
              <Settings
                key={`${environmentId}:${id}`}
                environmentId={environmentId}
                integration={integration}
              />
            );
          })}
    </SettingsPageContainer>
  );
}
