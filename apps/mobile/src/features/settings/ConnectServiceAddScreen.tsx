import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { parseKodeConnectReference } from "@t3tools/contracts/kode-connect";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { connectManagement } from "../../connection/connect";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { mobileConnectRedirectUri, runConnectCommand } from "../cloud/kodeConnectAuth";
import { ConnectionQrScanCard } from "../connection/ConnectionQrScanCard";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { connectHostReferenceAtom } from "./connectReferenceSelection";

function ReviewField({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <View className="gap-1 px-4 py-3">
      <Text textRole="footnote" className="text-foreground-muted">
        {label}
      </Text>
      <Text selectable className="text-foreground">
        {value}
      </Text>
    </View>
  );
}

export function ConnectServiceAddScreen({
  route,
}: StaticScreenProps<{ readonly initialAddress?: string } | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const available = useAtomValue(connectManagement.managementAvailable);
  const hostReference = useAtomValue(connectHostReferenceAtom);
  const setHostReference = useAtomSet(connectHostReferenceAtom);
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState(route.params?.initialAddress ?? "");
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [, requestCameraPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const scanPending = useRef(false);
  const reference = parseKodeConnectReference(origin);
  const redirectUri = mobileConnectRedirectUri();

  const updateAddress = (value: string) => {
    setOrigin(value);
    setReview(null);
  };
  const stopScan = () => {
    scanPending.current = false;
    setScanning(false);
  };
  const startScan = async () => {
    if (busy || !available) return;
    setBusy(true);
    const permission = await requestCameraPermission().catch(() => null);
    setBusy(false);
    if (!navigation.isFocused()) return;
    if (!permission) {
      Dialog.alert(gt("Camera access needed"));
      return;
    }
    if (permission.granted) {
      scanPending.current = true;
      setScanning(true);
    } else if (!permission.canAskAgain) {
      Dialog.alert(
        gt("Camera access needed"),
        gt("Camera access was denied for this app. Open Settings to enable it."),
        [
          { text: gt("Cancel"), style: "cancel" },
          { text: gt("Open Settings"), onPress: () => void Linking.openSettings() },
        ],
      );
    }
  };
  const onScan = ({ data }: { readonly data: string }) => {
    if (!focused || !scanPending.current) return;
    stopScan();
    if (!parseKodeConnectReference(data)) {
      Dialog.alert(
        gt("Invalid QR code"),
        gt("Enter a valid HTTPS service address or Connect reference."),
      );
      return;
    }
    updateAddress(data.trim());
  };
  const paste = async () => {
    setBusy(true);
    stopScan();
    try {
      updateAddress(await Clipboard.getStringAsync());
    } catch {
      Dialog.alert(gt("Failed to read text from the clipboard."));
    }
    setBusy(false);
  };
  const finish = () => {
    if (navigation.isFocused()) navigation.dispatch(StackActions.popTo("SettingsConnectServices"));
  };
  const submit = async () => {
    if (!reference || busyRef.current || busy || scanning || !available) return;
    if (reference.kind === "host") {
      setHostReference(reference);
      finish();
      return;
    }
    const serviceName = name.trim() || new URL(reference.origin).hostname;
    const clearReference = hostReference?.origin !== reference.origin;
    busyRef.current = true;
    setBusy(true);
    try {
      if (!review) {
        setReview(
          await runConnectCommand(connectManagement.discover, {
            origin: reference.origin,
            platform: "mobile",
          }),
        );
      } else {
        await runConnectCommand(connectManagement.add, {
          name: serviceName,
          service: review,
          platform: "mobile",
        });
        if (navigation.isFocused()) {
          if (clearReference) setHostReference(null);
          finish();
        }
      }
    } catch {
      if (navigation.isFocused()) {
        Dialog.alert(
          gt("Connect service request failed"),
          gt("Check the service address, network and registered OAuth client."),
        );
      }
    }
    busyRef.current = false;
    setBusy(false);
  };

  return (
    <SettingsScreen title={gt("Add Connect service")}>
      <ScreenScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!available ? (
          <Text className="text-foreground-muted">{gt("Secure Connect storage unavailable")}</Text>
        ) : review ? (
          <SettingsSection
            title={gt("Confirm service identity")}
            footer={gt("Only continue if these details match the service you intend to trust.")}
          >
            <ReviewField
              label={gt("Name")}
              value={name.trim() || (reference ? new URL(reference.origin).hostname : "")}
            />
            <View className="ml-4 border-t border-border-subtle" />
            <ReviewField label={gt("Service address")} value={review.discovery.serviceId} />
            <View className="ml-4 border-t border-border-subtle" />
            <ReviewField label={gt("Issuer")} value={review.version.authentication.issuer} />
            <View className="ml-4 border-t border-border-subtle" />
            <ReviewField label={gt("Signing key")} value={review.discovery.signingIdentity.keyId} />
            {redirectUri ? (
              <>
                <View className="ml-4 border-t border-border-subtle" />
                <ReviewField label={gt("Redirect URI")} value={redirectUri} />
              </>
            ) : null}
          </SettingsSection>
        ) : (
          <>
            <ConnectionQrScanCard
              description={gt("Scan a Connect service or host QR code")}
              cameraActive={scanning && focused}
              onScan={onScan}
              onScanPress={() => void startScan()}
            />
            {scanning ? (
              <Button fullWidth tone="secondary" label={gt("Stop scanning")} onPress={stopScan} />
            ) : null}
            <SettingsSection
              title={gt("Or enter it")}
              footer={gt(
                "Paste the address or reference from a trusted Connect service. Verify its identity before signing in. A host reference only finds environments you can already access.",
              )}
            >
              <View className="gap-1 px-4 py-3">
                <Text textRole="footnote" className="text-foreground-muted">
                  {gt("Service address or host reference")}
                </Text>
                <View className="flex-row items-center gap-2">
                  <AppTextInput
                    accessibilityLabel={gt("Service address or host reference")}
                    placeholder="https://connect.example.com"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    value={origin}
                    editable={!busy && !scanning}
                    onChangeText={updateAddress}
                    className="min-h-12 flex-1 rounded-none border-0 bg-transparent p-0 text-base"
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt("Paste")}
                    disabled={busy}
                    onPress={() => void paste()}
                  />
                </View>
                {origin.trim() && !reference ? (
                  <Text
                    accessibilityRole="alert"
                    textRole="footnote"
                    className="text-danger-foreground"
                  >
                    {gt("Enter a valid HTTPS service address or Connect reference.")}
                  </Text>
                ) : null}
              </View>
              {reference?.kind !== "host" ? (
                <>
                  <View className="ml-4 border-t border-border-subtle" />
                  <View className="gap-1 px-4 py-3">
                    <Text textRole="footnote" className="text-foreground-muted">
                      {gt("Name (optional)")}
                    </Text>
                    <AppTextInput
                      accessibilityLabel={gt("Name (optional)")}
                      placeholder={
                        reference ? new URL(reference.origin).hostname : gt("My Connect")
                      }
                      value={name}
                      editable={!busy && !scanning}
                      onChangeText={setName}
                      className="min-h-10 rounded-none border-0 bg-transparent p-0 text-base"
                    />
                  </View>
                </>
              ) : null}
            </SettingsSection>
          </>
        )}
        {available ? (
          <View className="gap-2">
            <Button
              fullWidth
              tone="primary"
              loading={busy}
              disabled={!reference || scanning}
              label={
                reference?.kind === "host"
                  ? gt("Find host")
                  : review
                    ? gt("Confirm and add")
                    : gt("Review service")
              }
              onPress={() => void submit()}
            />
            {review ? (
              <Button
                fullWidth
                label={gt("Back")}
                disabled={busy}
                onPress={() => setReview(null)}
              />
            ) : null}
          </View>
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
