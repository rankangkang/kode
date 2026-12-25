import { useAuth } from "@clerk/react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CloudIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { APP_DISPLAY_NAME, DESKTOP_DOWNLOAD_URL } from "~/branding";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { signInConnect, useConnectSignInPending } from "../cloud/kodeConnectAuth";
import { connectManagement } from "../connection/connect";
import { isElectron } from "../env";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { InstallT3Commands } from "./InstallT3Commands";
import { retryClerkLoad, useClerkLoadFailed } from "./clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "./clerk/useT3ConnectAuthPrompt";
import { CloudEnvironmentConnectRows } from "./cloud/CloudEnvironmentConnectList";
import { Button } from "./ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { Spinner } from "./ui/spinner";
import { toastManager } from "./ui/toast";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { deriveConnectRecoveryState } from "@t3tools/client-runtime/state/connect";

/** Home screen for the hosted app before any computer is added. */
export function HostedEmptyState() {
  const gt = useGT();
  const messages = useMessages();
  const cloudEnabled = hasCloudPublicConfig();
  const localEnvironmentOff = isLocalEnvironmentDisabled();
  const instances = useAtomValue(connectManagement.instances);
  const isConnectReady = useAtomValue(connectManagement.isReady);
  const recovery = deriveConnectRecoveryState(instances, isConnectReady, {
    hasActiveEnvironment: false,
  });
  const singleRecovery =
    recovery.status === "reauth-required" && recovery.instances.length === 1
      ? recovery.instances[0]
      : null;
  const singleInstance = singleRecovery
    ? (instances.find((instance) => instance.id === singleRecovery.instanceId) ?? null)
    : null;
  const signInPending = useConnectSignInPending(singleInstance?.id ?? null);
  const signIn = () => {
    if (!singleInstance) return;
    void signInConnect(singleInstance).catch((error) => {
      toastManager.add({
        type: "error",
        title: gt`Connect sign-in failed`,
        description:
          thrownErrorMessage(error, messages) ?? gt`Check the service and sign in again.`,
      });
    });
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground md:text-muted-foreground/60">
              {APP_DISPLAY_NAME}
            </span>
          </div>
        </WorkspacePageHeader>

        {recovery.status === "loading" ? null : recovery.status === "reauth-required" ? (
          <Empty className="flex-1">
            <EmptyMedia variant="icon">
              <CloudIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>Sign in required</T>
              </EmptyTitle>
              <EmptyDescription>
                {singleRecovery ? (
                  singleRecovery.pendingHostLabels.length > 0 ? (
                    <T>
                      Sign in to <Var>{singleRecovery.name}</Var> again to reconnect{" "}
                      <Var>{singleRecovery.pendingHostLabels.join(", ")}</Var>.
                    </T>
                  ) : (
                    <T>
                      Sign in to <Var>{singleRecovery.name}</Var> again.
                    </T>
                  )
                ) : (
                  <T>Sign in again to reconnect your Connect services.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
            {recovery.instances.length > 1 ? (
              <ul className="w-full max-w-sm space-y-1 text-left text-sm text-muted-foreground">
                {recovery.instances.map((instance) => (
                  <li key={instance.instanceId} className="wrap-anywhere">
                    <bdi className="font-medium text-foreground">{instance.name}</bdi>
                    {instance.pendingHostLabels.length > 0 ? (
                      <>
                        <span aria-hidden="true"> · </span>
                        <bdi>{instance.pendingHostLabels.join(", ")}</bdi>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <EmptyContent>
              {singleInstance ? (
                <Button size="sm" disabled={signInPending} onClick={signIn}>
                  {signInPending ? <Spinner size="sm" /> : null}
                  <T>Sign in</T>
                </Button>
              ) : (
                <Button render={<Link to="/connect-services" />} size="sm">
                  <T>Sign in</T>
                </Button>
              )}
              <Button render={<Link to="/connect-services" />} variant="ghost-muted" size="sm">
                <T>Manage Connect services</T>
              </Button>
            </EmptyContent>
          </Empty>
        ) : recovery.status === "select-host" ? (
          <Empty className="flex-1">
            <EmptyMedia variant="icon">
              <CloudIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>Choose an environment</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Select a host from your signed-in Connect account.</T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button render={<Link to="/connect-services" />} size="sm">
                <T>Choose environment</T>
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                {localEnvironmentOff ? <T>This computer is off</T> : <T>No computer connected</T>}
              </EmptyTitle>
              <EmptyDescription>
                {localEnvironmentOff ? (
                  <T>Turn it back on, or connect a different computer.</T>
                ) : cloudEnabled ? (
                  <T>Your agents run on your computer.</T>
                ) : (
                  <T>Your agents run on your computer. Start Kode there first.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {localEnvironmentOff ? (
                <Button render={<Link to="/settings/connections" />} size="sm">
                  <T>Open Environments</T>
                </Button>
              ) : (
                <ol className="w-full space-y-4 text-left">
                  {cloudEnabled ? <T3ConnectSteps /> : <PairingSteps />}
                </ol>
              )}
              <Button render={<Link to="/connect-services" />} variant="outline" size="sm">
                <T>Manage Connect services</T>
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </div>
    </SidebarInset>
  );
}

function T3ConnectSteps() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // The connection runtime adds compatible computers by itself, which unmounts this screen.
  // A checkbox adds one it left out: a computer removed on this device earlier.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  return (
    <>
      <SetupStep number={1}>
        {loadFailed ? (
          <Button size="sm" onClick={retryClerkLoad}>
            <T>Retry sign-in</T>
          </Button>
        ) : isSignedIn ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <CheckIcon className="size-4" />
            <T>Signed in</T>
          </p>
        ) : (
          <Button size="sm" disabled={!isLoaded} onClick={openAuthPrompt}>
            <T>Sign in</T>
          </Button>
        )}
      </SetupStep>
      <SetupStep number={2}>
        <RunOnComputer command="kode connect" />
        {isSignedIn ? (
          <div className="mt-4 space-y-1.5">
            <CloudEnvironmentConnectRows
              primaryEnvironmentId={null}
              savedEnvironments={[]}
              refreshWhileEmpty
              selection={{
                selectedIds,
                onChange: (environmentId, selected) =>
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(environmentId);
                    else next.delete(environmentId);
                    return next;
                  }),
              }}
              empty={
                <p className="text-xs text-muted-foreground">
                  <T>Waiting for your computer…</T>
                </p>
              }
            />
          </div>
        ) : null}
      </SetupStep>
    </>
  );
}

function PairingSteps() {
  return (
    <>
      <SetupStep number={1}>
        <RunOnComputer command="kode pair" />
      </SetupStep>
      <SetupStep number={2}>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Add pairing link</T>
        </Button>
      </SetupStep>
    </>
  );
}

function SetupStep({
  number,
  children,
}: {
  readonly number: number;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span className="w-2 shrink-0 pt-1 text-muted-foreground">{number}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

function RunOnComputer({ command }: { readonly command: string }) {
  return (
    <>
      <p>
        <T>Run on your computer:</T>
      </p>
      <InstallT3Commands command={command} className="mt-2" />
      <a
        className="mt-2 inline-block text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        href={DESKTOP_DOWNLOAD_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        <T>Or download the desktop app</T>
      </a>
    </>
  );
}
