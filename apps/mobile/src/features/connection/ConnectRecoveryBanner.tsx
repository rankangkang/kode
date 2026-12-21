import { useAtomValue } from "@effect/atom-react";
import type { ConnectInstanceView, ConnectPendingSelection } from "@t3tools/client-runtime/connect";
import {
  deriveConnectRecoveryState,
  type ConnectReauthRecoveryInstance,
  type ConnectRecoveryState,
} from "@t3tools/client-runtime/state/connect";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { connectManagement } from "../../connection/connect";
import { cn } from "../../lib/cn";
import {
  connectErrorMessage,
  signInConnect,
  useActiveConnectSignInInstanceId,
} from "../cloud/kodeConnectAuth";
import { openSettings } from "../settings/settings-navigation";

interface ConnectRecoveryActions {
  readonly activeSignInInstanceId: string | null;
  readonly signIn: (instance: ConnectInstanceView) => Promise<void>;
  readonly openConnectServices: () => void;
}

export function useConnectRecoveryActions(): ConnectRecoveryActions {
  const gt = useGT();
  const navigation = useNavigation();
  const activeSignInInstanceId = useActiveConnectSignInInstanceId();
  const signIn = async (instance: ConnectInstanceView) => {
    if (activeSignInInstanceId !== null) return;
    try {
      await signInConnect(instance);
    } catch (error) {
      Dialog.alert(
        gt`Connect sign-in failed`,
        connectErrorMessage(error, gt`Check the service and sign in again.`),
      );
    }
  };
  return {
    activeSignInInstanceId,
    signIn,
    openConnectServices: () => openSettings(navigation, "SettingsConnectServices"),
  };
}

export function useConnectRecovery(hasActiveEnvironment: boolean) {
  const instances = useAtomValue(connectManagement.instances);
  const isConnectReady = useAtomValue(connectManagement.isReady);
  const actions = useConnectRecoveryActions();
  return {
    instances,
    recovery: deriveConnectRecoveryState(instances, isConnectReady, { hasActiveEnvironment }),
    ...actions,
  };
}

interface RecoveryCopy {
  readonly title: string;
  readonly detail: string;
  readonly directSignIn?: {
    readonly instance: ConnectInstanceView;
    readonly summary: ConnectReauthRecoveryInstance;
  };
}

function useConnectRecoveryCopy(
  recovery: ConnectRecoveryState,
  instances: ReadonlyArray<ConnectInstanceView>,
): RecoveryCopy | null {
  const gt = useGT();
  if (recovery.status === "reauth-required") {
    const matching = recovery.instances.flatMap((summary) => {
      const instance = instances.find((candidate) => candidate.id === summary.instanceId);
      return instance ? [{ instance, summary }] : [];
    });
    const single = recovery.instances.length === 1 ? matching[0] : undefined;
    const services = recovery.instances.map((instance) => instance.name).join(", ");
    const hosts = recovery.instances.flatMap((instance) => instance.pendingHostLabels).join(", ");
    const detail = single
      ? single.summary.pendingHostLabels.length > 0
        ? gt`Sign in to ${{ service: single.summary.name }} to reconnect to ${{ hosts: single.summary.pendingHostLabels.join(", ") }}.`
        : gt`Sign in to ${{ service: single.summary.name }} to restore your connection.`
      : hosts.length > 0
        ? gt`Sign in to ${{ services: services }} to reconnect to ${{ hosts: hosts }}.`
        : gt`Sign in to ${{ services: services }} to reconnect.`;
    return {
      title: gt`Sign in required`,
      detail,
      ...(single ? { directSignIn: single } : {}),
    };
  }
  if (recovery.status === "select-host") {
    return {
      title: gt`Choose an environment`,
      detail: gt`Choose an online host from your Connect services.`,
    };
  }
  return null;
}

