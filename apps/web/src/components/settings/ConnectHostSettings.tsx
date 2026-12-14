import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { errorI18nMessage, resolveMarkedText } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
  AuthAccessWriteScope,
  AuthSessionId,
  isManagedSettingPath,
  type ServerConfig,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  type KodeConnectDevicePolicy,
  KodeConnectEndpoint,
  kodeConnectHostReference,
} from "@t3tools/contracts/kode-connect";
import { useGT, useMessages, T } from "gt-react";
import { useState } from "react";
import { CopyIcon, QrCodeIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { connectHost, connectManagement } from "../../connection/connect";
import { useEnvironmentScope, useEnvironmentSessionId } from "../../state/session";
import { useEnvironment } from "../../state/environments";
import { connectSshEnvironment } from "../../connection/onboarding";
import { runConnectCommand } from "../../cloud/kodeConnectAuth";
import { SettingsRow } from "./settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { QRCodeSvg } from "../ui/qr-code";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { MessageResolver } from "../../i18n/messages";

function HostReferenceCard({ reference }: { readonly reference: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <Button size="xs" variant="outline" onClick={() => setOpen(!open)} aria-expanded={open}>
        <QrCodeIcon aria-hidden />
        {open ? <T>Hide host reference</T> : <T>Show host QR code</T>}
      </Button>
      {open ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border p-3">
          <QRCodeSvg
            value={reference}
            size={132}
            level="M"
            marginSize={4}
            title={gt`Host reference QR code`}
          />
          <div className="min-w-48 flex-1 space-y-2">
            <p className="text-xs text-muted-foreground">
              <T>
                Open Connect services on your other device and scan this code or paste the
                reference. It does not grant access or bypass device approval.
              </T>
            </p>
            <Input
              readOnly
              value={reference}
              aria-label={gt`Host reference`}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button
              size="xs"
              variant="outline"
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
          </div>
        </div>
      ) : null}
    </div>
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
  const signedIn = useAtomValue(connectManagement.instances).filter(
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
  const [choice, setChoice] = useState<{
    bindingId: string;
    policy: KodeConnectDevicePolicy;
  } | null>(null);
  const policyOptions = [
    {
      value: "strict",
      label: gt`Host approval`,
      description: gt`Approve each new device on this host.`,
    },
    {
      value: "trusted-devices",
      label: gt`Trusted devices`,
      description: gt`An approved device can also approve new devices for this host.`,
    },
    {
      value: "account",
      label: gt`Trust account`,
      description: gt`Any device signed in to this account can connect without approval.`,
    },
  ] as const;
  const policyLocked =
    busy ||
    !canConfigure ||
    !canWrite ||
    !canWriteAccess ||
    isManagedSettingPath(config.managedPolicy, "requireConnectDeviceApproval");
  const pendingPolicy =
    choice && link && choice.bindingId === link.binding.bindingId ? choice.policy : undefined;
  const selectedPolicy = pendingPolicy ?? state?.devicePolicy;
  const description = policyOptions.find((option) => option.value === selectedPolicy)?.description;
  const warning =
    state?.devicePolicy === "account" && pendingPolicy && pendingPolicy !== "account"
      ? gt`Changing this setting disconnects all devices on this binding. Approve them again to reconnect.`
      : null;
  const savePolicy = () => {
    if (!choice || policyLocked || !pendingPolicy) return;
    void run(async () => {
      await runConnectCommand(connectHost.setDevicePolicy, { environmentId, input: choice });
      setChoice(null);
    });
  };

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
    }
    setBusy(false);
    setReviewed(null);
    refresh();
  };
  return (
    <>
      <SettingsRow
        title={gt`Kode Connect V1 host binding`}
        description={
          state?.officialBound
            ? gt`This host is linked to T3 Connect. Unlink it before choosing another service.`
            : state?.connectAllowed === false
              ? gt`Connect is disabled by the host's administrator.`
              : link
                ? gt`Current binding: ${{
                    state:
                      link.state === "active"
                        ? gt`Active`
                        : link.state === "pending"
                          ? gt`Pending`
                          : gt`Revoked`,
                  }}`
                : gt`Share this host through a trusted Connect service.`
        }
        control={
          <Button size="xs" variant="outline" disabled={busy} onClick={() => refresh()}>
            <T>Refresh</T>
          </Button>
        }
      >
        {state === null ? (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            {status._tag === "Failure" ? gt`Could not read the host binding.` : gt`Checking`}
          </p>
        ) : (
          <div className="space-y-3 px-4 pb-3">
            {!canConfigure &&
            !state.officialBound &&
            state.connectAllowed !== false &&
            (!link || link.state === "revoked") ? (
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
                {sshTarget ? (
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
            {link ? (
              <div className="space-y-1 text-xs text-muted-foreground">
                <p className="break-all">{link.binding.serviceId}</p>
                <p className="break-all">
                  {link.binding.owner.issuer} · {link.binding.owner.subject}
                </p>
                <p className="break-all">{link.binding.endpoint.httpBaseUrl}</p>
                <p className="break-all">{link.binding.bindingId}</p>
                {reference ? <HostReferenceCard reference={reference} /> : null}
                {canWrite ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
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
                    }
                  >
                    {link.state === "revoked" ? <T>Retry remote unlink</T> : <T>Unlink host</T>}
                  </Button>
                ) : null}
                {link.state === "revoked" ? (
                  <p>
                    {remoteResult?.bindingId === link.binding.bindingId &&
                    remoteResult.confirmed ? (
                      <T>Local and remote unlink confirmed.</T>
                    ) : (
                      <T>
                        Local access is revoked. Remote confirmation may still be pending; retry
                        while signed in to the owning service.
                      </T>
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
            {canWrite &&
            canConfigure &&
            state.connectAllowed !== false &&
            !state.officialBound &&
            (!link || link.state === "revoked") ? (
              <>
                {instances.length === 0 ? (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      {signedIn.length > 0 ? (
                        <T>None of your signed-in services can share hosts.</T>
                      ) : (
                        <T>Sign in to a Connect service first.</T>
                      )}
                    </p>
                    <Button render={<Link to="/settings/connect" />} size="xs" variant="outline">
                      <T>Open Connect settings</T>
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {instances.map((instance) => (
                        <Button
                          key={instance.id}
                          size="xs"
                          variant={instance.id === instanceId ? "default" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            setInstanceId(instance.id);
                            setReviewed(null);
                          }}
                        >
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
                          <div className="space-y-1 rounded-md border p-2 text-xs">
                            <p>
                              <T>Confirm host binding</T>
                            </p>
                            <p className="break-all">
                              {selected.serviceId} · {selected.account?.subject}
                            </p>
                            <p className="break-all">{state.hostIdentity.keyId}</p>
                            <p className="break-all">
                              {usesServiceEndpoint
                                ? selected.hostTunnelUrl
                                : normalizedEndpoint?.httpBaseUrl}
                            </p>
                          </div>
                        ) : null}
                        <Button
                          size="xs"
                          disabled={busy || (!usesServiceEndpoint && !normalizedEndpoint)}
                          onClick={() => {
                            if (!usesServiceEndpoint && !normalizedEndpoint) return;
                            if (!confirming) {
                              setReviewed(confirmation);
                              return;
                            }
                            if (typeof selected.generation !== "string") return;
                            const generation = selected.generation;
                            void run(async () => {
                              await runConnectCommand(connectHost.link, {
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
                            });
                          }}
                        >
                          {confirming ? <T>Confirm binding</T> : <T>Review host binding</T>}
                        </Button>
                      </>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
          </div>
        )}
      </SettingsRow>
      {link?.state === "active" && state?.devicePolicy ? (
        <SettingsRow title={gt`New device access`} description={description}>
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              {policyOptions.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={selectedPolicy === option.value ? "default" : "outline"}
                  aria-pressed={selectedPolicy === option.value}
                  disabled={policyLocked}
                  onClick={() =>
                    setChoice({ bindingId: link.binding.bindingId, policy: option.value })
                  }
                >
                  {option.label}
                </Button>
              ))}
            </div>
            {selectedPolicy === "account" ? (
              <p className="break-all text-sm">
                {link.binding.owner.issuer} · {link.binding.owner.subject}
              </p>
            ) : null}
            {warning ? <p className="text-sm text-destructive">{warning}</p> : null}
            {selectedPolicy !== state.devicePolicy ? (
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setChoice(null)}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" disabled={policyLocked} onClick={savePolicy}>
                  <T>Confirm</T>
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsRow>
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
              disabled={
                !!link.binding.hostTunnelUrl ||
                !canWriteAccess ||
                isManagedSettingPath(config.managedPolicy, "requireConnectDeviceApproval")
              }
              onCheckedChange={(required) => update({ requireConnectDeviceApproval: required })}
            />
          }
        />
      ) : null}
    </>
  );
}
