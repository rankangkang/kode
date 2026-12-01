import { useAtomValue } from "@effect/atom-react";
import type { ConnectInstanceView, ConnectDirectoryView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { useGT, T } from "gt-react";
import { useState } from "react";
import { connectManagement } from "../../connection/connect";
import {
  cancelConnectSignIn,
  connectRedirectUri,
  runConnectCommand,
  signInConnect,
} from "../../cloud/kodeConnectAuth";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { useT3ConnectAccountPage } from "../clerk/T3ConnectAccountPages";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useSearchableSetting } from "./settingsSearch";

function OfficialAccountButton() {
  const account = useT3ConnectAccountPage();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        onClick={() => (account.open ? account.open() : openAuthPrompt())}
      >
        {account.open ? <T>Manage account</T> : <T>Sign in</T>}
      </Button>
      {account.portals}
    </>
  );
}

function instanceError(error: unknown, fallback: string) {
  return typeof error === "object" &&
    error !== null &&
    "detail" in error &&
    typeof error.detail === "string"
    ? error.detail
    : fallback;
}

export function ConnectManagement({ standalone = false }: { readonly standalone?: boolean } = {}) {
  const instances = useAtomValue(connectManagement.instances);
  const available = useAtomValue(connectManagement.managementAvailable);
  const gt = useGT();
  const searchable = useSearchableSetting();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState("");
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const [busy, setBusy] = useState(false);
  const platform = window.desktopBridge ? "desktop" : "web";
  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Connect service request failed"),
        description: instanceError(
          error,
          gt("Check the service address, network and registered OAuth client."),
        ),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection
      {...searchable("connect-services")}
      title={standalone ? gt("Services") : gt("Connect services")}
      headerAction={
        available ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(!adding)}>
            {adding ? <T>Cancel</T> : <T>Add Connect service</T>}
          </Button>
        ) : null
      }
    >
      {instances.map((instance) => (
        <ConnectInstanceRow key={instance.id} instance={instance} />
      ))}
      {!available ? (
        <SettingsRow
          title={gt("Secure Connect storage unavailable")}
          description={gt(
            "Independent pairing is still available. Unlock secure storage or update the app to add a Connect service.",
          )}
        />
      ) : null}
      {available && adding ? (
        <div className="space-y-3 px-4 py-3">
          <label className="block space-y-1 text-sm">
            <span>
              <T>Name</T>
            </span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={gt("Company Connect")}
              disabled={busy}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>
              <T>Service address</T>
            </span>
            <Input
              value={origin}
              onChange={(event) => {
                setOrigin(event.target.value);
                setReview(null);
              }}
              placeholder="https://connect.example.com"
              disabled={busy}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            <T>
              Use a trusted HTTPS service that you can reach from this device. The administrator
              must register this client's OAuth callback.
            </T>
          </p>
          {platform === "web" ? (
            <p className="break-all text-xs text-muted-foreground">{connectRedirectUri()}</p>
          ) : null}
          {review ? (
            <div className="space-y-1 rounded-md border p-3 text-xs">
              <p>
                <T>Confirm service identity</T>
              </p>
              <p className="break-all">{review.discovery.serviceId}</p>
              <p className="break-all">
                <T>Issuer:</T> {review.version.authentication.issuer}
              </p>
              <p className="break-all">
                <T>Signing key:</T> {review.discovery.signingIdentity.keyId}
              </p>
              <p className="text-muted-foreground">
                <T>Only continue if these details match the service you intend to trust.</T>
              </p>
            </div>
          ) : null}
          <Button
            disabled={busy || !name.trim() || !origin.trim()}
            size="sm"
            onClick={() =>
              void perform(async () => {
                if (!review) {
                  setReview(
                    await runConnectCommand(connectManagement.discover, {
                      origin: new URL(origin.trim()).origin,
                      platform,
                    }),
                  );
                } else {
                  await runConnectCommand(connectManagement.add, {
                    name: name.trim(),
                    service: review,
                    platform,
                  });
                  setAdding(false);
                  setReview(null);
                  setOrigin("");
                  setName("");
                }
              })
            }
          >
            {busy ? <Spinner /> : null}
            {review ? <T>Confirm and add</T> : <T>Review service</T>}
          </Button>
        </div>
      ) : null}
      {instances.length === 0 && available && !adding ? (
        <SettingsRow
          title={gt("No Connect services")}
          description={gt(
            "Add a Connect service to discover and use your own environments. Independent pairing does not require Connect.",
          )}
        />
      ) : null}
    </SettingsSection>
  );
}

