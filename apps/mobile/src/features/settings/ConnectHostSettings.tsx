import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { kodeConnectModeLabel } from "@t3tools/client-runtime/connection";
import {
  matchesKodeConnectServiceBinding,
  presentKodeConnectHostAccess,
  presentKodeConnectTunnelCaRecovery,
  type KodeConnectHostAccessPresentation,
} from "@t3tools/client-runtime/connect";
import {
  AuthRelayConfigureScope,
  AuthAccessWriteScope,
  AuthRelayReadScope,
  isManagedSettingPath,
  type ServerConfig,
  AuthRelayWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  type KodeConnectDevicePolicy,
  KodeConnectEndpoint,
  type KodeConnectLinkState,
} from "@t3tools/contracts/kode-connect";
import { StackActions, useNavigation } from "@react-navigation/native";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Alert, View } from "react-native";
import { connectHost, connectManagement } from "../../connection/connect";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useEnvironmentPresentation } from "../../state/presentation";
import { runConnectCommand } from "../cloud/kodeConnectAuth";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { RowPressable } from "../../components/ui/RowPressable";
import { ConnectDetailField } from "./components/ConnectDetailField";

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

function connectHostErrorMessage(error: unknown, fallback: string) {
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

function toneClassName(tone: KodeConnectHostAccessPresentation["connect"]["tone"]): string {
  switch (tone) {
    case "error":
      return "text-danger-foreground";
    case "warning":
      return "text-warning-foreground";
    case "secondary":
      return "text-foreground-muted";
    default:
      return "text-foreground";
  }
}

function TechnicalDetailsDisclosure({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={gt`Technical details`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
      >
        <ListRowLayout
          icon="info.circle"
          label={gt`Technical details`}
          accessory={
            <SymbolView
              name={open ? "chevron.up" : "chevron.down"}
              size={16}
              tintColorClassName="accent-chevron"
            />
          }
        />
      </RowPressable>
      {open ? <View className="border-t border-border-subtle">{children}</View> : null}
    </>
  );
}

function latestCheckedAt(access: KodeConnectHostAccessPresentation): number | null {
  const values = [access.route.checkedAt, access.connect.checkedAt].filter(
    (value): value is number => value !== null,
  );
  return values.length === 0 ? null : Math.max(...values);
}

export function ConnectHostAccessSummary({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const canRead = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const { presentation } = useEnvironmentPresentation(environmentId);
  if (
    !canRead ||
    presentation?.connection.phase !== "connected" ||
    !presentation.entry.enabled ||
    presentation.serverConfig?.environment.capabilities.kodeConnectV1Host !== true
  )
    return null;
  return <ConnectHostAccessSummaryContent environmentId={environmentId} />;
}

function ConnectHostAccessSummaryContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const atom = connectHost.status({ environmentId, input: undefined });
  const status = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const state = AsyncResult.getOrElse(status, () => null);
  const checkedAt = status._tag === "Success" ? status.timestamp : null;
  const { presentation } = useEnvironmentPresentation(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const instances = useAtomValue(connectManagement.instances);
  const canConfigure = useEnvironmentScope(environmentId, AuthRelayConfigureScope);
  const canWrite = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const [busy, setBusy] = useState(false);
  const access = presentKodeConnectHostAccess(
    {
      entry: presentation?.entry ?? null,
      prepared,
      connection: presentation?.connection ?? null,
      hostState: state,
      checkedAt,
    },
    resolveMessage,
  );
  const recovery = presentKodeConnectTunnelCaRecovery({
    hostState: state,
    entry: presentation?.entry ?? null,
    prepared,
    connection: presentation?.connection ?? null,
    instances,
    canConfigure,
    canWrite,
    canElevate: false,
  });
  const actionable = recovery?.action === "available";
  const guidance = actionable ? null : access.connect.guidance;
  const lastChecked = latestCheckedAt(access);
  const checkedLabel = lastChecked === null ? null : new Date(lastChecked).toLocaleString();
  const connectLabel =
    access.connect.label === access.connect.status
      ? access.connect.label
      : `${access.connect.label} · ${access.connect.status}`;
  const refreshCertificate = async () => {
    if (
      busy ||
      recovery?.action !== "available" ||
      recovery.instanceId === null ||
      recovery.generation === null
    )
      return;
    setBusy(true);
    try {
      await runConnectCommand(connectHost.refreshTunnelCa, {
        environmentId,
        input: {
          instanceId: recovery.instanceId,
          generation: recovery.generation,
          bindingId: recovery.bindingId,
          hostKeyId: recovery.hostKeyId,
        },
      });
      Alert.alert(
        gt`Tunnel certificate refreshed`,
        gt`The host binding was kept. The relay tunnel will reconnect with the new certificate.`,
      );
    } catch (error) {
      Alert.alert(
        gt`Tunnel certificate refresh failed`,
        connectHostErrorMessage(error, gt`Refresh status and try again.`),
      );
    }
    setBusy(false);
    refresh();
  };
  return (
    <SettingsSection>
      <View className="gap-2 px-4 py-3">
        <Text className="text-sm text-foreground">{access.headline}</Text>
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          <View className="flex-row items-center gap-1.5">
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Current route`}
            </Text>
            <Text textRole="footnote" className={toneClassName(access.route.tone)}>
              {access.route.label} · {access.route.status}
            </Text>
          </View>
          <View className="flex-row items-center gap-1.5">
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Kode Connect`}
            </Text>
            <Text textRole="footnote" className={toneClassName(access.connect.tone)}>
              {connectLabel}
            </Text>
          </View>
        </View>
        {guidance ? (
          <Text textRole="footnote" className={toneClassName(access.connect.tone)}>
            {guidance}
          </Text>
        ) : null}
        {actionable ? (
          <Button
            label={busy ? gt`Refreshing certificate…` : gt`Refresh tunnel certificate`}
            loading={busy}
            disabled={busy}
            onPress={() => void refreshCertificate()}
          />
        ) : null}
        {access.connect.errorCode || checkedLabel ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {[access.connect.errorCode, checkedLabel ? gt`Checked ${{ when: checkedLabel }}` : null]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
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
  const navigation = useNavigation();
  const atom = connectHost.status({ environmentId, input: undefined });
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
  const canConfigure = useEnvironmentScope(environmentId, AuthRelayConfigureScope);
  const [instanceId, setInstanceId] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = instances.find((instance) => instance.id === instanceId);
  const usesServiceEndpoint = selected?.hostTunnelUrl !== undefined;
  const normalizedEndpoint = usesServiceEndpoint ? null : normalizeHostEndpoint(endpoint);
  const link = state?.link;
  const linkedService =
    link && signedIn.find((instance) => matchesKodeConnectServiceBinding(instance, link.binding));
  const [expandedBinding, setExpandedBinding] = useState<string | null>(null);
  const detailsOpen = link?.binding.bindingId === expandedBinding;
  const unlinkLabel = link?.state === "revoked" ? gt`Retry remote unlink` : gt`Unlink host`;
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

  const confirmUnlink = () => {
    if (!link || !canWrite || busy) return;
    Dialog.confirm({
      title: unlinkLabel,
      message: gt`Unlink ${{ host: label }} from ${{ service: link.binding.serviceId }}?`,
      confirmText: unlinkLabel,
      destructive: true,
      onConfirm: () =>
        void run(async () => {
          const result = await runConnectCommand(connectHost.unlink, {
            environmentId,
            input: link.binding,
          });
          if (!result.remoteConfirmed)
            Alert.alert(
              gt`Local access is revoked. Remote confirmation may still be pending; retry while signed in to the owning service.`,
            );
        }),
    });
  };

  const confirmation = JSON.stringify([
    selected?.id,
    selected?.generation,
    state?.hostIdentity.keyId,
    usesServiceEndpoint ? selected?.hostTunnelUrl : normalizedEndpoint?.httpBaseUrl,
  ]);
  const confirming = reviewed === confirmation;
  const policyResetWarning = gt`The approval policy was reset to the default (strict). Set it again if you want to trust this account.`;
  const notifyHostShared = (linked: KodeConnectLinkState) => {
    const notes = [
      linked.warning ?? null,
      linked.binding.hostTunnelUrl !== undefined ? policyResetWarning : null,
    ].filter((note): note is string => note !== null);
    if (notes.length > 0) Alert.alert(gt`Host shared`, notes.join("\n\n"));
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      Alert.alert(
        gt`Connect host operation failed`,
        connectHostErrorMessage(error, gt`Refresh the binding status and try again.`),
      );
    }
    setBusy(false);
    setReviewed(null);
    refresh();
  };
  const canBind =
    state &&
    (!link || link.state === "revoked") &&
    !state.officialBound &&
    state.connectAllowed !== false &&
    canWrite &&
    canConfigure;
  const servicePrompt =
    signedIn.length > 0
      ? gt`None of your signed-in services can share hosts.`
      : gt`Sign in to a private service to share this host.`;
  const openServices = (
    <Button
      label={gt`Open Connect settings`}
      onPress={() => navigation.dispatch(StackActions.push("SettingsConnectServices"))}
    />
  );
  const linkedBinding = link && link.state !== "revoked" ? link.binding : undefined;
  const shareTitle = resolveMessage(msg("Share via Kode Connect"));
  const title =
    linkedBinding === undefined
      ? shareTitle
      : `${shareTitle} · ${kodeConnectModeLabel(
          linkedBinding.hostTunnelUrl === undefined ? "direct" : "relay",
          resolveMessage,
        )}`;
  if (canBind && !link && instances.length === 0) {
    return (
      <SettingsSection title={title}>
        <View className="gap-3 px-4 py-3">
          <Text className="text-sm text-foreground-muted">{servicePrompt}</Text>
          {openServices}
        </View>
      </SettingsSection>
    );
  }
  return (
    <>
      <SettingsSection title={title}>
        {link ? (
          <>
            <ListRowLayout
              icon="cloud"
              label={linkedService?.name ?? link.binding.serviceId.replace(/^https:\/\//, "")}
              description={
                link.state === "active"
                  ? gt`Linked`
                  : link.state === "pending"
                    ? gt`Pending`
                    : gt`Revoked`
              }
              accessory={
                <ControlPill
                  icon="arrow.clockwise"
                  accessibilityLabel={gt`Refresh status`}
                  disabled={busy}
                  onPress={() => refresh()}
                />
              }
            />
            <ListRowLayout
              icon="person.crop.circle"
              label={gt`Account`}
              description={link.binding.owner.subject}
            />
            <RowPressable
              accessibilityRole="button"
              accessibilityLabel={gt`Service details`}
              accessibilityState={{ expanded: detailsOpen }}
              onPress={() => setExpandedBinding(detailsOpen ? null : link.binding.bindingId)}
            >
              <ListRowLayout
                icon="info.circle"
                label={gt`Service details`}
                accessory={
                  <SymbolView
                    name={detailsOpen ? "chevron.up" : "chevron.down"}
                    size={16}
                    tintColorClassName="accent-chevron"
                  />
                }
              />
            </RowPressable>
            {detailsOpen ? (
              <View className="border-t border-border-subtle">
                <ConnectDetailField label={gt`Service address`} value={link.binding.serviceId} />
                <ConnectDetailField label={gt`Issuer`} value={link.binding.owner.issuer} />
                <TechnicalDetailsDisclosure>
                  <ConnectDetailField
                    label={gt`Endpoint URL`}
                    value={link.binding.endpoint.httpBaseUrl}
                  />
                </TechnicalDetailsDisclosure>
              </View>
            ) : null}
            {canWrite ? (
              <View className="border-t border-border-subtle">
                <ListActionRow
                  icon="xmark.circle"
                  tone="danger"
                  disabled={busy}
                  label={unlinkLabel}
                  onPress={confirmUnlink}
                />
              </View>
            ) : null}
            {link.state === "revoked" ? (
              <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
                {gt`Local access is revoked. Remote confirmation may still be pending; retry while signed in to the owning service.`}
              </Text>
            ) : null}
          </>
        ) : null}
        {!link || canBind || state?.officialBound || state?.connectAllowed === false ? (
          <View className="gap-3 px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {state?.officialBound
                ? gt`This host is linked to T3 Connect. Unlink it before choosing another service.`
                : state?.connectAllowed === false
                  ? gt`Connect is disabled by the host's administrator.`
                  : gt`Share this host through a trusted Connect service.`}
            </Text>
            {!link ? (
              <Button label={gt`Refresh status`} disabled={busy} onPress={() => refresh()} />
            ) : null}
            {state === null ? (
              <Text className="text-sm text-foreground-muted">
                {status._tag === "Failure" ? gt`Could not read the host binding.` : gt`Checking`}
              </Text>
            ) : canBind ? (
              <>
                {instances.length === 0 ? (
                  <>
                    <Text className="text-sm text-foreground-muted">{servicePrompt}</Text>
                    {openServices}
                  </>
                ) : (
                  <View className="flex-row flex-wrap gap-2">
                    {instances.map((instance) => (
                      <Button
                        key={instance.id}
                        tone={instance.id === instanceId ? "primary" : "secondary"}
                        label={instance.name}
                        disabled={busy}
                        onPress={() => {
                          setInstanceId(instance.id);
                          setReviewed(null);
                        }}
                      />
                    ))}
                  </View>
                )}
                {selected ? (
                  <>
                    {usesServiceEndpoint ? (
                      <Text className="text-sm text-foreground-muted">
                        {gt`The Connect service will assign an endpoint for this host. New devices must be approved on this host.`}
                      </Text>
                    ) : (
                      <>
                        <Text className="text-sm text-foreground-muted">
                          {gt`Approved host HTTPS origin`}
                        </Text>
                        <AppTextInput
                          className="min-h-[44px] rounded-xl bg-subtle px-3 py-2 text-foreground android:min-h-[48px]"
                          accessibilityLabel={gt`Approved host HTTPS origin`}
                          placeholder="https://host.example.com"
                          value={endpoint}
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={!busy}
                          onChangeText={(value) => {
                            setEndpoint(value);
                            setReviewed(null);
                          }}
                        />
                      </>
                    )}
                    {confirming ? (
                      <View className="gap-1">
                        <Text className="font-t3-medium text-foreground">
                          {gt`Confirm host binding`}
                        </Text>
                        <ConnectDetailField
                          label={gt`Service address`}
                          value={selected.serviceId}
                        />
                        {selected.account ? (
                          <ConnectDetailField
                            label={gt`Account`}
                            value={selected.account.subject}
                          />
                        ) : null}
                        <TechnicalDetailsDisclosure>
                          <ConnectDetailField
                            label={gt`Signing key`}
                            value={state.hostIdentity.keyId}
                          />
                          <ConnectDetailField
                            label={gt`Endpoint URL`}
                            value={selected.hostTunnelUrl ?? normalizedEndpoint?.httpBaseUrl ?? ""}
                          />
                        </TechnicalDetailsDisclosure>
                      </View>
                    ) : null}
                    <Button
                      tone="primary"
                      disabled={busy || (!usesServiceEndpoint && !normalizedEndpoint)}
                      label={confirming ? gt`Confirm binding` : gt`Review host binding`}
                      onPress={() => {
                        if (!usesServiceEndpoint && !normalizedEndpoint) return;
                        if (!confirming) {
                          setReviewed(confirmation);
                          return;
                        }
                        if (typeof selected.generation !== "string") return;
                        const generation = selected.generation;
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
                          notifyHostShared(linked);
                        });
                      }}
                    />
                  </>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
      </SettingsSection>
      {link?.state === "active" && state?.devicePolicy ? (
        <SettingsSection title={gt`New device access`}>
          {policyOptions.map((option, index) => (
            <ListChoiceRow
              key={option.value}
              label={option.label}
              description={option.description}
              selected={selectedPolicy === option.value}
              separated={index > 0}
              disabled={policyLocked}
              onPress={() => setChoice({ bindingId: link.binding.bindingId, policy: option.value })}
            />
          ))}
          {selectedPolicy === "account" || selectedPolicy !== state.devicePolicy ? (
            <View className="gap-3 px-4 py-3">
              {selectedPolicy === "account" ? (
                <Text selectable>
                  {link.binding.owner.issuer} · {link.binding.owner.subject}
                </Text>
              ) : null}
              {warning ? <Text>{warning}</Text> : null}
              {selectedPolicy !== state.devicePolicy ? (
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    tone="secondary"
                    label={gt`Cancel`}
                    disabled={busy}
                    onPress={() => setChoice(null)}
                  />
                  <Button
                    tone="primary"
                    label={gt`Confirm`}
                    disabled={policyLocked}
                    onPress={savePolicy}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
        </SettingsSection>
      ) : link?.state === "active" && config.settings.requireConnectDeviceApproval !== undefined ? (
        <SettingsSection>
          <SettingsSwitchRow
            icon="exclamationmark.shield"
            label={gt`Require approval for new devices`}
            subtitle={
              link.binding.hostTunnelUrl
                ? gt`A relayed host always requires local device approval.`
                : gt`Approve new Connect devices on the host before they can connect.`
            }
            value={!!link.binding.hostTunnelUrl || config.settings.requireConnectDeviceApproval}
            disabled={
              !!link.binding.hostTunnelUrl ||
              !canWriteAccess ||
              busy ||
              isManagedSettingPath(config.managedPolicy, "requireConnectDeviceApproval")
            }
            onValueChange={(required) =>
              void run(async () => {
                await runConnectCommand(serverEnvironment.updateSettings, {
                  environmentId,
                  input: { patch: { requireConnectDeviceApproval: required } },
                });
              })
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
