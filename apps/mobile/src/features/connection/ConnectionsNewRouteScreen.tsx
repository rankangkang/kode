import { DEFAULT_BACKEND_PORT } from "@t3tools/shared/backendPort";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useMessages, T, useGT } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAuth } from "@clerk/expo";
import { useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { connectManagement } from "../../connection/connect";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { AppText as Text, AppTextInput, type AppTextInputProps } from "../../components/ui/AppText";
import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";
import { ConnectionQrScanCard } from "./ConnectionQrScanCard";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { connectErrorMessage, runConnectCommand } from "../cloud/kodeConnectAuth";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import { useConnectRecoveryActions } from "./ConnectRecoveryBanner";
import {
  autoConnectReport,
  devAutoConnectAttemptAtom,
  pairingLinksAllowed,
} from "./devAutoConnect";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { splitEnvironmentSections } from "./environmentSections";
import { leaveSettingsPage, openSettings } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { openAccount } from "../layout/account-presentation";
import { parseKodeConnectReference } from "@t3tools/contracts/kode-connect";

type ConnectionsNewRouteParams = {
  readonly mode?: string;
  readonly pairingUrl?: string;
  readonly autoConnect?: string;
  readonly routeFor?: EnvironmentId;
  /** A linked machine this app chose to pair with; its details come from app state, never the link. */
  readonly linked?: string;
};

export function ConnectionsNewRouteScreen({
  route,
}: StaticScreenProps<ConnectionsNewRouteParams | undefined>) {
  const params = route.params ?? {};
  // Store builds ignore the prefill so a link can never supply an attacker-chosen host and token.
  const routePairingUrl = pairingLinksAllowed() ? (params.pairingUrl?.trim() ?? "") : "";
  const known = useAtomValue(linkedEnvironmentPrefillAtom);
  const linked = known !== null && known.environmentId === params.linked ? known : null;
  const Form = hasCloudPublicConfig() && params.mode !== "direct" ? CloudPairingForm : PairingForm;
  // A new prefill link replaces whatever the form held.
  return (
    <Form
      key={`${routePairingUrl}:${linked?.environmentId ?? ""}`}
      routePairingUrl={routePairingUrl}
      routeFor={params.routeFor ?? linked?.environmentId}
      linked={linked}
    />
  );
}

type PairingFormProps = {
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linked: { readonly label: string; readonly host: string | null } | null;
};

function CloudPairingForm(props: PairingFormProps) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  return (
    <PairingForm
      {...props}
      account={isSignedIn ? "signed-in" : isLoaded ? "signed-out" : "loading"}
    />
  );
}

