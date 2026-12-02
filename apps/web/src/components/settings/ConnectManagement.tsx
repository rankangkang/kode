import { useAtomValue } from "@effect/atom-react";
import type { ConnectInstanceView, ConnectDirectoryView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import {
  parseKodeConnectReference,
  type KodeConnectReference,
} from "@t3tools/contracts/kode-connect";
import { useGT, T } from "gt-react";
import { useId, useState } from "react";
import { ClipboardPasteIcon } from "lucide-react";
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
import { readTextFromClipboard } from "../../hooks/useCopyToClipboard";

type HostReference = Extract<KodeConnectReference, { kind: "host" }>;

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
  const addressId = useId();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState("");
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const [hostReference, setHostReference] = useState<HostReference | null>(null);
  const [busy, setBusy] = useState(false);
  const platform = window.desktopBridge ? "desktop" : "web";
  const reference = parseKodeConnectReference(origin);
  const visibleInstances = hostReference
    ? instances.filter(
        (instance) =>
          instance.providerId === "kode-connect" && instance.serviceId === hostReference.origin,
      )
    : instances;
  const updateAddress = (value: string) => {
    setOrigin(value);
    setReview(null);
  };
  const closeForm = () => {
    setAdding(false);
    setReview(null);
    setOrigin("");
    setName("");
  };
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
    }
    setBusy(false);
  };
  return (
    <SettingsSection
      {...searchable("connect-services")}
      title={standalone ? gt("Services") : gt("Connect services")}
      headerAction={
        available ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (adding) closeForm();
              else {
                setHostReference(null);
                setAdding(true);
              }
            }}
          >
            {adding ? <T>Cancel</T> : <T>Add Connect service</T>}
          </Button>
        ) : null
      }
    >
      {hostReference ? (
        <SettingsRow
          title={gt("Host reference")}
          description={gt(
            "Sign in to this service to find the host. Scanning a reference does not grant access.",
          )}
          control={
            <Button size="xs" variant="outline" onClick={() => setHostReference(null)}>
              <T>Show all services</T>
            </Button>
          }
        >
          {visibleInstances.length === 0 ? (
            <div className="space-y-2 px-4 pb-3">
              <p className="break-all text-xs text-muted-foreground">{hostReference.origin}</p>
              <Button
                size="xs"
                disabled={!available || busy}
                onClick={() => {
                  updateAddress(hostReference.origin);
                  setHostReference(null);
                  setAdding(true);
                }}
              >
                <T>Add this service first</T>
              </Button>
            </div>
          ) : null}
        </SettingsRow>
      ) : null}
      {visibleInstances.map((instance) => (
        <ConnectInstanceRow
          key={instance.id}
          instance={instance}
          environmentId={hostReference?.environmentId}
        />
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
          <div className="space-y-1 text-sm">
            <label htmlFor={addressId}>
              <T>Service address or host reference</T>
            </label>
            <div className="flex gap-2">
              <Input
                id={addressId}
                value={origin}
                onChange={(event) => updateAddress(event.target.value)}
                placeholder="https://connect.example.com"
                disabled={busy}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void perform(async () => updateAddress(await readTextFromClipboard()))
                }
              >
                <ClipboardPasteIcon aria-hidden />
                <T>Paste</T>
              </Button>
            </div>
          </div>
          {reference?.kind !== "host" ? (
            <label className="block space-y-1 text-sm">
              <span>
                <T>Name (optional)</T>
              </span>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={reference ? new URL(reference.origin).hostname : gt("Company Connect")}
                disabled={busy}
              />
            </label>
          ) : null}
          <p className="text-xs text-muted-foreground">
            <T>
              Paste the address or reference from a trusted Connect service. Verify its identity
              before signing in. A host reference only finds environments you can already access.
            </T>
          </p>
          {origin.trim() && !reference ? (
            <p role="alert" className="text-xs text-destructive">
              <T>Enter a valid HTTPS service address or Connect reference.</T>
            </p>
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
              {platform === "web" ? (
                <p className="break-all text-muted-foreground">{connectRedirectUri()}</p>
              ) : null}
              <p className="text-muted-foreground">
                <T>Only continue if these details match the service you intend to trust.</T>
              </p>
            </div>
          ) : null}
          <Button
            disabled={busy || !reference}
            size="sm"
            onClick={() =>
              void perform(async () => {
                if (!reference) return;
                if (reference.kind === "host") {
                  setHostReference(reference);
                  closeForm();
                } else if (!review) {
                  setReview(
                    await runConnectCommand(connectManagement.discover, {
                      origin: reference.origin,
                      platform,
                    }),
                  );
                } else {
                  await runConnectCommand(connectManagement.add, {
                    name: name.trim() || new URL(reference.origin).hostname,
                    service: review,
                    platform,
                  });
                  closeForm();
                }
              })
            }
          >
            {busy ? <Spinner /> : null}
            {reference?.kind === "host" ? (
              <T>Find host</T>
            ) : review ? (
              <T>Confirm and add</T>
            ) : (
              <T>Review service</T>
            )}
          </Button>
        </div>
      ) : null}
      {instances.length === 0 && available && !adding && !hostReference ? (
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

function ConnectInstanceRow({
  instance,
  environmentId,
}: {
  readonly instance: ConnectInstanceView;
  readonly environmentId: string | undefined;
}) {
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
    }
    setBusy(false);
  };
  const official = instance.providerId === "t3";
  const environments = environmentId
    ? instance.environments.filter((record) => record.environmentId === environmentId)
    : instance.environments;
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
      {environmentId && instance.account && instance.listed && environments.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>This host is not available to the signed-in account.</T>
        </p>
      ) : null}
      {official
        ? null
        : environments.map((record) => (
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
