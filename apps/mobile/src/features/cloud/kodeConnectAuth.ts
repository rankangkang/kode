import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import Constants from "expo-constants";
import * as WebBrowser from "expo-web-browser";
import { useSyncExternalStore } from "react";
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
let activeSignInInstanceId: string | null = null;
const activeSignInListeners = new Set<() => void>();

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);

function setActiveSignInInstanceId(instanceId: string | null) {
  if (activeSignInInstanceId === instanceId) return;
  activeSignInInstanceId = instanceId;
  for (const listener of activeSignInListeners) listener();
}

function subscribeActiveSignIn(listener: () => void) {
  activeSignInListeners.add(listener);
  return () => {
    activeSignInListeners.delete(listener);
  };
}

export function useActiveConnectSignInInstanceId(): string | null {
  return useSyncExternalStore(
    subscribeActiveSignIn,
    () => activeSignInInstanceId,
    () => activeSignInInstanceId,
  );
}

export function connectErrorMessage(error: unknown, fallback: string): string {
  return isBlocked(error) || isTransient(error)
    ? error.detail
    : error instanceof Error && error.message.trim().length > 0
      ? error.message
      : fallback;
}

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
  if (activeSignInInstanceId !== null) return;
  const redirectUri = mobileConnectRedirectUri();
  if (!redirectUri) throw new Error(m(msg("Update Kode to use Connect sign-in.")));
  setActiveSignInInstanceId(instance.id);
  let loginState: string | null = null;
  let completed = false;
  try {
    const login = await runConnectCommand(connectManagement.beginLogin, {
      instanceId: instance.id,
      ownerId,
      redirectUri,
    });
    loginState = login.state;
    activeSignInStates.add(login.state);
    const intentDelivered = new Promise<string>((resolve) => {
      pendingIntentResolvers.set(login.state, resolve);
    });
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
    if (loginState !== null) {
      pendingIntentResolvers.delete(loginState);
      markStateSettled(loginState);
      if (!completed) {
        await runConnectCommand(connectManagement.cancelLogin, {
          id: instance.id,
          ownerId,
          state: loginState,
        }).catch(() => undefined);
      }
      activeSignInStates.delete(loginState);
    }
    setActiveSignInInstanceId(null);
  }
}

export async function cancelConnectSignIn(id: string) {
  await runConnectCommand(connectManagement.cancelLogin, { id });
}
