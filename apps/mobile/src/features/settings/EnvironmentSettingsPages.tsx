import type { ReactNode } from "react";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { CloudEnvironmentRows } from "../connection/CloudEnvironmentRows";
import { PullRequestRoutingSettings } from "../connection/PullRequestRoutingSettings";
import { SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS } from "../showcase/showcaseEnvironmentRows";
import { SettingsScreen } from "./components/SettingsScreen";
import { ConnectManagement } from "./ConnectManagement";

function SettingsPage({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {children}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export function SettingsConnectServicesScreen() {
  const gt = useGT();
  const { onSetEnvironmentEnabled, onRemoveEnvironmentPress } = useRemoteConnections();
  return (
    <SettingsPage title={gt("Connect services")}>
      <ConnectManagement />
      <CloudEnvironmentRows
        connectedCloudEnvironments={[]}
        onSetEnvironmentEnabled={onSetEnvironmentEnabled}
        onRemoveEnvironment={onRemoveEnvironmentPress}
        {...(process.env.EXPO_PUBLIC_SHOWCASE === "1"
          ? {
              showcaseAvailableEnvironments: SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
              showcaseSignedIn: true,
            }
          : {})}
      />
    </SettingsPage>
  );
}

export function SettingsPullRequestRoutingScreen() {
  const gt = useGT();
  return (
    <SettingsPage title={gt("Pull request routing")}>
      <PullRequestRoutingSettings standalone />
    </SettingsPage>
  );
}
