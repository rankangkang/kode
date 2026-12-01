import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import Constants from "expo-constants";
import * as WebBrowser from "expo-web-browser";
import { Alert } from "react-native";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import { connectManagement } from "../../connection/connect";
import { appAtomRegistry } from "../../state/atom-registry";

const ownerId = "mobile";
const callbacks = new Map<string, Promise<void>>();

export function mobileConnectRedirectUri() {
  const scheme = Constants.expoConfig?.extra?.connectScheme;
  return typeof scheme === "string" ? `${scheme}://oauth/callback` : undefined;
}

export function isMobileConnectCallback(url: string) {
  const expected = mobileConnectRedirectUri();
  return !!expected && url.split(/[?#]/u)[0] === expected;
}

export async function runConnectCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  input: W,
): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input, {
    reportFailure: false,
    reportDefect: false,
  });
  if (result._tag === "Success") return result.value;
  throw squashAtomCommandFailure(result);
}

function completeLogin(callbackUrl: string) {
  const params = new URL(callbackUrl).searchParams;
  const state = params.get("state") ?? "";
  const existing = callbacks.get(state);
  if (existing) return existing;
  const completed = runConnectCommand(connectManagement.finishLogin, { ownerId, callbackUrl });
  callbacks.set(state, completed);
  if (callbacks.size > 32) {
    const oldest = callbacks.keys().next().value;
    if (oldest !== undefined) callbacks.delete(oldest);
  }
  return completed;
}

export function deliverMobileConnectCallback(url: string) {
  if (!isMobileConnectCallback(url)) return false;
  void completeLogin(url).then(
    () => Alert.alert(m(msg("Connect signed in."))),
    () =>
      Alert.alert(m(msg("Connect sign-in could not finish. Check the service and sign in again."))),
  );
  return true;
}

export async function signInConnect(instance: ConnectInstanceView) {
  const redirectUri = mobileConnectRedirectUri();
  if (!redirectUri) throw new Error(m(msg("Update Kode to use Connect sign-in.")));
  const login = await runConnectCommand(connectManagement.beginLogin, {
    instanceId: instance.id,
    ownerId,
    redirectUri,
  });
  try {
    const result = await WebBrowser.openAuthSessionAsync(login.authorizationUrl, redirectUri);
    if (result.type === "success" && isMobileConnectCallback(result.url))
      await completeLogin(result.url);
    else {
      const delivered = callbacks.get(login.state);
      if (delivered) await delivered;
    }
  } finally {
    await runConnectCommand(connectManagement.cancelLogin, {
      id: instance.id,
      ownerId,
      state: login.state,
    }).catch(() => undefined);
  }
}

export async function cancelConnectSignIn(id: string) {
  await runConnectCommand(connectManagement.cancelLogin, { id });
}
