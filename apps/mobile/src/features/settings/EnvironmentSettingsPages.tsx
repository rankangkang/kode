import type { StaticScreenProps } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { connectManagement } from "../../connection/connect";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { CloudEnvironmentRows } from "../connection/CloudEnvironmentRows";
import { PullRequestRoutingSettings } from "../connection/PullRequestRoutingSettings";
import { splitEnvironmentSections } from "../connection/environmentSections";
import { SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS } from "../showcase/showcaseEnvironmentRows";
import { SettingsScreen } from "./components/SettingsScreen";
import { ConnectManagement } from "./ConnectManagement";
import { connectHostReferenceAtom } from "./connectReferenceSelection";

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

export function SettingsConnectServicesScreen({
  route,
}: StaticScreenProps<{ readonly kodeOnly?: boolean } | undefined>) {
  const kodeOnly = route.params?.kodeOnly === true;
  const gt = useGT();
  const officialEnabled = AsyncResult.getOrElse(
    useAtomValue(connectManagement.officialEnabled),
    () => true,
  );
  const hostReference = useAtomValue(connectHostReferenceAtom);
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });
  return (
    <SettingsPage title={kodeOnly ? gt`Kode Connect` : gt`Connect services`}>
      <ConnectManagement kodeOnly={kodeOnly} />
      {!kodeOnly && officialEnabled && !hostReference ? (
        <CloudEnvironmentRows
          connectedCloudEnvironments={connectedCloudEnvironments}
          onSetEnvironmentEnabled={onSetEnvironmentEnabled}
          onRemoveEnvironment={onRemoveEnvironmentPress}
          {...(process.env.EXPO_PUBLIC_SHOWCASE === "1"
            ? {
                showcaseAvailableEnvironments: SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
                showcaseSignedIn: true,
              }
            : {})}
        />
      ) : null}
    </SettingsPage>
  );
}

export function SettingsPullRequestRoutingScreen() {
  const gt = useGT();
  return (
    <SettingsPage title={gt`Pull request routing`}>
      <PullRequestRoutingSettings standalone />
    </SettingsPage>
  );
}
