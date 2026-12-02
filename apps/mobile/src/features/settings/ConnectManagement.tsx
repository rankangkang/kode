import { useAtomValue } from "@effect/atom-react";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { useNavigation } from "@react-navigation/native";
import { Schema } from "effect";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";
import { connectManagement } from "../../connection/connect";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SettingsSection } from "./components/SettingsSection";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  cancelConnectSignIn,
  mobileConnectRedirectUri,
  runConnectCommand,
  signInConnect,
} from "../cloud/kodeConnectAuth";

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);

function ConnectActions({ instance }: { readonly instance: ConnectInstanceView }) {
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
    } finally {
      setBusy(false);
    }
  };
  const official = instance.providerId === "t3";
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
      {!official
        ? instance.environments.map((record) => (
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
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      if (!review) {
        setReview(
          await runConnectCommand(connectManagement.discover, {
            origin: new URL(origin.trim()).origin,
            platform: "mobile",
          }),
        );
      } else {
        await runConnectCommand(connectManagement.add, {
          name: name.trim(),
          service: review,
          platform: "mobile",
        });
        setAdding(false);
        setReview(null);
        setOrigin("");
        setName("");
      }
    } catch {
      Alert.alert(
        gt("Connect service request failed"),
        gt("Check the service address, network and registered OAuth client."),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection title={gt("Connect services")}>
      {instances.map((instance) => (
        <ConnectActions key={instance.id} instance={instance} />
      ))}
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
            onPress={() => setAdding(!adding)}
          />
        )}
        {adding ? (
          <>
            <Text className="text-sm text-foreground-muted">{gt("Name")}</Text>
            <AppTextInput
              className="rounded-xl bg-subtle px-3 py-2 text-foreground"
              accessibilityLabel={gt("Name")}
              placeholder={gt("Company Connect")}
              value={name}
              editable={!busy}
              onChangeText={setName}
            />
            <Text className="text-sm text-foreground-muted">{gt("Service address")}</Text>
            <AppTextInput
              className="rounded-xl bg-subtle px-3 py-2 text-foreground"
              accessibilityLabel={gt("Service address")}
              placeholder="https://connect.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={origin}
              editable={!busy}
              onChangeText={(value) => {
                setOrigin(value);
                setReview(null);
              }}
            />
            <Text className="text-sm text-foreground-muted">
              {gt(
                "Use a trusted HTTPS service that you can reach from this device. The administrator must register this client's OAuth callback.",
              )}
            </Text>
            <Text selectable className="text-sm text-foreground-muted">
              {mobileConnectRedirectUri()}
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
                <Text className="text-sm text-foreground-muted">
                  {gt("Only continue if these details match the service you intend to trust.")}
                </Text>
              </View>
            ) : null}
            <Button
              size="compact"
              tone="primary"
              loading={busy}
              disabled={!name.trim() || !origin.trim()}
              label={review ? gt("Confirm and add") : gt("Review service")}
              onPress={() => void add()}
            />
          </>
        ) : null}
        {available && !adding && instances.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            {gt(
              "Add a Connect service to discover and use your own environments. Independent pairing does not require Connect.",
            )}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