function PairingForm({
  routePairingUrl,
  routeFor,
  linked,
  account,
}: PairingFormProps & { readonly account?: "loading" | "signed-in" | "signed-out" }) {
  const m = useMessages();
  const gt = useGT();
  const officialEnabled = AsyncResult.getOrElse(
    useAtomValue(connectManagement.officialEnabled),
    () => true,
  );
  const { connectionPairingUrl, onChangeConnectionPairingUrl, onConnectPress } =
    useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [initialPairing] = useState(() => parsePairingUrl(routePairingUrl || connectionPairingUrl));
  const [hostInput, setHostInput] = useState(linked?.host ?? initialPairing.host);
  const [codeInput, setCodeInput] = useState(initialPairing.code);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // The user's own edit or submit dismisses the dev auto-connect report.
  const [ownAttempt, setOwnAttempt] = useState(false);
  const autoConnect = autoConnectReport(
    useAtomValue(devAutoConnectAttemptAtom),
    routePairingUrl,
    ownAttempt,
  );
  const connecting = isSubmitting || autoConnect.connecting;
  const pairingConnectionError = submitError ?? autoConnect.error;
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const screenFocused = useIsFocused();
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records unmount so a pairing that settles after this form is gone does not update or navigate
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [scannerLocked, setScannerLocked] = useState(false);
  const showSignIn = account === "signed-out" || account === "loading";
  const signInFirst = showSignIn && !routeFor && !routePairingUrl;
  // Wait for a tap when sign-in comes first, and park the camera after a good scan.
  const [scannerPaused, setScannerPaused] = useState(signInFirst);
  const cameraActive = cameraPermission?.granted === true && screenFocused && !scannerPaused;

  const headerIconColor = useUniwindTheme()["--color-icon"];

  const connectDisabled = connecting || hostInput.trim().length === 0;
  const openConnectServices = () => openSettings(navigation, "SettingsConnectServices");
  const showConnectReferenceNotice = (value: string) => {
    const reference = parseKodeConnectReference(value);
    if (!reference || reference.kind === "address") return false;
    Dialog.alert(
      gt`Connect reference`,
      gt`Review this reference in Connect services. It is not a pairing code.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Open Connect settings`,
          onPress: () =>
            openSettings(navigation, "SettingsConnectServiceNew", { initialAddress: value.trim() }),
        },
      ],
    );
    return true;
  };

  const clearError = () => {
    setSubmitError(null);
    setOwnAttempt(true);
  };

  const handleHostChange = (value: string) => {
    const pairing = parsePairingUrl(value);
    if (pairing.code) {
      setHostInput(pairing.host);
      setCodeInput(pairing.code);
    } else {
      setHostInput(value);
    }
    clearError();
  };

  const handleCodeChange = (value: string) => {
    setCodeInput(value);
    clearError();
  };

  const handleScanPress = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      setScannerPaused(false);
      return;
    }
    if (permission.canAskAgain) return;
    Dialog.alert(
      gt`Camera access needed`,
      gt`Camera access was denied for this app. Open Settings to enable it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const handleQrScan = ({ data }: { readonly data: string }) => {
    if (scannerLocked) {
      return;
    }

    setScannerLocked(true);

    try {
      const pairingUrl = extractPairingUrlFromQrPayload(data);
      if (showConnectReferenceNotice(pairingUrl)) {
        setScannerPaused(true);
        setScannerLocked(false);
        return;
      }
      const { host, code } = parsePairingUrl(pairingUrl);
      setHostInput(host);
      setCodeInput(code);
      onChangeConnectionPairingUrl(pairingUrl);
      setScannerPaused(true);
      setScannerLocked(false);
    } catch (error) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Dialog.alert(
        gt`Invalid QR code`,
        error instanceof Error
          ? (errorDisplayMessage(error, m) ?? error.message)
          : gt`Scanned QR code was not recognized.`,
      );
      setTimeout(() => {
        setScannerLocked(false);
      }, 600);
    }
  };

  const handleSubmit = async () => {
    if (showConnectReferenceNotice(hostInput)) return;
    const pairingUrl = buildPairingUrl(hostInput, codeInput);
    setOwnAttempt(true);
    setSubmitError(null);
    setIsSubmitting(true);
    onChangeConnectionPairingUrl(pairingUrl);
    const outcome = await onConnectPress(pairingUrl, routeFor);
    if (!mountedRef.current) return;
    setIsSubmitting(false);
    setSubmitError(outcome.error);
    if (!navigation.isFocused()) return;
    void Haptics.notificationAsync(
      outcome.ok
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Error,
    );
    if (outcome.ok) {
      // Replacing with Home would nest it inside any sheet below; return to the opener.
      if (!navigation.canGoBack()) {
        navigation.dispatch(StackActions.replace("Home"));
      } else {
        // Added from the Settings list, the new environment shows on Environments.
        leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
      }
    }
  };

  const signIn = showSignIn ? (
    <View className="gap-2">
      <Button
        fullWidth
        tone="primary"
        label={gt`Sign in to ${{ product: "T3 Connect" }}`}
        disabled={account === "loading"}
        onPress={openAccount}
      />
      <Text className="px-2 text-center text-sm leading-normal text-foreground-muted">
        {gt`Connect to all your computers automatically.`}
      </Text>
    </View>
  ) : null;

  return (
    <SettingsScreen
      title={linked ? gt`Connect to ${{ environment: linked.label }}` : gt`Add environment`}
      actions={[
        {
          accessibilityLabel: connecting
            ? gt({ context: "connection status" })`Connecting`
            : gt`Add environment`,
          loading: connecting,
          icon: "checkmark",
          tintColor: headerIconColor,
          disabled: connectDisabled,
          onPress: () => {
            void handleSubmit();
          },
        },
      ]}
    >
      <ScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: signInFirst ? 16 : 4,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View collapsable={false} className="gap-6.5">
          <ConnectServiceHostsSection />
          {signInFirst ? signIn : null}
          <ConnectionQrScanCard
            description={gt`Scan the code from ${{ command: "kode pair" }} or desktop Connections settings`}
            cameraActive={cameraActive}
            onScan={handleQrScan}
            onScanPress={() => void handleScanPress()}
          />

          <View collapsable={false} className="gap-2">
            <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
              {gt`Or enter the address and code`}
            </Text>
            <View
              collapsable={false}
              className={cn(
                "overflow-hidden rounded-[26px] border-continuous border bg-grouped-card",
                pairingConnectionError ? "border-danger-foreground" : "border-transparent",
              )}
            >
              <PairingInputRow
                label={gt`Address`}
                keyboardType="url"
                placeholder={`192.168.1.100:${DEFAULT_BACKEND_PORT}`}
                value={hostInput}
                onChangeText={handleHostChange}
              />
              <View className="ml-4 border-t border-border-subtle" />
              <PairingInputRow
                label={gt({ context: "pairing code field" })`Code`}
                placeholder={gt`Pairing code`}
                returnKeyType="go"
                value={codeInput}
                onChangeText={handleCodeChange}
                onSubmitEditing={() => {
                  if (!connectDisabled) void handleSubmit();
                }}
              />
            </View>
            <Text
              accessibilityLiveRegion="polite"
              className={cn(
                "px-4 text-sm leading-normal",
                pairingConnectionError ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {pairingConnectionError ??
                (linked
                  ? gt`Create a pairing code on ${{ environment: linked.label }}, in its Settings → Sharing & access or with \`t3 auth pairing create\`, and enter it here.`
                  : gt`For machines on your local network or tailnet. The machine keeps its own provider credentials.`)}
            </Text>
          </View>

          <ListRow
            label={gt`Connect services`}
            description={gt`Scan or paste a private Connect service address or host reference.`}
            onPress={openConnectServices}
          />
          {account === "signed-in" && officialEnabled ? <T3ConnectSection /> : null}
          {!signInFirst ? signIn : null}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

function ConnectServiceHostsSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const instances = useAtomValue(connectManagement.instances);
  const connectActions = useConnectRecoveryActions();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef(false);
  const availableHosts = instances.flatMap((instance) => {
    if (
      instance.providerId !== "kode-connect" ||
      !instance.enabled ||
      instance.reauthRequired ||
      !instance.account
    )
      return [];
    return instance.environments
      .filter(
        (record) =>
          !record.selected && !record.conflict && !record.local && record.availability === "online",
      )
      .map((record) => ({ instance, record }));
  });
  const reauthServices = instances.filter(
    (instance) =>
      instance.providerId === "kode-connect" &&
      instance.enabled &&
      instance.reauthRequired === true,
  );
  if (availableHosts.length === 0 && reauthServices.length === 0) return null;

  const selectHost = async (instanceId: string, environmentId: EnvironmentId) => {
    const key = `${instanceId}:${environmentId}`;
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyKey(key);
    let selected = false;
    try {
      await runConnectCommand(connectManagement.select, {
        providerId: "kode-connect",
        instanceId,
        environmentId,
      });
      selected = true;
    } catch (error) {
      Dialog.alert(
        gt`Could not use connection`,
        connectErrorMessage(error, gt`Check the service and try again.`),
      );
    }
    busyRef.current = false;
    setBusyKey(null);
    if (!selected || !navigation.isFocused()) return;
    if (!navigation.canGoBack()) {
      navigation.dispatch(StackActions.replace("Home"));
    } else {
      leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
    }
  };

  return (
    <View collapsable={false} className="gap-2">
      <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
        {gt`Available from Connect services`}
      </Text>
      <View
        collapsable={false}
        className="overflow-hidden rounded-[26px] border-continuous border border-transparent bg-grouped-card"
      >
        {availableHosts.map(({ instance, record }, index) => (
          <View
            key={`${instance.id}:${record.environmentId}`}
            className={index > 0 ? "border-t border-border-subtle" : undefined}
          >
            <ListRowLayout
              icon="server.rack"
              label={record.label}
              description={instance.name}
              accessory={
                <Button
                  label={gt`Use this connection`}
                  size="compact"
                  loading={busyKey === `${instance.id}:${record.environmentId}`}
                  disabled={busyKey !== null}
                  onPress={() => void selectHost(instance.id, record.environmentId)}
                />
              }
            />
          </View>
        ))}
        {reauthServices.map((instance, index) => (
          <View
            key={instance.id}
            className={
              availableHosts.length > 0 || index > 0 ? "border-t border-border-subtle" : undefined
            }
          >
            <ListRowLayout
              icon="cloud"
              label={instance.name}
              description={gt`Sign in required`}
              accessory={
                <Button
                  label={gt`Sign in`}
                  size="compact"
                  tone="primary"
                  loading={connectActions.activeSignInInstanceId === instance.id}
                  disabled={connectActions.activeSignInInstanceId !== null || busyKey !== null}
                  onPress={() => void connectActions.signIn(instance)}
                />
              }
            />
          </View>
        ))}
      </View>
    </View>
  );
}

function T3ConnectSection() {
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });

  return (
    <View collapsable={false} className="gap-2">
      <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
        <T>Or use the managed relay</T>
      </Text>
      <CloudEnvironmentRows
        connectedCloudEnvironments={connectedCloudEnvironments}
        onSetEnvironmentEnabled={onSetEnvironmentEnabled}
        onRemoveEnvironment={onRemoveEnvironmentPress}
        showHeader={false}
      />
    </View>
  );
}

function PairingInputRow({
  label,
  ...inputProps
}: Omit<AppTextInputProps, "accessibilityLabel" | "className"> & {
  readonly label: string;
}) {
  return (
    <View collapsable={false} className="min-h-[48px] flex-row items-center gap-3 px-4">
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="w-20 text-base leading-[23px] text-foreground-muted"
      >
        {label}
      </Text>
      <AppTextInput
        {...inputProps}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        lineBreakModeIOS="middle"
        textAlignVertical="center"
        className="min-h-[48px] flex-1 self-stretch rounded-none border-0 bg-transparent p-0 text-base leading-[23px]"
      />
    </View>
  );
}