function RecoveryButtons(props: {
  readonly recovery: ConnectRecoveryState;
  readonly copy: RecoveryCopy;
  readonly activeSignInInstanceId: string | null;
  readonly onSignIn: (instance: ConnectInstanceView) => void;
  readonly onManageConnections: () => void;
  readonly size?: "default" | "compact";
}) {
  const gt = useGT();
  if (props.copy.directSignIn) {
    const instance = props.copy.directSignIn.instance;
    return (
      <>
        <Button
          tone="primary"
          size={props.size}
          label={gt`Sign in`}
          loading={props.activeSignInInstanceId === instance.id}
          disabled={props.activeSignInInstanceId !== null}
          onPress={() => props.onSignIn(instance)}
        />
        <Button
          tone="secondary"
          size={props.size}
          label={gt`Manage connections`}
          onPress={props.onManageConnections}
        />
      </>
    );
  }
  return (
    <Button
      tone="primary"
      size={props.size}
      label={props.recovery.status === "select-host" ? gt`Choose an environment` : gt`Sign in`}
      onPress={props.onManageConnections}
    />
  );
}

interface ConnectRecoveryProps {
  readonly recovery: ConnectRecoveryState;
  readonly instances: ReadonlyArray<ConnectInstanceView>;
  readonly activeSignInInstanceId: string | null;
  readonly onSignIn: (instance: ConnectInstanceView) => void;
  readonly onManageConnections: () => void;
}

export function ConnectRecoveryBanner(props: ConnectRecoveryProps) {
  const copy = useConnectRecoveryCopy(props.recovery, props.instances);
  if (!copy || props.recovery.status !== "reauth-required") return null;
  return (
    <View
      accessibilityRole="alert"
      className="gap-2.5 rounded-2xl border border-warning-border bg-warning p-3"
    >
      <View className="flex-row items-start gap-2.5">
        <View className="pt-0.5">
          <SymbolView
            name="exclamationmark.triangle"
            size={17}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text textRole="body" className="font-t3-bold text-warning-foreground">
            {copy.title}
          </Text>
          <Text textRole="footnote" className="leading-normal text-warning-foreground">
            {copy.detail}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2 pl-7">
        <RecoveryButtons
          recovery={props.recovery}
          copy={copy}
          activeSignInInstanceId={props.activeSignInInstanceId}
          onSignIn={props.onSignIn}
          onManageConnections={props.onManageConnections}
          size="compact"
        />
      </View>
    </View>
  );
}

export function ConnectRecoveryEmptyState(
  props: ConnectRecoveryProps & { readonly variant?: "card" | "plain" },
) {
  const gt = useGT();
  const copy = useConnectRecoveryCopy(props.recovery, props.instances);
  if (props.recovery.status === "loading") {
    return (
      <EmptyState
        variant={props.variant}
        title={gt`Loading environments`}
        detail={gt`Checking saved environments on this device.`}
        action={<AppActivityIndicator colorClassName="accent-icon-muted" />}
      />
    );
  }
  if (!copy) return null;
  return (
    <EmptyState
      variant={props.variant}
      title={copy.title}
      detail={copy.detail}
      action={
        <View
          className={cn(
            "flex-row flex-wrap gap-2",
            props.variant === "card" ? "justify-start" : "justify-center",
          )}
        >
          <RecoveryButtons
            recovery={props.recovery}
            copy={copy}
            activeSignInInstanceId={props.activeSignInInstanceId}
            onSignIn={props.onSignIn}
            onManageConnections={props.onManageConnections}
          />
        </View>
      }
    />
  );
}

export function ConnectDormantHostRow(props: {
  readonly instance: ConnectInstanceView;
  readonly selection: ConnectPendingSelection;
  readonly activeSignInInstanceId: string | null;
  readonly removing?: boolean;
  readonly onSignIn: (instance: ConnectInstanceView) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const busy = props.activeSignInInstanceId !== null || props.removing === true;
  return (
    <View className="bg-grouped-card">
      <ListRowLayout
        icon="server.rack"
        label={props.selection.label}
        description={gt`Sign in required · ${{ service: props.instance.name }}`}
      />
      <View className="flex-row items-center justify-end gap-2 px-4 pb-3">
        <Button
          label={gt`Remove`}
          size="compact"
          tone="secondary"
          disabled={busy}
          loading={props.removing === true}
          onPress={props.onRemove}
        />
        <Button
          label={gt`Sign in`}
          size="compact"
          tone="primary"
          loading={props.activeSignInInstanceId === props.instance.id}
          disabled={busy}
          onPress={() => props.onSignIn(props.instance)}
        />
      </View>
    </View>
  );
}
