import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  connectionRouteLabelText,
  kodeConnectModeLabel,
} from "@t3tools/client-runtime/connection";
import {
  matchesKodeConnectServiceBinding,
  type ConnectInstanceView,
} from "@t3tools/client-runtime/connect";
import {
  type KodeConnectBinding,
  type KodeConnectHostState,
} from "@t3tools/contracts/kode-connect";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { connectHost, connectManagement } from "../../connection/connect";
import { environmentCatalog } from "../../connection/catalog";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { SettingsSection } from "./components/SettingsSection";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  cancelConnectSignIn,
  connectErrorMessage,
  runConnectCommand,
  signInConnect,
  useActiveConnectSignInInstanceId,
} from "../cloud/kodeConnectAuth";
import { connectHostReferenceAtom } from "./connectReferenceSelection";

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);

interface HostCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

const primaryHostAtom = Atom.make((get): HostCandidate | null => {
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.target._tag === "PrimaryConnectionTarget" || entry.platformManaged === true) {
      return { environmentId, label: entry.target.label };
    }
  }
  return null;
}).pipe(Atom.withLabel("mobile-connect-primary-host"));

const hostBindingAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get): KodeConnectBinding | null => {
    if (environmentId === null) return null;
    const state: KodeConnectHostState | null = AsyncResult.getOrElse(
      get(connectHost.status({ environmentId, input: undefined })),
      () => null,
    );
    return state?.link?.state === "active" ? state.link.binding : null;
  }),
);

