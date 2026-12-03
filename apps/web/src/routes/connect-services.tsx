import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { ConnectManagement } from "../components/settings/ConnectManagement";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";

export const Route = createFileRoute("/connect-services")({
  component: ConnectServicesPage,
});

function ConnectServicesPage() {
  const navigate = useNavigate();
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={<T>Connect services</T>}
        description={<T>Sign in to a trusted Connect service and select an environment.</T>}
      />
      <div className="mt-5">
        <ConnectManagement standalone />
      </div>
      <div className="mt-5 flex justify-end">
        <Button variant="outline" onClick={() => void navigate({ to: "/" })}>
          <T>Continue to workspace</T>
        </Button>
      </div>
    </StandalonePage>
  );
}
