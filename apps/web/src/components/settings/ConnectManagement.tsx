import { useAtomValue } from "@effect/atom-react";
import type { ConnectInstanceView, ConnectDirectoryView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { connectionRouteLabelText, kodeConnectModeLabel } from "@t3tools/client-runtime/connection";
import {
  parseKodeConnectReference,
  type KodeConnectReference,
} from "@t3tools/contracts/kode-connect";
import { useGT, useMessages, T } from "gt-react";
import { useId, useState } from "react";
import {
  ArrowRightIcon,
  ClipboardPasteIcon,
  DownloadIcon,
  EllipsisIcon,
  InfoIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import type { SetupLinks } from "../../cloud/connectServer";
import { connectManagement } from "../../connection/connect";
import {
  cancelConnectSignIn,
  connectRedirectUri,
  runConnectCommand,
  signInBrowserConnect,
  signInConnect,
} from "../../cloud/kodeConnectAuth";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { useT3ConnectAccountPage } from "../clerk/T3ConnectAccountPages";
import { DetailField } from "./ConnectDetailField";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { EnvironmentRow } from "./EnvironmentRow";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useSearchableSetting } from "./settingsSearch";
import { readTextFromClipboard } from "../../hooks/useCopyToClipboard";

type HostReference = Extract<KodeConnectReference, { kind: "host" }>;
type HostSelection = (instanceId: string, environmentId: string) => void;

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
  if (typeof error === "object" && error !== null) {
    if ("detail" in error && typeof error.detail === "string" && error.detail.trim().length > 0) {
      return error.detail;
    }
    if (
      "message" in error &&
      typeof error.message === "string" &&
      error.message.trim().length > 0
    ) {
      return error.message;
    }
  }
  return fallback;
}

