import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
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
  const navigate = useNavigate();
  return (
    <SettingsPageContainer>
      <ConnectManagement
        onManageSavedConnection={() => void navigate({ to: "/settings/connections" })}
      />
      <SettingsSection title={gt`Share a host`}>
        <SettingsRow
          title={gt`Host settings and device approval`}
          description={gt`Manage host sharing, device approvals and the host QR code.`}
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