function RemoveServiceSheet({
  host,
  binding,
  busy,
  onClose,
  onConfirm,
}: {
  readonly host: HostCandidate;
  readonly binding: KodeConnectBinding;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (binding: KodeConnectBinding | null) => void;
}) {
  const gt = useGT();
  const [unlinkHost, setUnlinkHost] = useState(false);
  const checkboxLabel = gt`Also unlink this host (${{ host: host.label }})`;
  return (
    <Sheet title={gt`Remove from this device`} onClose={onClose} dismissDisabled={busy}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
      >
        <Text className="text-base text-foreground-muted">
          {gt`Removes this service configuration from this device and attempts to sign out the current session. It does not unlink the host, so other devices can continue accessing it.`}
        </Text>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={checkboxLabel}
          accessibilityState={{ checked: unlinkHost, disabled: busy }}
          disabled={busy}
          onPress={() => setUnlinkHost((value) => !value)}
          className="flex-row items-center gap-3 rounded-xl bg-subtle p-4 active:opacity-70"
        >
          <View
            className={cn(
              "size-5 items-center justify-center rounded-[6px] border",
              unlinkHost ? "border-primary bg-primary" : "border-input-border",
            )}
          >
            {unlinkHost ? (
              <SymbolView
                name="checkmark"
                size={13}
                tintColorClassName="accent-primary-foreground"
              />
            ) : null}
          </View>
          <Text className="flex-1 text-sm text-foreground">{checkboxLabel}</Text>
        </Pressable>
        <View className="flex-row flex-wrap gap-2">
          <Button tone="secondary" label={gt`Cancel`} disabled={busy} onPress={onClose} />
          <Button
            tone="danger"
            label={gt`Remove from this device`}
            disabled={busy}
            onPress={() => onConfirm(unlinkHost ? binding : null)}
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}

function ConnectActions({
  instance,
  environmentId,
  primaryHost,
}: {
  readonly instance: ConnectInstanceView;
  readonly environmentId: string | undefined;
  readonly primaryHost: HostCandidate | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const activeSignInInstanceId = useActiveConnectSignInInstanceId();
  const [busyCount, setBusyCount] = useState(0);
  const [removingSheet, setRemovingSheet] = useState(false);
  const busy = busyCount > 0;
  const run = async (action: () => Promise<unknown>) => {
    setBusyCount((count) => count + 1);
    try {
      await action();
    } catch (error) {
      Dialog.alert(
        gt`Connect service request failed`,
        connectErrorMessage(error, gt`Check the service and sign in again.`),
      );
    }
    setBusyCount((count) => Math.max(0, count - 1));
  };
  const official = instance.providerId === "t3";
  const environments = environmentId
    ? instance.environments.filter((record) => record.environmentId === environmentId)
    : instance.environments;
  const reauthRequired = instance.enabled && instance.reauthRequired === true;
  const blocked = instance.error && isBlocked(instance.error) ? instance.error : null;
  const transient = instance.error && isTransient(instance.error) ? instance.error : null;
  const status = !instance.enabled
    ? gt`Disabled`
    : instance.loginPending
      ? gt`Sign-in pending`
      : reauthRequired
        ? gt`Sign in required`
        : blocked?.reason === "permission"
          ? gt`Permission required`
          : blocked?.reason === "authentication"
            ? gt`Sign in required`
            : transient?.reason === "network"
              ? gt`Offline`
              : instance.error
                ? gt`Connection failed`
                : !instance.account
                  ? gt`Signed out`
                  : instance.refreshing
                    ? gt`Restoring connections`
                    : instance.listed
                      ? gt`Signed in`
                      : gt`Connecting`;
  const state = !instance.enabled
    ? "available"
    : instance.loginPending || reauthRequired
      ? "connecting"
      : instance.error
        ? "error"
        : !instance.account
          ? "available"
          : instance.refreshing || !instance.listed
            ? "connecting"
            : "connected";
  const accountSubject =
    instance.account?.subject ?? (reauthRequired ? instance.reauthAccount?.subject : undefined);
  const emptyDirectory =
    !official &&
    environmentId === undefined &&
    instance.enabled &&
    instance.account !== undefined &&
    instance.listed &&
    !instance.refreshing &&
    !instance.error &&
    environments.length === 0;
  const shareHost =
    !official &&
    instance.enabled &&
    instance.account !== undefined &&
    instance.scopes?.includes("host-links:write") === true;
  const hostRecord =
    (environmentId !== undefined
      ? environments.find((record) => record.environmentId === environmentId)
      : environments.find((record) => record.selected)) ??
    environments.find((record) => record.local);
  const candidateHost: HostCandidate | null =
    hostRecord !== undefined
      ? { environmentId: hostRecord.environmentId, label: hostRecord.label }
      : primaryHost;
  const hostBinding = useAtomValue(hostBindingAtom(candidateHost?.environmentId ?? null));
  const matchedBinding =
    candidateHost !== null &&
    hostBinding !== null &&
    matchesKodeConnectServiceBinding(instance, hostBinding)
      ? hostBinding
      : null;
  const openShareHost = () => {
    if (candidateHost !== null) {
      navigation.navigate("SettingsEnvironmentDetail", {
        environmentId: candidateHost.environmentId,
      });
    } else {
      navigation.navigate("SettingsEnvironments");
    }
  };
  const confirmRemove = (binding: KodeConnectBinding | null) => {
    setRemovingSheet(false);
    void run(async () => {
      if (binding !== null && candidateHost !== null) {
        const result = await runConnectCommand(connectHost.unlinkAndRemove, {
          environmentId: candidateHost.environmentId,
          input: { instanceId: instance.id, binding },
        });
        if (!result.remoteConfirmed) {
          Dialog.alert(
            gt`Host unlinked`,
            gt`The host was unlinked locally, but the Connect service did not confirm the remote unlink.`,
          );
        }
      } else {
        await runConnectCommand(connectManagement.remove, instance.id);
      }
    });
  };

  const actions: MenuAction[] = [
    { id: "details", title: gt`Service details`, image: "info.circle" },
  ];
  if (!official) {
    actions.push({ id: "rename", title: gt`Rename…`, image: "pencil" });
    if (instance.account) {
      actions.push(
        { id: "refresh", title: gt`Refresh`, image: "arrow.clockwise" },
        { id: "signout", title: gt`Sign out`, image: "rectangle.portrait.and.arrow.right" },
      );
    } else if (instance.reauthRequired || instance.reauthAccount) {
      actions.push({
        id: "signout",
        title: gt`Sign out`,
        image: "rectangle.portrait.and.arrow.right",
      });
    }
    actions.push({
      id: "remove",
      title: gt`Remove from this device`,
      image: "trash",
      attributes: { destructive: true },
    });
  }
  const details = () => {
    const fields = [
      [gt`Service address`, instance.serviceId],
      [gt`Status`, status],
      ...(accountSubject ? [[gt`Account`, accountSubject]] : []),
      ...(!official && instance.issuer ? [[gt`Issuer`, instance.issuer]] : []),
      ...(!official && instance.signingKeyId ? [[gt`Signing key`, instance.signingKeyId]] : []),
    ];
    Dialog.alert(instance.name, fields.map(([label, value]) => `${label}\n${value}`).join("\n\n"));
  };
  const rename = () =>
    Dialog.prompt({
      title: gt`Rename service`,
      message: gt`To change the trusted service address, remove this instance and add the new service.`,
      initialValue: instance.name,
      confirmText: gt`Save`,
      onConfirm: (name) => {
        if (name.trim())
          void run(() => runConnectCommand(connectManagement.rename, { id: instance.id, name }));
      },
    });
  const remove = () => {
    if (matchedBinding !== null && candidateHost !== null) {
      setRemovingSheet(true);
      return;
    }
    Dialog.confirm({
      title: gt`Remove from this device`,
      message: gt`Removes this service configuration from this device and attempts to sign out the current session. It does not unlink the host, so other devices can continue accessing it.`,
      confirmText: gt`Remove from this device`,
      destructive: true,
      onConfirm: () => confirmRemove(null),
    });
  };
  const setEnabled = (enabled: boolean) =>
    void run(() => runConnectCommand(connectManagement.setEnabled, { id: instance.id, enabled }));
  const switchLabel = instance.enabled
    ? gt`Switch off ${{ label: instance.name }}`
    : gt`Switch on ${{ label: instance.name }}`;
  const menuLabel = gt`More actions for ${{ label: instance.name }}`;

  return (
    <View>
      <ListRowLayout
        icon="cloud"
        label={instance.name}
        meta={
          <View className="gap-1">
            {!official ? (
              <Text
                textRole="footnote"
                numberOfLines={1}
                ellipsizeMode="middle"
                className="text-foreground-muted"
                accessibilityLabel={gt`Service address`}
                accessibilityValue={{ text: instance.serviceId }}
              >
                {instance.serviceId.replace(/^https:\/\//, "")}
              </Text>
            ) : null}
            <View className="flex-row items-center gap-1">
              <ConnectionStatusDot state={state} pulse={false} size={7} />
              <Text
                textRole="footnote"
                className={cn(
                  "flex-1",
                  !reauthRequired &&
                    (blocked?.reason === "permission" || blocked?.reason === "authentication")
                    ? "text-danger-foreground"
                    : "text-foreground-muted",
                )}
              >
                {status}
                {!official && accountSubject ? ` · ${accountSubject}` : ""}
              </Text>
            </View>
          </View>
        }
        accessory={
          <View className="flex-row items-center gap-2">
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={switchLabel}
              accessibilityState={{ checked: instance.enabled, disabled: busy }}
              disabled={busy}
              onPress={() => setEnabled(!instance.enabled)}
              className="min-h-[44px] justify-center android:min-h-[48px]"
            >
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <ThemedSwitch disabled={busy} value={instance.enabled} onValueChange={setEnabled} />
              </View>
            </Pressable>
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={menuLabel}
              title={instance.name}
              actions={actions}
              onPressAction={({ nativeEvent }) => {
                if (busy) return;
                switch (nativeEvent.event) {
                  case "details":
                    details();
                    break;
                  case "rename":
                    rename();
                    break;
                  case "refresh":
                    void run(() => runConnectCommand(connectManagement.refresh, instance.id));
                    break;
                  case "signout":
                    void run(() => runConnectCommand(connectManagement.signOut, instance.id));
                    break;
                  case "remove":
                    remove();
                    break;
                }
              }}
            >
              <ControlPill icon="ellipsis" accessibilityLabel={menuLabel} disabled={busy} />
            </Menu>
          </View>
        }
      />
      {shareHost && !emptyDirectory ? (
        <View className="ml-4 border-t border-border-subtle">
          <ListRow icon="square.and.arrow.up" label={gt`Share host`} onPress={openShareHost} />
        </View>
      ) : null}
      {instance.enabled && instance.error && !instance.loginPending && !reauthRequired ? (
        <Text textRole="footnote" className="px-4 pb-3 text-danger-foreground">
          {instance.error.detail}
        </Text>
      ) : null}
      {official ? (
        hasCloudPublicConfig() && (instance.enabled || instance.account) ? (
          <ListRow
            icon="person.crop.circle"
            label={
              instance.account ? gt`Manage account` : gt`Sign in to ${{ product: "T3 Connect" }}`
            }
            onPress={() => navigation.navigate("SettingsAuth")}
          />
        ) : null
      ) : instance.loginPending ? (
        <View className="px-4 pb-3">
          <Button
            fullWidth
            label={gt`Cancel sign-in`}
            onPress={() => void run(() => cancelConnectSignIn(instance.id))}
          />
        </View>
      ) : instance.enabled && (instance.reauthRequired || !instance.account || instance.error) ? (
        <View className="px-4 pb-3">
          <Button
            fullWidth
            tone="primary"
            label={gt`Sign in`}
            loading={activeSignInInstanceId === instance.id}
            disabled={busy || activeSignInInstanceId !== null}
            onPress={() => void run(() => signInConnect(instance))}
          />
        </View>
      ) : null}
      {!official && instance.reauthRequired && (instance.pendingSelections?.length ?? 0) > 0 ? (
        <View className="ml-4 border-t border-border-subtle">
          {instance.pendingSelections?.map((selection) => (
            <ListRowLayout
              key={`${selection.source.bindingId}:${selection.environmentId}`}
              icon="server.rack"
              label={selection.label}
              description={selection.enabled ? gt`Reconnects after sign-in` : gt`Paused`}
            />
          ))}
        </View>
      ) : null}
      {environmentId && instance.account && instance.listed && environments.length === 0 ? (
        <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
          {gt`This host is not available to the signed-in account.`}
        </Text>
      ) : null}
      {!official &&
      !environmentId &&
      instance.enabled &&
      instance.account &&
      instance.listed &&
      !instance.refreshing &&
      !instance.error &&
      environments.length === 0 ? (
        <View className="gap-2 px-4 pb-3">
          <Text textRole="footnote" className="text-foreground-muted">
            {instance.scopes?.includes("environments:connect")
              ? gt`No shared hosts yet. In Kode on your computer, open Sharing & access to share a host.`
              : gt`This account is signed in, but this service does not provide environment access.`}
          </Text>
          {shareHost ? (
            <Button fullWidth tone="secondary" label={gt`Share host`} onPress={openShareHost} />
          ) : null}
        </View>
      ) : null}
      {!official && environments.length > 0 ? (
        <View className="ml-4 border-t border-border-subtle">
          {environments.map((record) => {
            const availability =
              record.availability === "online"
                ? gt`Online`
                : record.availability === "checking"
                  ? gt`Checking`
                  : gt`Unavailable`;
            return (
              <ListRowLayout
                key={record.environmentId}
                icon="server.rack"
                label={record.label}
                description={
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
                          : availability
                }
                meta={
                  record.savedConnection ? (
                    <Text textRole="footnote" className="text-foreground-muted">
                      {gt`Saved on this device: ${{ connection: connectionRouteLabelText(record.savedConnection, resolve) }}`}
                    </Text>
                  ) : undefined
                }
                accessory={
                  !record.selected && !record.conflict && !record.local ? (
                    <Button
                      label={gt`Use this connection`}
                      disabled={busy || record.availability !== "online"}
                      onPress={() =>
                        void run(() =>
                          runConnectCommand(connectManagement.select, {
                            providerId: "kode-connect",
                            instanceId: instance.id,
                            environmentId: record.environmentId,
                          }),
                        )
                      }
                    />
                  ) : record.conflict === "unverified-legacy-identity" && record.savedConnection ? (
                    <Button
                      label={gt`Environment`}
                      onPress={() =>
                        navigation.navigate("SettingsEnvironmentDetail", {
                          environmentId: record.environmentId,
                        })
                      }
                    />
                  ) : undefined
                }
              />
            );
          })}
        </View>
      ) : null}
      {removingSheet && matchedBinding !== null && candidateHost !== null ? (
        <RemoveServiceSheet
          host={candidateHost}
          binding={matchedBinding}
          busy={busy}
          onClose={() => {
            if (!busy) setRemovingSheet(false);
          }}
          onConfirm={confirmRemove}
        />
      ) : null}
    </View>
  );
}

export function ConnectManagement({ kodeOnly = false }: { readonly kodeOnly?: boolean }) {
  const gt = useGT();
  const navigation = useNavigation();
  const instances = useAtomValue(connectManagement.instances);
  const available = useAtomValue(connectManagement.managementAvailable);
  const primaryHost = useAtomValue(primaryHostAtom);
  const hostReference = useAtomValue(connectHostReferenceAtom);
  const setHostReference = useAtomSet(connectHostReferenceAtom);
  const visibleInstances = instances.filter((instance) =>
    hostReference
      ? instance.providerId === "kode-connect" && instance.serviceId === hostReference.origin
      : !kodeOnly || instance.providerId === "kode-connect",
  );
  const openAdd = (initialAddress = "") =>
    navigation.dispatch(StackActions.push("SettingsConnectServiceNew", { initialAddress }));

  return (
    <SettingsSection
      footer={
        available && visibleInstances.length === 0 && !hostReference
          ? gt`Add a Connect service to discover and use your own environments. Independent pairing does not require Connect.`
          : undefined
      }
    >
      {hostReference ? (
        <>
          <ListRowLayout
            icon="qrcode.viewfinder"
            label={gt`Host reference`}
            description={gt`Sign in to this service to find the host. Scanning a reference does not grant access.`}
          />
          <View className="ml-4 border-t border-border-subtle">
            <ListRow label={gt`Show all services`} onPress={() => setHostReference(null)} />
          </View>
        </>
      ) : null}
      {visibleInstances.map((instance, index) => (
        <View
          key={instance.id}
          className={index > 0 || hostReference ? "border-t border-border-subtle" : undefined}
        >
          <ConnectActions
            instance={instance}
            environmentId={hostReference?.environmentId}
            primaryHost={primaryHost}
          />
        </View>
      ))}
      {!available ? (
        <ListRowLayout
          label={gt`Secure Connect storage unavailable`}
          description={gt`Independent pairing is still available. Unlock secure storage or update the app to add a Connect service.`}
        />
      ) : hostReference && visibleInstances.length > 0 ? null : (
        <View
          className={
            visibleInstances.length > 0 || hostReference
              ? "border-t border-border-subtle"
              : undefined
          }
        >
          {hostReference ? (
            <ListRow
              icon="plus"
              label={gt`Add this service first`}
              description={hostReference.origin}
              onPress={() => openAdd(hostReference.origin)}
            />
          ) : (
            <ListRow
              icon="plus"
              label={gt`Add private service`}
              description={gt`Scan or paste a private Connect service address or host reference.`}
              onPress={() => openAdd()}
            />
          )}
        </View>
      )}
    </SettingsSection>
  );
}
