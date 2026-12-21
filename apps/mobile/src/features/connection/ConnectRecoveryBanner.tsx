import { useAtomValue } from "@effect/atom-react";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import {
  deriveConnectRecoveryState,
  type ConnectReauthRecoveryInstance,
  type ConnectRecoveryState,
} from "@t3tools/client-runtime/state/connect";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { connectManagement } from "../../connection/connect";
import { cn } from "../../lib/cn";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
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

export function connectRecoveryFillsEmptyWorkspace(input: {
  readonly recovery: ConnectRecoveryState;
  readonly hasConnections: boolean;
  readonly hasReadyEnvironment: boolean;
  readonly hasConnectingEnvironment: boolean;
  readonly hasThreads?: boolean;
}): boolean {
  if (input.hasThreads === true) return false;
  if (input.hasReadyEnvironment || input.hasConnectingEnvironment) return false;
  if (input.recovery.status === "reauth-required" || input.recovery.status === "select-host") {
    return true;
  }
  return input.recovery.status === "loading" && !input.hasConnections;
}

interface RecoveryCopy {
  readonly title: string;
  readonly detail: string;
  readonly compactDetail: string;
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
    const compactDetail = hosts.length > 0 ? `${hosts} · ${services}` : services;
    return {
      title: gt`Sign in required`,
      detail,
      compactDetail,
      ...(single ? { directSignIn: single } : {}),
    };
  }
  if (recovery.status === "select-host") {
    return {
      title: gt`Choose an environment`,
      detail: gt`Choose an online host from your Connect services.`,
      compactDetail: gt`Choose an online host from your Connect services.`,
    };
  }
  return null;
}

function RecoveryEmptyActions(props: {
  readonly recovery: ConnectRecoveryState;
  readonly copy: RecoveryCopy;
  readonly activeSignInInstanceId: string | null;
  readonly onSignIn: (instance: ConnectInstanceView) => void;
  readonly onManageConnections: () => void;
  readonly align: "center" | "start";
}) {
  const gt = useGT();
  const alignment = props.align === "center" ? "items-center" : "items-start";
  if (props.copy.directSignIn) {
    const instance = props.copy.directSignIn.instance;
    return (
      <View className={cn("gap-1.5", alignment)}>
        <View>
          <Button
            tone="primary"
            label={gt`Sign in`}
            loading={props.activeSignInInstanceId === instance.id}
            disabled={props.activeSignInInstanceId !== null}
            onPress={() => props.onSignIn(instance)}
          />
        </View>
        <View>
          <Button
            tone="text"
            size="compact"
            label={gt`Manage connections`}
            onPress={props.onManageConnections}
          />
        </View>
      </View>
    );
  }
  return (
    <View className={alignment}>
      <View>
        <Button
          tone="primary"
          label={props.recovery.status === "select-host" ? gt`Choose an environment` : gt`Sign in`}
          onPress={props.onManageConnections}
        />
      </View>
    </View>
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
  const gt = useGT();
  const copy = useConnectRecoveryCopy(props.recovery, props.instances);
  if (!copy || props.recovery.status !== "reauth-required") return null;
  const directInstance = copy.directSignIn?.instance;
  return (
    <View
      accessibilityRole="alert"
      className="flex-row items-center gap-3 rounded-[20px] border border-border-subtle bg-grouped-card px-3.5 py-2.5"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${copy.title}, ${copy.compactDetail}`}
        accessibilityHint={gt`Manage connections`}
        className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-70"
        onPress={props.onManageConnections}
      >
        <ConnectionStatusDot state="connecting" pulse={false} size={8} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" numberOfLines={1} className="font-t3-semibold text-foreground">
            {copy.title}
          </Text>
          <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
            {copy.compactDetail}
          </Text>
        </View>
      </Pressable>
      <Button
        tone="primary"
        size="compact"
        label={gt`Sign in`}
        loading={directInstance !== undefined && props.activeSignInInstanceId === directInstance.id}
        disabled={directInstance !== undefined && props.activeSignInInstanceId !== null}
        onPress={() => {
          if (directInstance) props.onSignIn(directInstance);
          else props.onManageConnections();
        }}
      />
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
  if (props.variant !== "card") {
    return (
      <View className="items-center px-8 py-8">
        <SymbolView
          name="cloud"
          size={34}
          tintColorClassName="accent-icon-subtle"
          type="hierarchical"
        />
        <Text textRole="title" className="mt-3 text-center font-t3-bold text-foreground">
          {copy.title}
        </Text>
        <Text
          textRole="body"
          className="mt-2 text-center font-sans leading-normal text-foreground-muted"
        >
          {copy.detail}
        </Text>
        <View className="mt-5">
          <RecoveryEmptyActions
            recovery={props.recovery}
            copy={copy}
            activeSignInInstanceId={props.activeSignInInstanceId}
            onSignIn={props.onSignIn}
            onManageConnections={props.onManageConnections}
            align="center"
          />
        </View>
      </View>
    );
  }
  return (
    <EmptyState
      variant="card"
      title={copy.title}
      detail={copy.detail}
      action={
        <RecoveryEmptyActions
          recovery={props.recovery}
          copy={copy}
          activeSignInInstanceId={props.activeSignInInstanceId}
          onSignIn={props.onSignIn}
          onManageConnections={props.onManageConnections}
          align="start"
        />
      }
    />
  );
}
