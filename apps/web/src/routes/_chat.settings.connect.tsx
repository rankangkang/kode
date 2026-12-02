import { createFileRoute, Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ConnectManagement } from "../components/settings/ConnectManagement";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";

export const Route = createFileRoute("/_chat/settings/connect")({
  component: SettingsConnectRoute,
});

function SettingsConnectRoute() {
  const gt = useGT();
  return (
    <SettingsPageContainer>
      <ConnectManagement />
      <SettingsSection title={gt("Share a host")}>
        <SettingsRow
          title={gt("Host settings and device approval")}
          description={gt(
            "Manage your own host's Connect binding and device approvals in Sharing & access. A host reference is available once a binding is active.",
          )}
          control={
            <Button render={<Link to="/settings/access" />} size="sm" variant="outline">
              <T>Sharing & access</T>
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
