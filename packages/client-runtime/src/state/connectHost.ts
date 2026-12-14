import { type KodeConnectBinding, KodeConnectEndpoint } from "@t3tools/contracts/kode-connect";
import {
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthRelayConfigureScope,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { ConnectRuntime } from "../connect/runtime.ts";
import { ConnectionBlockedError } from "../connection/model.ts";
import {
  setHostDevicePolicy,
  readHostLink,
  prepareHostLink,
  unlinkHostLocally,
} from "../connect/host.ts";
import { createEnvironmentCommand, createEnvironmentQueryAtomFamily } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

const decodeEndpoint = Schema.decodeEffect(KodeConnectEndpoint);

const conflict = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The selected host or Connect account changed. Refresh and confirm it again.",
  });

export function createConnectHostAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | ConnectRuntime | HttpClient.HttpClient | R,
    E
  >,
) {
  const session = createEnvironmentSessionAtoms(runtime);
  const status = createEnvironmentQueryAtomFamily(runtime, {
    label: "connect:host-status",
    execute: (_: void) => readHostLink,
  });
  const link = createEnvironmentCommand(runtime, {
    label: "connect:host-link",
    execute: Effect.fnUntraced(function* (
      input: {
        instanceId: string;
        generation: string;
        endpoint?: KodeConnectEndpoint;
        label: string;
        hostKeyId: string;
      },
      registry,
      environmentId,
    ) {
      // Permission is checked again by the host on prepare. A service challenge has side effects too.
      const auth = registry.get(session.sessionStateValueAtom(environmentId));
      if (
        !auth ||
        ![AuthRelayReadScope, AuthRelayWriteScope, AuthRelayConfigureScope].every((scope) =>
          sessionGrantsScope(auth, scope),
        )
      )
        return yield* new ConnectionBlockedError({
          reason: "permission",
          detail: "Host Connect configuration permission is required.",
        });
      const state = yield* readHostLink;
      if (
        state.environmentId !== environmentId ||
        state.hostIdentity.keyId !== input.hostKeyId ||
        (state.link !== null && state.link.state !== "revoked") ||
        state.officialBound === true ||
        state.connectAllowed === false
      )
        return yield* conflict();
      const endpoint =
        input.endpoint === undefined
          ? undefined
          : yield* decodeEndpoint(input.endpoint).pipe(Effect.mapError(conflict));
      const connect = yield* ConnectRuntime;
      return yield* connect.kodeConnect.linkHost(
        {
          instanceId: input.instanceId,
          generation: input.generation,
          registration: {
            environmentId,
            hostIdentity: state.hostIdentity,
            ...(endpoint ? { endpoint } : {}),
            label: input.label,
          },
        },
        prepareHostLink,
      );
    }),
  });
  const unlink = createEnvironmentCommand(runtime, {
    label: "connect:host-unlink",
    execute: Effect.fnUntraced(function* (binding: KodeConnectBinding, registry, environmentId) {
      const auth = registry.get(session.sessionStateValueAtom(environmentId));
      if (!auth || !sessionGrantsScope(auth, AuthRelayWriteScope))
        return yield* new ConnectionBlockedError({
          reason: "permission",
          detail: "Host Connect write permission is required.",
        });
      const current = yield* readHostLink;
      if (
        current.environmentId !== environmentId ||
        current.link?.binding.bindingId !== binding.bindingId
      )
        return yield* conflict();
      const connect = yield* ConnectRuntime;
      // Local revocation is authoritative even when the service cannot be reached.
      const state = yield* unlinkHostLocally(binding.bindingId);
      const remoteConfirmed = yield* connect.kodeConnect.unlinkHost(current.link.binding);
      return { state, remoteConfirmed };
    }),
  });
  const setDevicePolicy = createEnvironmentCommand(runtime, {
    label: "connect:host-device-policy",
    execute: Effect.fnUntraced(function* (
      input: Parameters<typeof setHostDevicePolicy>[0],
      registry,
      environmentId,
    ) {
      const auth = registry.get(session.sessionStateValueAtom(environmentId));
      if (
        !auth ||
        ![AuthAccessWriteScope, AuthRelayWriteScope, AuthRelayConfigureScope].every((scope) =>
          sessionGrantsScope(auth, scope),
        )
      )
        return yield* new ConnectionBlockedError({
          reason: "permission",
          detail: "Host Connect configuration permission is required.",
        });
      return yield* setHostDevicePolicy(input);
    }),
  });
  return { status, link, unlink, setDevicePolicy };
}
