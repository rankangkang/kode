import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { kodeConnectModeLabel } from "@t3tools/client-runtime/connection";
import {
  presentKodeConnectTunnelCaRecovery,
  presentKodeConnectTunnelStatus,
  type KodeConnectTunnelPresentation,
} from "@t3tools/client-runtime/connect";
import { isConnectHostSshError } from "@t3tools/client-runtime/state/connect-host";
import { errorI18nMessage, resolveMarkedText } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
  AuthAccessWriteScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  type KodeConnectBinding,
  type KodeConnectLinkState,
  KodeConnectEndpoint,
  kodeConnectHostReference,
} from "@t3tools/contracts/kode-connect";
import { msg, useGT, useMessages, T } from "gt-react";
import { useState, type ReactNode } from "react";
import {
  CopyIcon,
  QrCodeIcon,
  EllipsisIcon,
  InfoIcon,
  RefreshCwIcon,
  UnlinkIcon,
  CheckIcon,
  ChevronRightIcon,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { connectHost, connectManagement } from "../../connection/connect";
import {
  useEnvironmentScope,
  useEnvironmentSessionId,
  usePreparedConnection,
} from "../../state/session";
import { useEnvironment } from "../../state/environments";
import { connectSshEnvironment } from "../../connection/onboarding";
import { runConnectCommand } from "../../cloud/kodeConnectAuth";
import { ConnectDeviceAccessRow } from "./ConnectDeviceAccessRow";
import { DetailField } from "./ConnectDetailField";
import { Badge } from "../ui/badge";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { SettingsRow } from "./settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { QRCodeSvg } from "../ui/qr-code";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { MessageResolver } from "../../i18n/messages";

function TechnicalDetails({ children }: { readonly children: ReactNode }) {
  return (
    <details className="group rounded-lg border bg-muted/20 px-3 py-2 text-xs">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-3 transition-transform group-open:rotate-90"
        />
        <T>Technical details</T>
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

function HostReference({ reference }: { reference: string }) {
  const gt = useGT();
  return (
    <Dialog>
      <DialogTrigger render={<Button size="xs" variant="outline" />}>
        <QrCodeIcon aria-hidden />
        <T>Show host QR code</T>
      </DialogTrigger>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Host reference QR code</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Open Connect services on your other device and scan this code or paste the reference.
              It does not grant access or bypass device approval.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="mx-auto w-fit overflow-hidden rounded-xl border">
            <QRCodeSvg
              value={reference}
              size={208}
              level="M"
              marginSize={4}
              title={gt`Host reference QR code`}
            />
          </div>
          <Input
            readOnly
            value={reference}
            aria-label={gt`Host reference`}
            onFocus={(event) => event.currentTarget.select()}
          />
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Close</T>
          </DialogClose>
          <Button
            onClick={() =>
              void writeTextToClipboard(reference).then(
                () => toastManager.add({ type: "success", title: gt`Link copied` }),
                () => toastManager.add({ type: "error", title: gt`Could not copy link` }),
              )
            }
          >
            <CopyIcon aria-hidden />
            <T>Copy link</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BindingActions({
  binding,
  tunnel,
  label,
  busy,
  revoked,
  refresh,
  unlink,
}: {
  binding: KodeConnectBinding;
  tunnel: KodeConnectTunnelPresentation | null;
  label: string;
  busy: boolean;
  revoked: boolean;
  refresh: () => void;
  unlink: (() => void) | null;
}) {
  const gt = useGT();
  const [dialog, setDialog] = useState<"details" | "unlink" | null>(null);
  const unlinkLabel = revoked ? gt`Retry remote unlink` : gt`Unlink host`;
  const checkedAtLabel =
    tunnel?.checkedAt && Number.isFinite(Date.parse(tunnel.checkedAt))
      ? new Date(Date.parse(tunnel.checkedAt)).toLocaleString()
      : null;
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={gt`More actions for ${{ label }}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => setDialog("details")}>
            <InfoIcon />
            <T>Service details</T>
          </MenuItem>
          <MenuItem onClick={refresh}>
            <RefreshCwIcon />
            <T>Refresh status</T>
          </MenuItem>
          {unlink ? (
            <>
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => setDialog("unlink")}>
                <UnlinkIcon />
                {unlinkLabel}
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <Dialog
        open={dialog === "details"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Service details</T>
            </DialogTitle>
            <DialogDescription>{label}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <dl className="space-y-3">
              <DetailField label={gt`Service address`} value={binding.serviceId} />
              <DetailField label={gt`Account`} value={binding.owner.subject} />
              <DetailField label={gt`Issuer`} value={binding.owner.issuer} />
              <DetailField label={gt`Binding ID`} value={binding.bindingId} />
            </dl>
            <div className="pt-3">
              <TechnicalDetails>
                <dl className="space-y-3">
                  <DetailField label={gt`Endpoint URL`} value={binding.endpoint.httpBaseUrl} />
                  {tunnel?.errorCode ? (
                    <DetailField label={gt`Tunnel error`} value={tunnel.errorCode} />
                  ) : null}
                  {checkedAtLabel ? (
                    <DetailField label={gt`Last checked`} value={checkedAtLabel} />
                  ) : null}
                </dl>
              </TechnicalDetails>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              <T>Close</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <AlertDialog
        open={dialog === "unlink" && !!unlink}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{unlinkLabel}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`Unlink ${{ host: label }} from ${{ service: binding.serviceId }}?`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy || !unlink}
              onClick={() => {
                setDialog(null);
                unlink?.();
              }}
            >
              {unlinkLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

const isKodeConnectEndpoint = Schema.is(KodeConnectEndpoint);

function normalizeHostEndpoint(raw: string) {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    const httpBaseUrl = parsed.href.replace(/\/+$/u, "");
    const candidate = {
      httpBaseUrl,
      wsBaseUrl: `wss:${httpBaseUrl.slice("https:".length)}`,
    };
    return isKodeConnectEndpoint(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function connectHostErrorMessage(error: unknown, fallback: string, resolve: MessageResolver) {
  const marked = errorI18nMessage(error);
  if (marked !== undefined) return resolveMarkedText(marked, resolve);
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

export function ManageConnectServicesButton() {
  return (
    <Button render={<Link to="/settings/connect" />} size="xs" variant="outline">
      <T>Manage Connect services</T>
    </Button>
  );
}

export function ConnectHostSettings({
  environmentId,
  label,
  config,
}: {
  environmentId: EnvironmentId;
  label: string;
  config: Pick<ServerConfig, "settings" | "managedPolicy">;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const target = { environmentId, input: undefined };
  const atom = connectHost.status(target);
  const status = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const state = AsyncResult.getOrElse(status, () => null);
  const allInstances = useAtomValue(connectManagement.instances);
  const signedIn = allInstances.filter(
    (instance) =>
      instance.providerId === "kode-connect" &&
      instance.enabled &&
      instance.account &&
      instance.generation,
  );
  const instances = signedIn.filter((instance) => instance.scopes?.includes("host-links:write"));
  const canWrite = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const update = useUpdateEnvironmentSettings(environmentId);
  const canConfigure = useEnvironmentScope(environmentId, AuthRelayConfigureScope);
  const sessionId = useEnvironmentSessionId(environmentId);
  const environment = useEnvironment(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const profile = environment?.entry.profile;
  const sshTarget =
    window.desktopBridge &&
    environment?.entry.target._tag === "SshConnectionTarget" &&
    profile?._tag === "Some" &&
    profile.value._tag === "SshConnectionProfile"
      ? profile.value.target
      : null;
  const [instanceId, setInstanceId] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remoteResult, setRemoteResult] = useState<{
    bindingId: string;
    confirmed: boolean;
  } | null>(null);
  const selected = instances.find((instance) => instance.id === instanceId);
  const usesServiceEndpoint = selected?.hostTunnelUrl !== undefined;
  const normalizedEndpoint = usesServiceEndpoint ? null : normalizeHostEndpoint(endpoint);
  const link = state?.link;
  const mayBind =
    state &&
    state.connectAllowed !== false &&
    !state.officialBound &&
    (!link || link.state === "revoked");
  const canElevate = sshTarget !== null && sessionId !== null;
  const canAttemptBind = !!(mayBind && canWrite && (canConfigure || canElevate));
  const servicePrompt =
    signedIn.length > 0
      ? gt`None of your signed-in services can share hosts.`
      : gt`Sign in to a private service to share this host.`;
  const managedApproval = isManagedSettingPath(
    config.managedPolicy,
    "requireConnectDeviceApproval",
  );
  const needsSshElevation =
    !canConfigure &&
    sshTarget !== null &&
    (mayBind ||
      (state?.devicePolicy !== undefined && state.connectAllowed !== false && !managedApproval));
  const needsAdministrativeConnection = !canConfigure && mayBind && sshTarget === null;
  const showBindingPanel =
    state !== null &&
    (canAttemptBind ||
      link?.state === "revoked" ||
      needsSshElevation ||
      needsAdministrativeConnection);
  const policyLocked =
    !canConfigure ||
    !canWrite ||
    !canWriteAccess ||
    state?.connectAllowed === false ||
    managedApproval;
  const reference =
    link?.state === "active" && state?.connectAllowed !== false && canWriteAccess
      ? kodeConnectHostReference(link.binding.serviceId, link.binding.environmentId)
      : null;
  const confirmation = JSON.stringify([
    selected?.id,
    selected?.generation,
    state?.hostIdentity.keyId,
    usesServiceEndpoint ? selected?.hostTunnelUrl : normalizedEndpoint?.httpBaseUrl,
  ]);
  const confirming = reviewed === confirmation;
  const policyResetWarning = gt`The approval policy was reset to the default (strict). Set it again if you want to trust this account.`;
  const sshCleanupWarning = gt`SSH authorization was saved, but the previous session could not be revoked. Remove it from Authorized clients.`;
  const showSshCleanupWarning = () =>
    toastManager.add({
      type: "warning",
      title: gt`SSH authorization saved`,
      description: sshCleanupWarning,
    });
  const notifyHostShared = (linked: KodeConnectLinkState, previousSessionRevoked = true) => {
    if (linked.warning) {
      toastManager.add({
        type: "warning",
        title: gt`Host shared`,
        description: linked.warning,
      });
    }
    if (linked.binding.hostTunnelUrl !== undefined) {
      toastManager.add({
        type: "warning",
        title: gt`Host shared`,
        description: policyResetWarning,
      });
    }
    if (!previousSessionRevoked) {
      toastManager.add({
        type: "warning",
        title: gt`Host shared`,
        description: sshCleanupWarning,
      });
    }
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Connect host operation failed`,
        description: connectHostErrorMessage(
          error,
          gt`Refresh the binding status and try again.`,
          resolveMessage,
        ),
      });
      if (isConnectHostSshError(error) && !error.previousSessionRevoked) {
        showSshCleanupWarning();
      }
    }
    setBusy(false);
    setReviewed(null);
    refresh();
  };
  const linkedBinding = link && link.state !== "revoked" ? link.binding : undefined;
  const tunnel = presentKodeConnectTunnelStatus(link, state?.tunnelStatus, resolveMessage);
  const tunnelRecovery = presentKodeConnectTunnelCaRecovery({
    hostState: state,
    entry: environment?.entry ?? null,
    prepared,
    connection: environment?.connection ?? null,
    instances: allInstances,
    canConfigure,
    canWrite,
    canElevate,
  });
  const canRefreshTunnelCa =
    tunnelRecovery?.action === "available" || tunnelRecovery?.action === "ssh";
  const showTunnelNotice = tunnel !== null && (canRefreshTunnelCa || tunnel.guidance !== null);
  const refreshCertificate = async () => {
    if (
      busy ||
      tunnelRecovery === null ||
      tunnelRecovery.action === "cli" ||
      tunnelRecovery.instanceId === null ||
      tunnelRecovery.generation === null
    )
      return;
    const {
      action,
      instanceId: recoveryInstanceId,
      generation,
      bindingId,
      hostKeyId,
    } = tunnelRecovery;
    if (action === "ssh" && (sshTarget === null || sessionId === null)) return;
    setBusy(true);
    try {
      const input = { instanceId: recoveryInstanceId, generation, bindingId, hostKeyId };
      if (action === "ssh" && sshTarget !== null && sessionId !== null) {
        const result = await runConnectCommand(connectHost.refreshTunnelCaWithSsh, {
          environmentId,
          input: {
            ...input,
            sshTarget,
            previousSessionId: AuthSessionId.make(sessionId),
          },
        });
        if (!result.previousSessionRevoked) showSshCleanupWarning();
      } else {
        await runConnectCommand(connectHost.refreshTunnelCa, { environmentId, input });
      }
      toastManager.add({
        type: "success",
        title: gt`Tunnel certificate refreshed`,
        description: gt`The host binding was kept. The relay tunnel will reconnect with the new certificate.`,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Tunnel certificate refresh failed`,
        description: connectHostErrorMessage(
          error,
          gt`Refresh status and try again.`,
          resolveMessage,
        ),
      });
      if (isConnectHostSshError(error) && !error.previousSessionRevoked) showSshCleanupWarning();
    }
    setBusy(false);
    refresh();
  };
  const shareTitle = resolveMessage(msg("Share via Kode Connect"));
  const title =
    linkedBinding === undefined
      ? shareTitle
      : `${shareTitle} · ${kodeConnectModeLabel(
          linkedBinding.hostTunnelUrl === undefined ? "direct" : "relay",
          resolveMessage,
        )}`;
  if (canAttemptBind && !link && instances.length === 0) {
    return (
      <SettingsRow
        title={title}
        description={servicePrompt}
        control={<ManageConnectServicesButton />}
      />
    );
  }
  const badgeVariant =
    link?.state === "active"
      ? (tunnel?.tone ?? "success")
      : link?.state === "pending"
        ? "warning"
        : "secondary";
  const badgeLabel =
    link?.state === "active"
      ? (tunnel?.label ?? <T>Linked</T>)
      : link?.state === "pending"
        ? gt`Pending`
        : gt`Revoked`;
  return (
    <>
      <SettingsRow
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {title}
            {link && <Badge variant={badgeVariant}>{badgeLabel}</Badge>}
          </span>
        }
        description={
          !state ? (
            status._tag === "Failure" ? (
              gt`Could not read the host binding.`
            ) : (
              gt`Checking`
            )
          ) : state.officialBound ? (
            gt`This host is linked to T3 Connect. Unlink it before choosing another service.`
          ) : state.connectAllowed === false ? (
            gt`Connect is disabled by the host's administrator.`
          ) : link ? (
            <span className="wrap-anywhere select-text">
              <bdi>{link.binding.owner.subject}</bdi> ·{" "}
              <bdi>{link.binding.serviceId.replace(/^https:\/\//u, "")}</bdi>
            </span>
          ) : (
            gt`Share this host through a trusted Connect service.`
          )
        }
        control={
          <>
            <ManageConnectServicesButton />
            {link ? (
              <>
                {reference ? <HostReference key={reference} reference={reference} /> : null}
                <BindingActions
                  key={link.binding.bindingId}
                  label={label}
                  binding={link.binding}
                  tunnel={tunnel}
                  revoked={link.state === "revoked"}
                  busy={busy}
                  refresh={() => refresh()}
                  unlink={
                    canWrite
                      ? () =>
                          void run(async () => {
                            const result = await runConnectCommand(connectHost.unlink, {
                              environmentId,
                              input: link.binding,
                            });
                            setRemoteResult({
                              bindingId: link.binding.bindingId,
                              confirmed: result.remoteConfirmed,
                            });
                          })
                      : null
                  }
                />
              </>
            ) : (
              <Button size="xs" variant="outline" disabled={busy} onClick={() => refresh()}>
                <RefreshCwIcon aria-hidden />
                <T>Refresh status</T>
              </Button>
            )}
          </>
        }
      >
        {showTunnelNotice ? (
          <div className="pt-3 pb-1">
            <div
              className={
                tunnel.tone === "error"
                  ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-xs"
                  : "flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2.5 text-xs"
              }
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-foreground">
                  {canRefreshTunnelCa ? (
                    <T>
                      The relay tunnel certificate is not trusted. Refresh it without unlinking this
                      host.
                    </T>
                  ) : (
                    tunnel.guidance
                  )}
                </p>
                {!canRefreshTunnelCa && tunnel.cliCommand ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground select-all">
                      {tunnel.cliCommand}
                    </code>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void writeTextToClipboard(tunnel.cliCommand!).then(
                          () => toastManager.add({ type: "success", title: gt`Command copied` }),
                          () =>
                            toastManager.add({ type: "error", title: gt`Could not copy command` }),
                        )
                      }
                    >
                      <CopyIcon aria-hidden />
                      <T>Copy</T>
                    </Button>
                  </div>
                ) : null}
              </div>
              {canRefreshTunnelCa ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void refreshCertificate()}
                >
                  <RefreshCwIcon aria-hidden />
                  {busy ? <T>Refreshing certificate…</T> : <T>Refresh tunnel certificate</T>}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {showBindingPanel ? (
          <div className="space-y-3 pt-3 pb-2">
            {needsSshElevation || needsAdministrativeConnection ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {sshTarget ? (
                    <T>Use your existing SSH connection to authorize Connect setup on this host.</T>
                  ) : (
                    <T>
                      This connection cannot configure Connect. Use an administrative connection to
                      bind this host.
                    </T>
                  )}
                </p>
                {sshTarget && !canAttemptBind ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || !canWrite || sessionId === null}
                    onClick={() => {
                      if (sessionId === null) return;
                      void run(async () => {
                        await runConnectCommand(connectSshEnvironment, {
                          target: sshTarget,
                          expectedEnvironmentId: environmentId,
                          administrative: true,
                          previousSessionId: AuthSessionId.make(sessionId),
                        });
                      });
                    }}
                  >
                    {busy ? <T>Authorizing…</T> : <T>Authorize over SSH and continue</T>}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {link?.state === "revoked" ? (
              <p className="text-xs text-muted-foreground">
                {remoteResult?.bindingId === link.binding.bindingId && remoteResult.confirmed ? (
                  <T>Local and remote unlink confirmed.</T>
                ) : (
                  <T>
                    Local access is revoked. Remote confirmation may still be pending; retry while
                    signed in to the owning service.
                  </T>
                )}
              </p>
            ) : null}
            {canAttemptBind ? (
              <>
                {instances.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{servicePrompt}</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {instances.map((instance) => (
                        <Button
                          key={instance.id}
                          size="xs"
                          variant="outline"
                          aria-pressed={instance.id === instanceId}
                          disabled={busy}
                          onClick={() => {
                            setInstanceId(instance.id);
                            setReviewed(null);
                          }}
                        >
                          {instance.id === instanceId && <CheckIcon aria-hidden />}
                          {instance.name}
                        </Button>
                      ))}
                    </div>
                    {selected ? (
                      <>
                        {usesServiceEndpoint ? (
                          <p className="text-xs text-muted-foreground">
                            <T>
                              The Connect service will assign an endpoint for this host. New devices
                              must be approved on this host.
                            </T>
                          </p>
                        ) : (
                          <label className="block space-y-1 text-xs">
                            <span>
                              <T>Approved host HTTPS origin</T>
                            </span>
                            <Input
                              value={endpoint}
                              placeholder="https://host.example.com"
                              disabled={busy}
                              onChange={(event) => {
                                setEndpoint(event.target.value);
                                setReviewed(null);
                              }}
                            />
                          </label>
                        )}
                        {confirming ? (
                          <div className="space-y-3 rounded-xl border bg-muted/20 p-3">
                            <h4 className="text-sm font-medium">
                              <T>Confirm host binding</T>
                            </h4>
                            <dl className="grid gap-3 @min-[32rem]/settings-row:grid-cols-2">
                              <DetailField label={gt`Service address`} value={selected.serviceId} />
                              <DetailField
                                label={gt`Account`}
                                value={selected.account?.subject ?? ""}
                              />
                            </dl>
                            <TechnicalDetails>
                              <dl className="grid gap-3 @min-[32rem]/settings-row:grid-cols-2">
                                <DetailField
                                  label={gt`Signing key`}
                                  value={state.hostIdentity.keyId}
                                />
                                <DetailField
                                  label={gt`Endpoint URL`}
                                  value={
                                    selected.hostTunnelUrl ?? normalizedEndpoint?.httpBaseUrl ?? ""
                                  }
                                />
                              </dl>
                            </TechnicalDetails>
                          </div>
                        ) : null}
                        <Button
                          size="xs"
                          disabled={
                            busy ||
                            (!usesServiceEndpoint && !normalizedEndpoint) ||
                            (!canConfigure && (sshTarget === null || sessionId === null))
                          }
                          onClick={() => {
                            if (!usesServiceEndpoint && !normalizedEndpoint) return;
                            if (!confirming) {
                              setReviewed(confirmation);
                              return;
                            }
                            if (typeof selected.generation !== "string") return;
                            const generation = selected.generation;
                            if (!canConfigure) {
                              if (sshTarget === null || sessionId === null) return;
                              void run(async () => {
                                const result = await runConnectCommand(connectHost.linkWithSsh, {
                                  environmentId,
                                  input: {
                                    sshTarget,
                                    previousSessionId: AuthSessionId.make(sessionId),
                                    instanceId,
                                    generation,
                                    hostKeyId: state.hostIdentity.keyId,
                                    ...(normalizedEndpoint ? { endpoint: normalizedEndpoint } : {}),
                                    label,
                                  },
                                });
                                setRemoteResult(null);
                                notifyHostShared(result.link, result.previousSessionRevoked);
                              });
                              return;
                            }
                            void run(async () => {
                              const linked = await runConnectCommand(connectHost.link, {
                                environmentId,
                                input: {
                                  instanceId,
                                  generation,
                                  hostKeyId: state.hostIdentity.keyId,
                                  ...(normalizedEndpoint ? { endpoint: normalizedEndpoint } : {}),
                                  label,
                                },
                              });
                              setRemoteResult(null);
                              notifyHostShared(linked);
                            });
                          }}
                        >
                          {confirming ? (
                            canConfigure ? (
                              <T>Confirm binding</T>
                            ) : (
                              <T>Authorize over SSH and bind</T>
                            )
                          ) : (
                            <T>Review host binding</T>
                          )}
                        </Button>
                      </>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
          </div>
        ) : null}
      </SettingsRow>
      {link?.state === "active" && state?.devicePolicy ? (
        <ConnectDeviceAccessRow
          key={JSON.stringify([link.binding.bindingId, state.devicePolicy])}
          host={label}
          binding={link.binding}
          current={state.devicePolicy}
          busy={busy}
          locked={policyLocked}
          save={(policy, close) => {
            if (busy || policyLocked || policy === state.devicePolicy) return;
            void run(async () => {
              await runConnectCommand(connectHost.setDevicePolicy, {
                environmentId,
                input: { bindingId: link.binding.bindingId, policy },
              });
              close();
            });
          }}
        />
      ) : link?.state === "active" && config.settings.requireConnectDeviceApproval !== undefined ? (
        <SettingsRow
          title={gt`Require approval for new devices`}
          description={
            link.binding.hostTunnelUrl
              ? gt`A relayed host always requires local device approval.`
              : gt`Approve new Connect devices on the host before they can connect.`
          }
          control={
            <Switch
              checked={!!link.binding.hostTunnelUrl || config.settings.requireConnectDeviceApproval}
              disabled={!!link.binding.hostTunnelUrl || !canWriteAccess || managedApproval}
              onCheckedChange={(required) => update({ requireConnectDeviceApproval: required })}
            />
          }
        />
      ) : null}
    </>
  );
}
