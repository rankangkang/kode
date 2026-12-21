import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { msg } from "gt-react";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectManagement } from "../connection/connect";
import { toastManager } from "../components/ui/toast";
import { shareConnectSignIn } from "./connectSignInPending";
import {
  type ConnectAuthDestination,
  isConnectServerBuild,
  rememberConnectDestination,
  takeConnectDestination,
} from "./connectServer";

export { useConnectSignInPending } from "./connectSignInPending";

const OWNER_KEY = isConnectServerBuild
  ? "kode-connect-web:oauth-owner"
  : "kode-connect:login-owner";
const desktopPending = new Map<string, string>();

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

function tabOwner() {
  const previous = sessionStorage.getItem(OWNER_KEY);
  if (previous) return previous;
  const id = Effect.runSync(
    SecureRandom.SecureRandom.pipe(
      Effect.flatMap((random) => random.uuidV4()),
      Effect.provide(SecureRandom.layerWebCrypto),
    ),
  );
  sessionStorage.setItem(OWNER_KEY, id);
  return id;
}

export function connectRedirectUri() {
  return new URL("/connect-callback", window.location.origin).href;
}

async function signInConnectNow(instance: ConnectInstanceView) {
  if (window.desktopBridge) {
    const bridge = window.desktopBridge.connectAuth;
    if (!bridge || !instance.issuer) throw new Error(m(msg("Update Kode to use Connect sign-in.")));
    const existingReservation = desktopPending.get(instance.id);
    if (existingReservation) {
      desktopPending.delete(instance.id);
      await bridge.cancel(existingReservation).catch(() => undefined);
    }
    const reservation = await bridge.reserve();
    desktopPending.set(instance.id, reservation.id);
    let state: string | undefined;
    let finished = false;
    try {
      const login = await runConnectCommand(connectManagement.beginLogin, {
        instanceId: instance.id,
        ownerId: reservation.id,
        redirectUri: reservation.redirectUri,
      });
      state = login.state;
      const callbackUrl = await bridge.receive({
        id: reservation.id,
        authorizationUrl: login.authorizationUrl,
        issuer: instance.issuer,
      });
      if (desktopPending.get(instance.id) !== reservation.id) return;
      await runConnectCommand(connectManagement.finishLogin, {
        ownerId: reservation.id,
        callbackUrl,
      });
      finished = true;
    } catch (error) {
      if (desktopPending.get(instance.id) === reservation.id) throw error;
    } finally {
      if (!finished) {
        await bridge.cancel(reservation.id).catch(() => undefined);
        if (state)
          await runConnectCommand(connectManagement.cancelLogin, {
            id: instance.id,
            ownerId: reservation.id,
            state,
          }).catch(() => undefined);
      }
      if (desktopPending.get(instance.id) === reservation.id) desktopPending.delete(instance.id);
    }
    return;
  }
  return signInBrowserConnectNow(instance.id);
}

export function signInConnect(instance: ConnectInstanceView) {
  return shareConnectSignIn(instance.id, () => signInConnectNow(instance));
}

async function signInBrowserConnectNow(instanceId: string) {
  const redirectUri = connectRedirectUri();
  if (!window.isSecureContext)
    throw new Error(m(msg("Connect sign-in requires HTTPS or a trusted local address.")));
  const login = await runConnectCommand(connectManagement.beginLogin, {
    instanceId,
    ownerId: tabOwner(),
    redirectUri,
  });
  rememberConnectDestination(instanceId, login.state);
  window.location.assign(login.authorizationUrl);
}

export function signInBrowserConnect(instanceId: string) {
  return shareConnectSignIn(instanceId, () => signInBrowserConnectNow(instanceId));
}

export async function cancelConnectSignIn(id: string) {
  const reservation = desktopPending.get(id);
  if (reservation) {
    desktopPending.delete(id);
    await window.desktopBridge?.connectAuth?.cancel(reservation);
  }
  await runConnectCommand(
    connectManagement.cancelLogin,
    reservation ? { id, ownerId: reservation } : { id },
  );
}

/** Strip the callback before routing, analytics, or any subsequent requests see its code. */
export function startKodeConnectAuthDelivery(): ConnectAuthDestination | null {
  if (window.desktopBridge || window.location.pathname !== "/connect-callback") return null;
  const callbackUrl = window.location.href;
  window.history.replaceState(null, "", "/connect-services");
  const ownerId = sessionStorage.getItem(OWNER_KEY);
  if (!ownerId) {
    toastManager.add({
      type: "error",
      title: m(msg("Connect sign-in could not finish. Return to the original tab and try again.")),
    });
    return null;
  }
  const destination = takeConnectDestination(callbackUrl);
  if (destination) {
    window.history.replaceState(destination.state ?? null, "", destination.to);
  }
  void runConnectCommand(connectManagement.finishLogin, { ownerId, callbackUrl }).then(
    () => toastManager.add({ type: "success", title: m(msg("Connect signed in.")) }),
    () =>
      toastManager.add({
        type: "error",
        title: m(msg("Connect sign-in could not finish. Check the service and sign in again.")),
      }),
  );
  return destination;
}
