import { useAtomValue } from "@effect/atom-react";
import { ArrowLeftIcon } from "lucide-react";
import { createFileRoute, Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import {
  isConnectServerBuild,
  type legacyConnectLocation,
  loadDefaultService,
} from "../cloud/connectServer";
import { useEnvironments } from "../state/environments";
import { connectManagement } from "../connection/connect";
import { ConnectWelcome } from "../components/ConnectWelcome";
import { ConnectManagement } from "../components/settings/ConnectManagement";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";

declare module "@tanstack/react-router" {
  interface HistoryState {
    resumeConnect?: true | NonNullable<ReturnType<typeof legacyConnectLocation>>;
  }
}

export const Route = createFileRoute("/connect-services")({
  loader: () => (isConnectServerBuild ? loadDefaultService() : null),
  component: ConnectServicesPage,
});

function ConnectServicesPage() {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const defaultService = Route.useLoaderData();
  const { environments } = useEnvironments();
  const services = useAtomValue(connectManagement.instances);
  const available = useAtomValue(connectManagement.managementAvailable);
  const page = useLocation({ select: (location) => location.searchStr });
  const publicPage = isConnectServerBuild ? new URLSearchParams(page).get("connectPage") : null;
  const canContinue =
    !isConnectServerBuild ||
    environments.some(
      ({ connection, entry }) =>
        entry.target._tag !== "KodeConnectConnectionTarget" || connection.phase === "connected",
    );
  const resume = useLocation({ select: (location) => location.state.resumeConnect });
  const [resumePaused, setResumePaused] = useState(false);
  const pauseDefaultResume = () => {
    if (resume === true) setResumePaused(true);
  };

  // The catalog can be ready before Connect verifies and re-registers the saved hosts.
  if (isConnectServerBuild && !publicPage && resume && !resumePaused) {
    const restored = environments.find(
      ({ entry, connection }) =>
        connection.phase === "connected" &&
        entry.target._tag === "KodeConnectConnectionTarget" &&
        (resume === true ||
          (entry.target.source.instanceId === resume.service &&
            entry.target.environmentId === resume.host)),
    );
    if (restored) {
      if (resume !== true && resume.thread) {
        return (
          <Navigate
            to="/$environmentId/$threadId"
            params={{ environmentId: restored.environmentId, threadId: resume.thread }}
            replace
          />
        );
      }
      return <Navigate to="/" replace />;
    }
  }
  if (publicPage === "home" || publicPage === "download") {
    const configured = services.some(
      (service) => service.providerId === "kode-connect" || service.account,
    );
    return (
      <ConnectWelcome
        origin={defaultService?.origin ?? window.location.origin}
        links={defaultService?.setupLinks}
        download={publicPage === "download"}
        signIn={Boolean(
          defaultService?.sameOrigin && available && !configured && !environments.length,
        )}
        hasHost={
          environments.length > 0 || services.some((service) => service.environments.length > 0)
        }
      />
    );
  }
  return (
    <StandalonePage>
      <StandalonePageHeader
        context={
          isConnectServerBuild ? (
            <Button render={<a href="/" />} variant="ghost-muted" size="sm">
              <ArrowLeftIcon aria-hidden />
              <T>Home</T>
            </Button>
          ) : null
        }
        title={<T>Connect services</T>}
        description={<T>Sign in to a trusted Connect service and select an environment.</T>}
      />
      <div
        className="mt-5"
        onPointerDownCapture={pauseDefaultResume}
        onKeyDownCapture={pauseDefaultResume}
      >
        <ConnectManagement
          standalone
          defaultService={defaultService}
          onSelectHost={(service, host) => {
            if (resume && resume !== true) {
              setResumePaused(resume.service !== service || resume.host !== host);
            }
          }}
        />
      </div>
      {isConnectServerBuild &&
        environments.map(({ entry, environmentId, connection, label }) => {
          if (
            entry.target._tag !== "KodeConnectConnectionTarget" ||
            connection.phase === "connected"
          )
            return null;
          return (
            <div key={environmentId} className="mt-3 wrap-anywhere">
              <Alert variant={connection.phase === "error" ? "error" : "info"} role="status">
                <AlertTitle>
                  {connection.awaitingApproval
                    ? gt`${{ environment: label }} is waiting to approve this device`
                    : label}
                </AlertTitle>
                <AlertDescription>
                  {connection.verificationCode ? (
                    <bdi className="font-mono text-base tracking-widest tabular-nums select-text">
                      {connection.verificationCode}
                    </bdi>
                  ) : (
                    connectionStatusText(connection, resolve)
                  )}
                </AlertDescription>
              </Alert>
            </div>
          );
        })}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {!canContinue ? (
          <Button variant="outline" onClick={() => void navigate({ to: "/settings/connections" })}>
            <T>Add pairing link</T>
          </Button>
        ) : null}
        {environments.length > 0 || !isConnectServerBuild ? (
          <Button
            variant="outline"
            disabled={!canContinue}
            onClick={() => void navigate({ to: "/" })}
          >
            <T>Continue to workspace</T>
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}
