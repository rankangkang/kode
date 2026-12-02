import { useAtomValue } from "@effect/atom-react";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import {
  parseKodeConnectReference,
  type KodeConnectReference,
} from "@t3tools/contracts/kode-connect";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import { Schema } from "effect";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert, Linking, View } from "react-native";
import { connectManagement } from "../../connection/connect";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SettingsSection } from "./components/SettingsSection";
import { ConnectionQrScanCard } from "../connection/ConnectionQrScanCard";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  cancelConnectSignIn,
  mobileConnectRedirectUri,
  runConnectCommand,
  signInConnect,
} from "../cloud/kodeConnectAuth";

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);
type HostReference = Extract<KodeConnectReference, { kind: "host" }>;

function ConnectActions({
  instance,
  environmentId,
}: {
  readonly instance: ConnectInstanceView;
  readonly environmentId: string | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(instance.name);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      Alert.alert(
        gt("Connect service request failed"),
        isBlocked(error) || isTransient(error)
          ? error.detail
          : gt("Check the service and sign in again."),
      );
    }
    setBusy(false);
  };
  const official = instance.providerId === "t3";
  const environments = environmentId
    ? instance.environments.filter((record) => record.environmentId === environmentId)
    : instance.environments;
  const status = !instance.enabled
    ? gt("Disabled")
    : instance.loginPending
      ? gt("Sign-in pending")
      : instance.error
        ? instance.error.detail
        : !instance.account
          ? gt("Signed out")
          : instance.refreshing
            ? gt("Refreshing")
            : instance.listed
              ? gt("Signed in")
              : gt("Connecting");

  return (
    <View className="gap-2 px-4 py-3">
      <Text className="font-t3-medium text-foreground">{instance.name}</Text>
      <Text className="text-sm text-foreground-muted">{instance.serviceId}</Text>
      <Text className="text-sm text-foreground-muted">
        {status}
        {instance.account ? ` · ${instance.account.subject}` : ""}
      </Text>
      {!official && instance.issuer ? (
        <Text className="text-sm text-foreground-muted">{instance.issuer}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
          disabled={busy}
          label={instance.enabled ? gt("Disable") : gt("Enable")}
          onPress={() =>
            void run(() =>
              runConnectCommand(connectManagement.setEnabled, {
                id: instance.id,
                enabled: !instance.enabled,
              }),
            )
          }
        />
        {official ? (
          hasCloudPublicConfig() ? (
            <Button
              size="compact"
              label={gt("Manage account")}
              onPress={() => navigation.navigate("SettingsAuth")}
            />
          ) : null
        ) : (
          <>
            {instance.loginPending ? (
              <Button
                size="compact"
                label={gt("Cancel sign-in")}
                onPress={() => void run(() => cancelConnectSignIn(instance.id))}
              />
            ) : instance.enabled && !instance.account ? (
              <Button
                size="compact"
                tone="primary"
                disabled={busy}
                label={gt("Sign in")}
                onPress={() => void run(() => signInConnect(instance))}
              />
            ) : null}
            {instance.account ? (
              <>
                <Button
                  size="compact"
                  disabled={busy}
                  label={gt("Refresh")}
                  onPress={() =>
                    void run(() => runConnectCommand(connectManagement.refresh, instance.id))
                  }
                />
                <Button
                  size="compact"
                  disabled={busy}
                  label={gt("Sign out")}
                  onPress={() =>
                    void run(() => runConnectCommand(connectManagement.signOut, instance.id))
                  }
                />
              </>
            ) : null}
            <Button
              size="compact"
              disabled={busy}
              label={gt("Edit")}
              onPress={() => {
                setName(instance.name);
                setEditing(!editing);
              }}
            />
            <Button
              size="compact"
              disabled={busy}
              label={gt("Remove")}
              onPress={() =>
                Alert.alert(
                  gt("Remove service"),
                  gt("Remove this service and sign out of its environments?"),
                  [
                    { text: gt("Cancel"), style: "cancel" },
                    {
                      text: gt("Remove"),
                      style: "destructive",
                      onPress: () =>
                        void run(() => runConnectCommand(connectManagement.remove, instance.id)),
                    },
                  ],
                )
              }
            />
          </>
        )}
      </View>
      {editing ? (
        <View className="gap-2">
          <Text className="text-sm text-foreground-muted">
            {gt(
              "To change the trusted service address, remove this instance and add the new service.",
            )}
          </Text>
          <AppTextInput
            accessibilityLabel={gt("Name")}
            className="rounded-xl bg-subtle px-3 py-2 text-foreground"
            value={name}
            onChangeText={setName}
          />
          <Button
            size="compact"
            label={gt("Save")}
            disabled={busy || !name.trim()}
            onPress={() =>
              void run(async () => {
                await runConnectCommand(connectManagement.rename, { id: instance.id, name });
                setEditing(false);
              })
            }
          />
        </View>
      ) : null}
      {environmentId && instance.account && instance.listed && environments.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt("This host is not available to the signed-in account.")}
        </Text>
      ) : null}
      {!official
        ? environments.map((record) => (
            <View key={record.environmentId} className="gap-1 border-t border-border pt-2">
              <Text className="font-t3-medium text-foreground">{record.label}</Text>
              <Text className="text-sm text-foreground-muted">{record.endpoint.httpBaseUrl}</Text>
              <Text className="text-sm text-foreground-muted">
                {record.conflict === "unverified-legacy-identity"
                  ? gt("Saved connection identity is not verified")
                  : record.conflict
                    ? gt("Host identity conflict")
                    : record.selected
                      ? gt("Selected source")
                      : record.availability === "online"
                        ? gt("Online")
                        : record.availability === "checking"
                          ? gt("Checking")
                          : gt("Unavailable")}
              </Text>
              {!record.selected && !record.conflict ? (
                <Button
                  size="compact"
                  label={gt("Use this source")}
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
              ) : null}
            </View>
          ))
        : null}
    </View>
  );
}