function ConnectInstanceRow({ instance }: { readonly instance: ConnectInstanceView }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(instance.name);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Connect service request failed"),
        description: instanceError(error, gt("Check the service and sign in again.")),
      });
    } finally {
      setBusy(false);
    }
  };
  const official = instance.providerId === "t3";
  const status = !instance.enabled
    ? gt("Disabled")
    : instance.loginPending
      ? gt("Sign-in pending")
      : instance.error
        ? instance.error.detail
        : !instance.account
          ? gt("Signed out")
          : instance.refreshing
            ? gt("Refreshing")
            : instance.listed
              ? gt("Signed in")
              : gt("Connecting");
  function select(record: ConnectDirectoryView) {
    return run(() =>
      runConnectCommand(connectManagement.select, {
        providerId: "kode-connect",
        instanceId: instance.id,
        environmentId: record.environmentId,
      }),
    );
  }
  return (
    <div className="space-y-2 px-4 py-3" role="region" aria-label={instance.name}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-medium">{instance.name}</h3>
          <p className="break-all text-xs text-muted-foreground">{instance.serviceId}</p>
          <p className="break-all text-xs text-muted-foreground">
            {status}
            {instance.account ? ` · ${instance.account.subject}` : ""}
          </p>
          {!official && instance.issuer ? (
            <p className="break-all text-xs text-muted-foreground">{instance.issuer}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(() =>
                runConnectCommand(connectManagement.setEnabled, {
                  id: instance.id,
                  enabled: !instance.enabled,
                }),
              )
            }
          >
            {instance.enabled ? <T>Disable</T> : <T>Enable</T>}
          </Button>
          {official ? (
            hasCloudPublicConfig() ? (
              <OfficialAccountButton />
            ) : null
          ) : (
            <>
              {instance.loginPending ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void run(() => cancelConnectSignIn(instance.id))}
                >
                  <T>Cancel sign-in</T>
                </Button>
              ) : instance.enabled && !instance.account ? (
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => void run(() => signInConnect(instance))}
                >
                  <T>Sign in</T>
                </Button>
              ) : null}
              {instance.account ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(() => runConnectCommand(connectManagement.refresh, instance.id))
                    }
                  >
                    <T>Refresh</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(() => runConnectCommand(connectManagement.signOut, instance.id))
                    }
                  >
                    <T>Sign out</T>
                  </Button>
                </>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setName(instance.name);
                  setEditing(!editing);
                }}
              >
                <T>Edit</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => setRemoving(!removing)}
              >
                <T>Remove</T>
              </Button>
            </>
          )}
        </div>
      </div>
      {editing ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            <T>
              To change the trusted service address, remove this instance and add the new service.
            </T>
          </p>
          <div className="flex gap-2">
            <Input
              aria-label={gt("Name")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              size="sm"
              disabled={busy || !name.trim()}
              onClick={() =>
                void run(async () => {
                  await runConnectCommand(connectManagement.rename, { id: instance.id, name });
                  setEditing(false);
                })
              }
            >
              <T>Save</T>
            </Button>
          </div>
        </div>
      ) : null}
      {removing ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <T>Remove this service and sign out of its environments?</T>
          <Button
            size="xs"
            variant="destructive"
            disabled={busy}
            onClick={() => void run(() => runConnectCommand(connectManagement.remove, instance.id))}
          >
            <T>Remove service</T>
          </Button>
          <Button size="xs" variant="outline" onClick={() => setRemoving(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
      {official
        ? null
        : instance.environments.map((record) => (
            <div
              key={record.environmentId}
              className="flex items-center justify-between gap-2 border-t pt-2"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-sm">{record.label}</p>
                <p className="break-all text-xs text-muted-foreground">
                  {record.endpoint.httpBaseUrl}
                </p>
                <p className="text-xs text-muted-foreground">
                  {record.conflict === "unverified-legacy-identity"
                    ? gt("Saved connection identity is not verified")
                    : record.conflict
                      ? gt("Host identity conflict")
                      : record.selected
                        ? gt("Selected source")
                        : record.availability === "online"
                          ? gt("Online")
                          : record.availability === "checking"
                            ? gt("Checking")
                            : gt("Unavailable")}
                </p>
              </div>
              {!record.selected && !record.conflict ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || record.availability !== "online"}
                  onClick={() => void select(record)}
                >
                  <T>Use this source</T>
                </Button>
              ) : null}
            </div>
          ))}
    </div>
  );
}
