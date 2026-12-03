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
const activeSignInStates = new Set<string>();
const settledSignInStates = new Set<string>();
const pendingIntentResolvers = new Map<string, (url: string) => void>();

function markStateSettled(state: string) {
  settledSignInStates.add(state);
  if (settledSignInStates.size > 64) {
    const oldest = settledSignInStates.values().next().value;
    if (oldest !== undefined) settledSignInStates.delete(oldest);
  }
}

export function mobileConnectRedirectUri() {
  const scheme = Constants.expoConfig?.extra?.connectScheme;
  return typeof scheme === "string" ? `${scheme}://oauth/callback` : undefined;
}

export function isMobileConnectCallback(url: string) {
  const expected = mobileConnectRedirectUri();
  const base = url.split(/[?#]/u)[0];
  return !!expected && base !== undefined && base.toLowerCase() === expected.toLowerCase();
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

function parseCallbackState(callbackUrl: string): string | null {
  try {
    const state = new URL(callbackUrl).searchParams.get("state");
    return state && state.length > 0 ? state : null;
  } catch {
    return null;
  }
}

function completeLogin(callbackUrl: string, fallbackState?: string) {
  const state = parseCallbackState(callbackUrl) ?? fallbackState ?? null;
  if (state === null) {
    return runConnectCommand(connectManagement.finishLogin, { ownerId, callbackUrl });
  }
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
  const parsedState = parseCallbackState(url);
  const ownedState =
    parsedState !== null && activeSignInStates.has(parsedState)
      ? parsedState
      : parsedState === null && activeSignInStates.size === 1
        ? (activeSignInStates.values().next().value ?? null)
        : null;
  if (ownedState !== null) {
    // Let the active signInConnect() caller own completion UI instead of double-alerting on Android.
    const resolveIntent = pendingIntentResolvers.get(ownedState);
    if (resolveIntent) {
      pendingIntentResolvers.delete(ownedState);
      resolveIntent(url);
    }
    void completeLogin(url, ownedState).catch(() => undefined);
    return true;
  }
  if (parsedState !== null && settledSignInStates.has(parsedState)) {
    return true;
  }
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
  activeSignInStates.add(login.state);
  const intentDelivered = new Promise<string>((resolve) => {
    pendingIntentResolvers.set(login.state, resolve);
  });
  let completed = false;
  try {
    const result = await WebBrowser.openAuthSessionAsync(login.authorizationUrl, redirectUri);
    if (result.type === "success" && isMobileConnectCallback(result.url)) {
      await completeLogin(result.url, login.state);
      completed = true;
    } else {
      let delivered = callbacks.get(login.state);
      if (!delivered) {
        // On Android Custom Tabs, Linking's "url" intent can arrive after openAuthSessionAsync resolves with dismiss.
        const lateUrl = await Promise.race([
          intentDelivered,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000)),
        ]);
        if (lateUrl !== null) {
          delivered = completeLogin(lateUrl, login.state);
        } else {
          delivered = callbacks.get(login.state);
        }
      }
      if (delivered) {
        await delivered;
        completed = true;
      }
    }
  } finally {
    pendingIntentResolvers.delete(login.state);
    markStateSettled(login.state);
    if (!completed) {
      await runConnectCommand(connectManagement.cancelLogin, {
        id: instance.id,
        ownerId,
        state: login.state,
      }).catch(() => undefined);
    }
    activeSignInStates.delete(login.state);
  }
}

export async function cancelConnectSignIn(id: string) {
  await runConnectCommand(connectManagement.cancelLogin, { id });
}