export function ConnectManagement() {
  const gt = useGT();
  const instances = useAtomValue(connectManagement.instances);
  const available = useAtomValue(connectManagement.managementAvailable);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState("");
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const [hostReference, setHostReference] = useState<HostReference | null>(null);
  const [busy, setBusy] = useState(false);
  const [, requestCameraPermission] = useCameraPermissions();
  const focused = useIsFocused();
  const [scanning, setScanning] = useState(false);
  const scanPending = useRef(false);
  const reference = parseKodeConnectReference(origin);
  const visibleInstances = hostReference
    ? instances.filter(
        (instance) =>
          instance.providerId === "kode-connect" && instance.serviceId === hostReference.origin,
      )
    : instances;
  const updateAddress = (value: string) => {
    setOrigin(value);
    setReview(null);
  };
  const stopScan = () => {
    scanPending.current = false;
    setScanning(false);
  };
  const closeForm = () => {
    stopScan();
    setAdding(false);
    setReview(null);
    setOrigin("");
    setName("");
  };
  const startScan = async () => {
    setBusy(true);
    try {
      const permission = await requestCameraPermission();
      if (permission.granted) {
        scanPending.current = true;
        setScanning(true);
      } else if (!permission.canAskAgain) {
        Alert.alert(
          gt("Camera access needed"),
          gt("Camera access was denied for this app. Open Settings to enable it."),
          [
            { text: gt("Cancel"), style: "cancel" },
            { text: gt("Open Settings"), onPress: () => void Linking.openSettings() },
          ],
        );
      }
    } catch {
      Alert.alert(gt("Camera access needed"));
    }
    setBusy(false);
  };
  const onScan = ({ data }: { readonly data: string }) => {
    if (!focused || !scanPending.current) return;
    stopScan();
    if (!parseKodeConnectReference(data)) {
      Alert.alert(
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
      Alert.alert(gt("Failed to read text from the clipboard."));
    }
    setBusy(false);
  };
  const add = async () => {
    if (!reference) return;
    if (reference.kind === "host") {
      setHostReference(reference);
      closeForm();
      return;
    }
    const serviceName = name.trim() || new URL(reference.origin).hostname;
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
        closeForm();
      }
    } catch {
      Alert.alert(
        gt("Connect service request failed"),
        gt("Check the service address, network and registered OAuth client."),
      );
    }
    setBusy(false);
  };
  return (
    <SettingsSection title={gt("Connect services")}>
      <View className="gap-2 px-4 py-3">
        {!available ? (
          <Text className="text-sm text-foreground-muted">
            {gt("Secure Connect storage unavailable")}
          </Text>
        ) : (
          <Button
            size="compact"
            label={adding ? gt("Cancel") : gt("Add Connect service")}
            disabled={busy}
            onPress={() => {
              if (adding) closeForm();
              else {
                setHostReference(null);
                setAdding(true);
              }
            }}
          />
        )}
        {adding ? (
          <>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                label={scanning ? gt("Stop scanning") : gt("Scan QR code")}
                disabled={busy}
                onPress={() => {
                  if (scanning) stopScan();
                  else void startScan();
                }}
              />
              <Button
                size="compact"
                label={gt("Paste")}
                disabled={busy}
                onPress={() => void paste()}
              />
            </View>
            {scanning && focused ? (
              <ConnectionQrScanCard
                description={gt("Scan a Connect service or host QR code")}
                cameraActive
                onScan={onScan}
                onScanPress={() => void startScan()}
              />
            ) : null}
            <Text className="text-sm text-foreground-muted">
              {gt("Service address or host reference")}
            </Text>
            <AppTextInput
              className="rounded-xl bg-subtle px-3 py-2 text-foreground"
              accessibilityLabel={gt("Service address or host reference")}
              placeholder="https://connect.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={origin}
              editable={!busy && !scanning}
              onChangeText={updateAddress}
            />
            {reference?.kind !== "host" ? (
              <>
                <Text className="text-sm text-foreground-muted">{gt("Name (optional)")}</Text>
                <AppTextInput
                  className="rounded-xl bg-subtle px-3 py-2 text-foreground"
                  accessibilityLabel={gt("Name (optional)")}
                  placeholder={
                    reference ? new URL(reference.origin).hostname : gt("Company Connect")
                  }
                  value={name}
                  editable={!busy && !scanning}
                  onChangeText={setName}
                />
              </>
            ) : null}
            {origin.trim() && !reference ? (
              <Text className="text-sm text-danger-foreground">
                {gt("Enter a valid HTTPS service address or Connect reference.")}
              </Text>
            ) : null}
            <Text className="text-sm text-foreground-muted">
              {gt(
                "Paste the address or reference from a trusted Connect service. Verify its identity before signing in. A host reference only finds environments you can already access.",
              )}
            </Text>
            {review ? (
              <View className="gap-1">
                <Text className="font-t3-medium text-foreground">
                  {gt("Confirm service identity")}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {review.discovery.serviceId}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {review.version.authentication.issuer}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {review.discovery.signingIdentity.keyId}
                </Text>
                <Text selectable className="text-sm text-foreground-muted">
                  {mobileConnectRedirectUri()}
                </Text>
                <Text className="text-sm text-foreground-muted">
                  {gt("Only continue if these details match the service you intend to trust.")}
                </Text>
              </View>
            ) : null}
            <Button
              size="compact"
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
              onPress={() => void add()}
            />
          </>
        ) : null}
        {available && !adding && instances.length === 0 && !hostReference ? (
          <Text className="text-sm text-foreground-muted">
            {gt(
              "Add a Connect service to discover and use your own environments. Independent pairing does not require Connect.",
            )}
          </Text>
        ) : null}
      </View>
      {hostReference ? (
        <View className="gap-2 px-4 py-3">
          <Text className="font-t3-medium text-foreground">{gt("Host reference")}</Text>
          <Text className="text-sm text-foreground-muted">
            {gt(
              "Sign in to this service to find the host. Scanning a reference does not grant access.",
            )}
          </Text>
          {visibleInstances.length === 0 ? (
            <>
              <Text className="text-sm text-foreground-muted">{hostReference.origin}</Text>
              <Button
                size="compact"
                label={gt("Add this service first")}
                disabled={!available || busy}
                onPress={() => {
                  updateAddress(hostReference.origin);
                  setHostReference(null);
                  setAdding(true);
                }}
              />
            </>
          ) : null}
          <Button
            size="compact"
            label={gt("Show all services")}
            onPress={() => setHostReference(null)}
          />
        </View>
      ) : null}
      {visibleInstances.map((instance) => (
        <ConnectActions
          key={instance.id}
          instance={instance}
          environmentId={hostReference?.environmentId}
        />
      ))}
    </SettingsSection>
  );
}
