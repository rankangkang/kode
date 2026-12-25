import { useGT } from "gt-react-native";
import type { MenuAction } from "@react-native-menu/menu";
import type { ConnectInstanceView, ConnectPendingSelection } from "@t3tools/client-runtime/connect";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { connectManagement } from "../../connection/connect";
import * as Dialog from "../../components/ui/Dialog";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsRow } from "./components/SettingsRow";

import { SettingsScreen } from "./components/SettingsScreen";
import { connectErrorMessage, runConnectCommand } from "../cloud/kodeConnectAuth";
import { useConnectRecoveryActions } from "../connection/ConnectRecoveryBanner";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { LocalEnvironmentList } from "../connection/LocalEnvironmentList";
import { splitEnvironmentSections } from "../connection/environmentSections";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  applyShowcaseLocalEnvironmentDisplayUrls,
  resolveShowcaseEnvironmentUpdateDisplayUrl,
  SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
} from "../showcase/showcaseEnvironmentRows";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onSetEnvironmentPinned,
    onUpdateEnvironment,
  } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentSections = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });
  const localEnvironments = SHOWCASE_ENABLED
    ? applyShowcaseLocalEnvironmentDisplayUrls(environmentSections.localEnvironments)
    : environmentSections.localEnvironments;
  const connectedCloudEnvironments = SHOWCASE_ENABLED
    ? SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS
    : environmentSections.connectedCloudEnvironments;
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const services = useAtomValue(connectManagement.instances);
  const connectActions = useConnectRecoveryActions();
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const dormantSelections = services.flatMap((instance) => {
    if (instance.reauthRequired !== true) return [];
    return (instance.pendingSelections ?? []).map((selection) => ({
      key: `${instance.id}:${selection.source.instanceId}:${selection.source.bindingId}:${selection.environmentId}`,
      instance,
      selection,
    }));
  });
  const saved = SHOWCASE_ENABLED
    ? [...localEnvironments, ...connectedCloudEnvironments]
    : connectedEnvironments;
  const pinnedEnvironments = saved.filter((environment) => environment.isPinned);
  const unpinnedEnvironments = saved.filter((environment) => !environment.isPinned);
  const hasLiveEnvironments = pinnedEnvironments.length > 0 || unpinnedEnvironments.length > 0;
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayEnvironments = useAtomCommand(
    relayEnvironmentDiscovery.refresh,
    "relay environment refresh",
  );
  const [isRefreshingCloud, setIsRefreshingCloud] = useState(false);
  const cloudRefreshPendingRef = useRef(false);
  async function refreshCloudEnvironments() {
    if (!relaySession || cloudRefreshPendingRef.current) return;
    cloudRefreshPendingRef.current = true;
    setIsRefreshingCloud(true);
    await refreshRelayEnvironments();
    cloudRefreshPendingRef.current = false;
    setIsRefreshingCloud(false);
  }

  const openEnvironment = (environmentId: EnvironmentId) => {
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });
  };
  const handleUpdateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly displayUrl: string },
  ) => {
    if (!SHOWCASE_ENABLED) return onUpdateEnvironment(environmentId, updates);
    const actualEnvironment = environmentSections.localEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    const presentedEnvironment = localEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    return onUpdateEnvironment(environmentId, {
      ...updates,
      displayUrl:
        actualEnvironment && presentedEnvironment
          ? resolveShowcaseEnvironmentUpdateDisplayUrl({
              actualDisplayUrl: actualEnvironment.displayUrl,
              presentedDisplayUrl: presentedEnvironment.displayUrl,
              submittedDisplayUrl: updates.displayUrl,
            })
          : updates.displayUrl,
    });
  };
  const removeDormantSelection = (entry: (typeof dormantSelections)[number]) => {
    if (removingKey !== null) return;
    Dialog.confirm({
      title: gt`Remove environment?`,
      message: gt`Remove ${{ environment: entry.selection.label }} from this device?`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        if (removingKey !== null) return;
        setRemovingKey(entry.key);
        void runConnectCommand(connectManagement.removeSelection, {
          environmentId: entry.selection.environmentId,
          source: entry.selection.source,
        })
          .catch((error) => {
            Dialog.alert(
              gt`Could not remove environment`,
              connectErrorMessage(error, gt`Check the service and try again.`),
            );
          })
          .finally(() => setRemovingKey(null));
      },
    });
  };

  return (
    <SettingsScreen
      title={gt`Environments`}
      refresh={
        relaySession
          ? {
              accessibilityLabel: gt`Refresh cloud environments`,
              disabled: isRefreshingCloud,
              onPress: () => void refreshCloudEnvironments(),
            }
          : undefined
      }
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          tintColor: headerIconColor,
          onPress: () => navigation.navigate("SettingsEnvironmentNew"),
        },
      ]}
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
        refreshControl={
          relaySession ? (
            <RefreshControl
              refreshing={isRefreshingCloud}
              onRefresh={() => void refreshCloudEnvironments()}
            />
          ) : undefined
        }
      >
        {pinnedEnvironments.length > 0 ? (
          <LocalEnvironmentList
            title={gt({ context: "section heading for pinned environments" })`Pinned`}
            environments={pinnedEnvironments}
            expandedId={null}
            onToggle={openEnvironment}
            opensDetails
            onReconnect={onReconnectEnvironment}
            onRemove={onRemoveEnvironmentPress}
            onSetEnabled={onSetEnvironmentEnabled}
            onSetPinned={onSetEnvironmentPinned}
            onUpdate={handleUpdateEnvironment}
          />
        ) : null}
        {unpinnedEnvironments.length > 0 ||
        (!hasLiveEnvironments && dormantSelections.length === 0) ? (
          <LocalEnvironmentList
            title={
              pinnedEnvironments.length > 0
                ? gt({ context: "section heading for unpinned environments" })`Other environments`
                : gt`My environments`
            }
            environments={unpinnedEnvironments}
            expandedId={null}
            onToggle={openEnvironment}
            opensDetails
            onReconnect={onReconnectEnvironment}
            onRemove={onRemoveEnvironmentPress}
            onSetEnabled={onSetEnvironmentEnabled}
            onSetPinned={onSetEnvironmentPinned}
            onUpdate={handleUpdateEnvironment}
          />
        ) : null}
        {dormantSelections.length > 0 ? (
          <SettingsSection title={gt`Sign in required`}>
            {dormantSelections.map((entry, index) => (
              <View
                key={entry.key}
                className={index > 0 ? "border-t border-border-subtle" : undefined}
              >
                <ConnectDormantHostRow
                  instance={entry.instance}
                  selection={entry.selection}
                  activeSignInInstanceId={connectActions.activeSignInInstanceId}
                  removing={removingKey === entry.key}
                  onSignIn={(instance) => void connectActions.signIn(instance)}
                  onRemove={() => removeDormantSelection(entry)}
                />
              </View>
            ))}
          </SettingsSection>
        ) : null}
        <SettingsSection title={gt`Advanced`}>
          <SettingsRow
            icon="arrow.triangle.branch"
            label={gt`Pull request routing`}
            disabled={connectedEnvironments.length === 0}
            onPress={() => navigation.navigate("SettingsPullRequestRouting")}
          />
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}