export function ConnectManagement({
  standalone = false,
  defaultService = null,
  onSelectHost,
  onManageSavedConnection,
}: {
  readonly standalone?: boolean;
  readonly defaultService?: {
    readonly origin: string;
    readonly sameOrigin: boolean;
    readonly setupLinks?: SetupLinks;
  } | null;
  readonly onSelectHost?: HostSelection;
  readonly onManageSavedConnection?: (environmentId: ConnectDirectoryView["environmentId"]) => void;
} = {}) {
  const instances = useAtomValue(connectManagement.instances);
  const available = useAtomValue(connectManagement.managementAvailable);
  const gt = useGT();
  const searchable = useSearchableSetting();
  const [addAddress, setAddAddress] = useState<string | null>(null);
  const [hostReference, setHostReference] = useState<HostReference | null>(null);
  const hasPrivateService = instances.some((instance) => instance.providerId === "kode-connect");
  const setupLinks =
    defaultService?.sameOrigin && !hostReference ? defaultService.setupLinks : undefined;
  const offerDefault =
    defaultService?.sameOrigin &&
    !hostReference &&
    !instances.some((instance) => instance.serviceId === defaultService.origin);
  const addService = (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        setAddAddress(
          !hasPrivateService && defaultService && !defaultService.sameOrigin
            ? defaultService.origin
            : "",
        )
      }
    >
      <PlusIcon aria-hidden />
      <T>Add private service</T>
    </Button>
  );
  const visibleInstances = hostReference
    ? instances.filter(
        (instance) =>
          instance.providerId === "kode-connect" && instance.serviceId === hostReference.origin,
      )
    : instances;

  return (
    <>
      <SettingsSection
        {...searchable("connect-services")}
        title={standalone ? gt`Services` : gt`Kode Connect`}
        hideTitle={standalone && !hasPrivateService && !offerDefault}
        headerAction={
          available && (hasPrivateService || offerDefault) && !hostReference ? addService : null
        }
      >
        {hostReference ? (
          <SettingsRow
            title={gt`Host reference`}
            description={gt`Sign in to this service to find the host. Scanning a reference does not grant access.`}
            status={
              visibleInstances.length === 0 ? (
                <bdi className="wrap-anywhere select-text">{hostReference.origin}</bdi>
              ) : null
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Button size="xs" variant="outline" onClick={() => setHostReference(null)}>
                  <T>Show all services</T>
                </Button>
                {visibleInstances.length === 0 ? (
                  <Button
                    size="xs"
                    disabled={!available}
                    onClick={() => setAddAddress(hostReference.origin)}
                  >
                    <T>Add this service first</T>
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : null}
        {available && offerDefault ? (
          <SettingsRow
            title={<T>Kode Connect</T>}
            description={defaultService.origin}
            control={<DefaultServiceSignIn origin={defaultService.origin} />}
          />
        ) : null}
        {available && offerDefault && setupLinks ? <ConnectSetupLinks links={setupLinks} /> : null}
        {visibleInstances.map((instance) => (
          <ConnectInstanceRow
            key={instance.id}
            instance={instance}
            setupLinks={instance.serviceId === defaultService?.origin ? setupLinks : undefined}
            environmentId={hostReference?.environmentId}
            onSelectHost={onSelectHost}
            onManageSavedConnection={onManageSavedConnection}
          />
        ))}
        {!available ? (
          <SettingsRow
            title={gt`Secure Connect storage unavailable`}
            description={gt`Independent pairing is still available. Unlock secure storage or update the app to add a Connect service.`}
          />
        ) : null}
        {!hasPrivateService && available && !hostReference && !offerDefault ? (
          <SettingsRow
            title={<T>Kode Connect</T>}
            description={gt`Connect to your work computers through your organization’s private service.`}
            control={addService}
          />
        ) : null}
      </SettingsSection>
      {addAddress !== null ? (
        <AddConnectServiceDialog
          initialAddress={addAddress}
          onClose={() => setAddAddress(null)}
          onHostReference={(reference) => setHostReference(reference)}
          onAdded={(origin) => {
            if (hostReference?.origin !== origin) setHostReference(null);
          }}
        />
      ) : null}
    </>
  );
}

export const downloadPlatforms = [
  ["macOS · Apple Silicon", "macArm64"],
  ["macOS · Intel", "macIntel"],
  ["Windows · x64", "windowsX64"],
  ["Windows · ARM64", "windowsArm64"],
] as const;

function DesktopDownloadGroup({
  downloads,
  stable = false,
}: {
  readonly downloads: NonNullable<SetupLinks["desktop"]>;
  readonly stable?: boolean;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>
        <span>{stable ? <T>Stable (recommended)</T> : <T>Nightly (early access)</T>}</span>
        {downloads.versions ? null : (
          <span className="block tabular-nums">{downloads.version}</span>
        )}
      </MenuGroupLabel>
      {downloadPlatforms.map(([label, platform]) => {
        const href = downloads[platform];
        if (!href)
          return (
            <MenuItem key={platform} disabled>
              {label} <T>Unavailable</T>
            </MenuItem>
          );
        return (
          <MenuItem
            key={platform}
            nativeButton={false}
            render={<a href={href} target="_blank" rel="noreferrer" />}
          >
            <span>
              {label}
              {downloads.versions ? (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {downloads.versions[platform]}
                </span>
              ) : null}
            </span>
          </MenuItem>
        );
      })}
    </MenuGroup>
  );
}

export function DesktopDownloadMenu({
  links: { stable, desktop },
  prominent = false,
}: {
  readonly links: SetupLinks;
  readonly prominent?: boolean;
}) {
  if (!stable && !desktop) return null;
  return (
    <Menu>
      <MenuTrigger render={<Button size={prominent ? "xl" : "xs"} variant="outline" />}>
        <DownloadIcon aria-hidden />
        <T>Download Kode</T>
      </MenuTrigger>
      <MenuPopup align="start">
        {stable ? (
          <DesktopDownloadGroup downloads={stable} stable />
        ) : (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Stable release unavailable</T>
            </MenuGroupLabel>
          </MenuGroup>
        )}
        {desktop ? (
          <>
            <MenuSeparator />
            <DesktopDownloadGroup downloads={desktop} />
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function ConnectSetupLinks({ links }: { readonly links: SetupLinks }) {
  const { stable, desktop, guide, deployment } = links;
  if (!stable && !desktop && !guide && !deployment) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-xs text-muted-foreground">
      {stable || desktop ? (
        <div className="order-last sm:order-first">
          <DesktopDownloadMenu links={links} />
        </div>
      ) : null}
      {guide ? (
        <a className="hover:underline" href={guide} target="_blank" rel="noreferrer">
          <T>Setup guide</T>
        </a>
      ) : null}
      {deployment ? (
        <a className="hover:underline" href={deployment} target="_blank" rel="noreferrer">
          <T>Host your own Connect service</T>
        </a>
      ) : null}
    </div>
  );
}

export function DefaultServiceSignIn({
  origin,
  prominent = false,
}: {
  readonly origin: string;
  readonly prominent?: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    try {
      const service = await runConnectCommand(connectManagement.discover, {
        origin,
        platform: "web",
      });
      const id = await runConnectCommand(connectManagement.add, {
        name: new URL(origin).hostname,
        service,
        platform: "web",
      });
      await signInBrowserConnect(id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Connect service request failed`,
        description: instanceError(error, gt`Check the service and sign in again.`),
      });
      setBusy(false);
    }
  };
  return (
    <Button size={prominent ? "xl" : "default"} disabled={busy} onClick={() => void signIn()}>
      {busy ? <Spinner /> : null}
      <T>Sign in</T>
      {prominent && !busy ? <ArrowRightIcon aria-hidden /> : null}
    </Button>
  );
}

function AddConnectServiceDialog({
  initialAddress,
  onClose,
  onHostReference,
  onAdded,
}: {
  readonly initialAddress: string;
  readonly onClose: () => void;
  readonly onHostReference: (reference: HostReference) => void;
  readonly onAdded: (origin: string) => void;
}) {
  const gt = useGT();
  const addressId = useId();
  const nameId = useId();
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState(initialAddress);
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const [busy, setBusy] = useState(false);
  const platform = window.desktopBridge ? "desktop" : "web";
  const reference = parseKodeConnectReference(origin);
  const updateAddress = (value: string) => {
    setOrigin(value);
    setReview(null);
  };
  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Connect service request failed`,
        description: instanceError(
          error,
          gt`Check the service address, network and registered OAuth client.`,
        ),
      });
    }
    setBusy(false);
  };

  const submit = () => {
    if (busy || !reference) return;
    return perform(async () => {
      if (reference.kind === "host") {
        onHostReference(reference);
        onClose();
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
        onAdded(reference.origin);
        onClose();
      }
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {review ? <T>Confirm service identity</T> : <T>Add private service</T>}
            </DialogTitle>
            <DialogDescription>
              {review
                ? gt`Only continue if these details match the service you intend to trust.`
                : gt`Paste the address or reference from a trusted Connect service. Verify its identity before signing in. A host reference only finds environments you can already access.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {review ? (
              <dl className="space-y-3 rounded-lg border p-4">
                <DetailField
                  label={gt`Name`}
                  value={name.trim() || (reference ? new URL(reference.origin).hostname : "")}
                />
                <DetailField label={gt`Service address`} value={review.discovery.serviceId} />
                <DetailField label={gt`Issuer`} value={review.version.authentication.issuer} />
                <DetailField
                  label={gt`Signing key`}
                  value={review.discovery.signingIdentity.keyId}
                />
                {platform === "web" ? (
                  <DetailField label={gt`Redirect URI`} value={connectRedirectUri()} />
                ) : null}
              </dl>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={addressId}>
                    <T>Service address or host reference</T>
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id={addressId}
                      value={origin}
                      onChange={(event) => updateAddress(event.target.value)}
                      placeholder="https://connect.example.com"
                      disabled={busy}
                      autoFocus
                    />
                    <Button
                      type="button"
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
                  {origin.trim() && !reference ? (
                    <p role="alert" className="text-xs text-destructive">
                      <T>Enter a valid HTTPS service address or Connect reference.</T>
                    </p>
                  ) : null}
                </div>
                {reference?.kind !== "host" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor={nameId}>
                      <T>Name (optional)</T>
                    </Label>
                    <Input
                      id={nameId}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={reference ? new URL(reference.origin).hostname : gt`My Connect`}
                      disabled={busy}
                    />
                  </div>
                ) : null}
              </>
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>
              <T>Cancel</T>
            </DialogClose>
            {review ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setReview(null)}
              >
                <T>Back</T>
              </Button>
            ) : null}
            <Button disabled={busy || !reference} type="submit">
              {busy ? <Spinner /> : null}
              {reference?.kind === "host" ? (
                <T>Find host</T>
              ) : review ? (
                <T>Confirm and add</T>
              ) : (
                <T>Review service</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function ConnectInstanceRow({
  instance,
  setupLinks,
  environmentId,
  onSelectHost,
  onManageSavedConnection,
}: {
  readonly instance: ConnectInstanceView;
  readonly setupLinks: SetupLinks | undefined;
  readonly environmentId: string | undefined;
  readonly onSelectHost: HostSelection | undefined;
  readonly onManageSavedConnection:
    | ((environmentId: ConnectDirectoryView["environmentId"]) => void)
    | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const renameId = useId();
  const [busyCount, setBusyCount] = useState(0);
  const busy = busyCount > 0;
  const [name, setName] = useState(instance.name);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [details, setDetails] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusyCount((count) => count + 1);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Connect service request failed`,
        description: instanceError(error, gt`Check the service and sign in again.`),
      });
    }
    setBusyCount((count) => Math.max(0, count - 1));
  };
  const official = instance.providerId === "t3";
  const environments = environmentId
    ? instance.environments.filter((record) => record.environmentId === environmentId)
    : instance.environments;
  const emptyDirectory =
    !official &&
    !environmentId &&
    instance.enabled &&
    instance.account &&
    instance.listed &&
    !instance.refreshing &&
    !instance.error &&
    environments.length === 0;
  const status = !instance.enabled
    ? { text: gt`Disabled`, dot: "bg-muted-foreground/40" }
    : instance.loginPending
      ? { text: gt`Sign-in pending`, dot: "bg-warning" }
      : instance.error
        ? { text: gt`Connection failed`, dot: "bg-destructive" }
        : !instance.account
          ? { text: gt`Signed out`, dot: "bg-muted-foreground/40" }
          : instance.refreshing
            ? { text: gt`Refreshing`, dot: "bg-warning" }
            : instance.listed
              ? { text: gt`Signed in`, dot: "bg-success" }
              : { text: gt`Connecting`, dot: "bg-warning" };

  if (official && !hasCloudPublicConfig() && !instance.account) {
    return (
      <SettingsRow
        title={instance.name}
        description={gt`Sign in to T3 Connect from the desktop or mobile app.`}
      />
    );
  }

  function select(record: ConnectDirectoryView) {
    onSelectHost?.(instance.id, record.environmentId);
    return run(() =>
      runConnectCommand(connectManagement.select, {
        providerId: "kode-connect",
        instanceId: instance.id,
        environmentId: record.environmentId,
      }),
    );
  }

  return (
    <div role="region" aria-label={instance.name}>
      <EnvironmentRow
        kind="cloud"
        label={instance.name}
        subtitle={
          <SharedTooltipTrigger render={<span />} label={instance.serviceId}>
            {instance.serviceId}
          </SharedTooltipTrigger>
        }
        dimmed={!instance.enabled}
        below={
          <div className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <ConnectionStatusDot dotClassName={status.dot} />
            <span className="truncate">
              {status.text}
              {!official && instance.account ? ` · ${instance.account.subject}` : ""}
            </span>
          </div>
        }
        detail={
          instance.enabled && instance.error && !instance.loginPending ? (
            <p className="mt-2 wrap-anywhere text-xs text-destructive">{instance.error.detail}</p>
          ) : null
        }
      >
        {official ? (
          hasCloudPublicConfig() && (instance.enabled || instance.account) ? (
            <OfficialAccountButton />
          ) : null
        ) : instance.loginPending ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void run(() => cancelConnectSignIn(instance.id))}
          >
            <T>Cancel sign-in</T>
          </Button>
        ) : instance.enabled && (!instance.account || instance.error) ? (
          <Button size="xs" disabled={busy} onClick={() => void run(() => signInConnect(instance))}>
            <T>Sign in</T>
          </Button>
        ) : null}
        <Switch
          size="sm"
          checked={instance.enabled}
          disabled={busy}
          aria-label={
            instance.enabled
              ? gt`Switch off ${{ label: instance.name }}`
              : gt`Switch on ${{ label: instance.name }}`
          }
          onCheckedChange={(enabled) =>
            void run(() =>
              runConnectCommand(connectManagement.setEnabled, { id: instance.id, enabled }),
            )
          }
        />
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                disabled={busy}
                aria-label={gt`More actions for ${{ label: instance.name }}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => setDetails(true)}>
              <InfoIcon />
              <T>Service details</T>
            </MenuItem>
            {!official ? (
              <>
                <MenuItem
                  onClick={() => {
                    setName(instance.name);
                    setEditing(true);
                  }}
                >
                  <PencilIcon />
                  <T>Rename…</T>
                </MenuItem>
                {instance.account ? (
                  <>
                    <MenuItem
                      onClick={() =>
                        void run(() => runConnectCommand(connectManagement.refresh, instance.id))
                      }
                    >
                      <RefreshCwIcon />
                      <T>Refresh</T>
                    </MenuItem>
                    <MenuItem
                      onClick={() =>
                        void run(() => runConnectCommand(connectManagement.signOut, instance.id))
                      }
                    >
                      <LogOutIcon />
                      <T>Sign out</T>
                    </MenuItem>
                  </>
                ) : null}
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setRemoving(true)}>
                  <Trash2Icon />
                  <T>Remove service</T>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </EnvironmentRow>
      {environmentId && instance.account && instance.listed && environments.length === 0 ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          <T>This host is not available to the signed-in account.</T>
        </p>
      ) : null}
      {emptyDirectory ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          {instance.scopes?.includes("environments:connect")
            ? gt`No shared hosts yet. In Kode on your computer, open Sharing & access to share a host.`
            : gt`This account is signed in, but this service does not provide environment access.`}
        </p>
      ) : null}
      {setupLinks &&
      !official &&
      instance.enabled &&
      !instance.loginPending &&
      (!instance.account ||
        (emptyDirectory && instance.scopes?.includes("environments:connect"))) ? (
        <ConnectSetupLinks links={setupLinks} />
      ) : null}
      {!official && environments.length > 0 ? (
        <div className="mx-3 border-t sm:mx-4 sm:ms-11">
          {environments.map((record) => {
            const availability =
              record.availability === "online"
                ? gt`Online`
                : record.availability === "checking"
                  ? gt`Checking`
                  : gt`Unavailable`;
            const label =
              record.conflict === "unverified-legacy-identity"
                ? gt`Connect · ${{ status: availability }}`
                : record.conflict
                  ? gt`Host identity conflict`
                  : record.local
                    ? `${gt`This device`} · ${availability}`
                    : record.selected
                      ? [
                          gt`Selected connection`,
                          record.transport && kodeConnectModeLabel(record.transport, resolve),
                          availability,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : availability;
            return (
              <EnvironmentRow
                key={record.environmentId}
                kind="server"
                label={record.label}
                className="px-0 sm:px-0"
                below={
                  record.savedConnection ? (
                    <p className="break-words text-xs text-muted-foreground">
                      {gt`Saved on this device: ${{ connection: connectionRouteLabelText(record.savedConnection, resolve) }}`}
                    </p>
                  ) : undefined
                }
                subtitle={
                  <SharedTooltipTrigger
                    render={<span className="flex items-center gap-1" />}
                    label={
                      record.conflict === "unverified-legacy-identity"
                        ? gt`This device keeps its existing connection. Other devices can use Connect independently.`
                        : record.endpoint.httpBaseUrl
                    }
                  >
                    <ConnectionStatusDot
                      dotClassName={
                        record.conflict === "host-key-mismatch"
                          ? "bg-destructive"
                          : record.availability === "online"
                            ? "bg-success"
                            : record.availability === "checking"
                              ? "bg-warning"
                              : "bg-muted-foreground/40"
                      }
                    />
                    <span className="truncate">{label}</span>
                  </SharedTooltipTrigger>
                }
              >
                {!record.selected && !record.conflict && !record.local ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || record.availability !== "online"}
                    onClick={() => void select(record)}
                  >
                    <T>Use this connection</T>
                  </Button>
                ) : record.conflict === "unverified-legacy-identity" &&
                  record.savedConnection &&
                  onManageSavedConnection ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onManageSavedConnection(record.environmentId)}
                  >
                    {gt`Environments`}
                  </Button>
                ) : null}
              </EnvironmentRow>
            );
          })}
        </div>
      ) : null}
      <Dialog open={details} onOpenChange={setDetails}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Service details</T>
            </DialogTitle>
            <DialogDescription>{instance.name}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <dl className="space-y-3">
              <DetailField label={gt`Service address`} value={instance.serviceId} />
              <DetailField label={gt`Status`} value={status.text} />
              {instance.account ? (
                <DetailField label={gt`Account`} value={instance.account.subject} />
              ) : null}
              {!official && instance.issuer ? (
                <DetailField label={gt`Issuer`} value={instance.issuer} />
              ) : null}
              {!official && instance.signingKeyId ? (
                <DetailField label={gt`Signing key`} value={instance.signingKeyId} />
              ) : null}
            </dl>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              <T>Close</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={editing}
        onOpenChange={(open) => {
          if (!busy) setEditing(open);
        }}
      >
        <DialogPopup className="max-w-md" showCloseButton={!busy}>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !name.trim()) return;
              void run(async () => {
                await runConnectCommand(connectManagement.rename, { id: instance.id, name });
                setEditing(false);
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>
                <T>Rename service</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  To change the trusted service address, remove this instance and add the new
                  service.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="grid gap-1.5">
                <Label htmlFor={renameId}>
                  <T>Name</T>
                </Label>
                <Input
                  id={renameId}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={busy}
                  autoFocus
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose disabled={busy} render={<Button type="button" variant="outline" />}>
                <T>Cancel</T>
              </DialogClose>
              <Button type="submit" disabled={busy || !name.trim()}>
                <T>Save</T>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
      <AlertDialog
        open={removing}
        onOpenChange={(open) => {
          if (!busy) setRemoving(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove service</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Remove this service and sign out of its environments?</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={busy} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await runConnectCommand(connectManagement.remove, instance.id);
                  setRemoving(false);
                })
              }
            >
              <T>Remove service</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
