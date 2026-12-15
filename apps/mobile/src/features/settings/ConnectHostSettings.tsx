import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { kodeConnectTransportLabel } from "@t3tools/client-runtime/connection";
import {
  AuthRelayConfigureScope,
  AuthAccessWriteScope,
  isManagedSettingPath,
  type ServerConfig,
  AuthRelayWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { type KodeConnectDevicePolicy, KodeConnectEndpoint } from "@t3tools/contracts/kode-connect";
import { StackActions, useNavigation } from "@react-navigation/native";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";
import { connectHost, connectManagement } from "../../connection/connect";
import { useEnvironmentScope } from "../../state/session";
import { runConnectCommand } from "../cloud/kodeConnectAuth";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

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
      size="compact"
      label={gt`Open Connect settings`}
      onPress={() => navigation.dispatch(StackActions.push("SettingsConnectServices"))}
    />
  );
  const binding = link && link.state !== "revoked" ? link.binding : canBind ? selected : undefined;
  const title = kodeConnectTransportLabel(
    binding ? (binding.hostTunnelUrl === undefined ? "direct" : "relay") : undefined,
    resolveMessage,
  );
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
    <SettingsSection title={title}>
      <View className="gap-3 px-4 py-3">
        <Text className="text-sm text-foreground-muted">
          {state?.officialBound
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
                : gt`Share this host through a trusted Connect service.`}
        </Text>
        <Button size="compact" label={gt`Refresh`} disabled={busy} onPress={() => refresh()} />
        {state === null ? (
          <Text className="text-sm text-foreground-muted">
            {status._tag === "Failure" ? gt`Could not read the host binding.` : gt`Checking`}
          </Text>
        ) : (
          <>
            {link ? (
              <View className="gap-1">
                <Text selectable className="text-sm text-foreground-muted">
                  {link.binding.serviceId}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {link.binding.owner.issuer} · {link.binding.owner.subject}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {link.binding.endpoint.httpBaseUrl}
                </Text>
                {canWrite ? (
                  <Button
                    size="compact"
                    disabled={busy}
                    label={link.state === "revoked" ? gt`Retry remote unlink` : gt`Unlink host`}
                    onPress={() =>
                      void run(async () => {
                        const result = await runConnectCommand(connectHost.unlink, {
                          environmentId,
                          input: link.binding,
                        });
                        if (!result.remoteConfirmed)
                          Alert.alert(
                            gt`Local access is revoked. Remote confirmation may still be pending; retry while signed in to the owning service.`,
                          );
                      })
                    }
                  />
                ) : null}
                {link.state === "revoked" ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt`Local access is revoked. Remote confirmation may still be pending; retry while signed in to the owning service.`}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {canBind ? (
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
                        size="compact"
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
                          className="rounded-xl bg-subtle px-3 py-2 text-foreground"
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
                        <Text selectable className="text-sm text-foreground-muted">
                          {selected.serviceId} · {selected.account?.subject}
                        </Text>
                        <Text selectable className="text-sm text-foreground-muted">
                          {state.hostIdentity.keyId}
                        </Text>
                        <Text selectable className="text-sm text-foreground-muted">
                          {usesServiceEndpoint
                            ? selected.hostTunnelUrl
                            : normalizedEndpoint?.httpBaseUrl}
                        </Text>
                      </View>
                    ) : null}
                    <Button
                      size="compact"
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
                        });
                      }}
                    />
                  </>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </View>
      {link?.state === "active" && state?.devicePolicy ? (
        <View className="gap-3 px-4 py-3">
          <Text className="font-medium text-foreground">{gt`New device access`}</Text>
          {policyOptions.map((option) => (
            <Button
              key={option.value}
              size="compact"
              label={option.label}
              tone={selectedPolicy === option.value ? "primary" : "secondary"}
              disabled={policyLocked}
              onPress={() => setChoice({ bindingId: link.binding.bindingId, policy: option.value })}
            />
          ))}
          <Text className="text-sm text-foreground-muted">{description}</Text>
          {selectedPolicy === "account" ? (
            <Text selectable>
              {link.binding.owner.issuer} · {link.binding.owner.subject}
            </Text>
          ) : null}
          {warning ? <Text>{warning}</Text> : null}
          {selectedPolicy !== state.devicePolicy ? (
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Cancel`}
                disabled={busy}
                onPress={() => setChoice(null)}
              />
              <Button
                size="compact"
                label={gt`Confirm`}
                disabled={policyLocked}
                onPress={savePolicy}
              />
            </View>
          ) : null}
        </View>
      ) : link?.state === "active" && config.settings.requireConnectDeviceApproval !== undefined ? (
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
      ) : null}
    </SettingsSection>
  );
}