function ConnectDormantHostRow(props: {
  readonly instance: ConnectInstanceView;
  readonly selection: ConnectPendingSelection;
  readonly activeSignInInstanceId: string | null;
  readonly removing?: boolean;
  readonly onSignIn: (instance: ConnectInstanceView) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const busy = props.activeSignInInstanceId !== null || props.removing === true;
  const actions: MenuAction[] = [
    {
      id: "remove",
      title: gt`Remove`,
      image: "trash",
      attributes: { destructive: true },
    },
  ];
  const menuLabel = gt`More actions for ${{ label: props.selection.label }}`;
  return (
    <View className="bg-grouped-card">
      <ListRowLayout
        icon="server.rack"
        label={props.selection.label}
        meta={
          <View className="flex-row items-center gap-1">
            <ConnectionStatusDot state="connecting" pulse={false} size={7} />
            <Text textRole="footnote" numberOfLines={1} className="flex-1 text-foreground-muted">
              {props.instance.name}
            </Text>
          </View>
        }
        accessory={
          <View className="flex-row items-center gap-2">
            <Button
              label={gt`Sign in`}
              size="compact"
              tone="primary"
              loading={props.activeSignInInstanceId === props.instance.id}
              disabled={busy}
              onPress={() => props.onSignIn(props.instance)}
            />
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={menuLabel}
              title={props.selection.label}
              actions={actions}
              onPressAction={({ nativeEvent }) => {
                if (busy) return;
                if (nativeEvent.event === "remove") props.onRemove();
              }}
            >
              <ControlPill icon="ellipsis" accessibilityLabel={menuLabel} disabled={busy} />
            </Menu>
          </View>
        }
      />
    </View>
  );
}
