import {
  type KodeConnectBinding,
  KodeConnectEndpoint,
  type KodeConnectLinkState,
} from "@t3tools/contracts/kode-connect";
import { stableStringify } from "@t3tools/shared/relaySigning";
import {
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthRelayConfigureScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts/ipc";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import { ConnectRuntime } from "../connect/runtime.ts";
import { matchesKodeConnectServiceBinding } from "../connect/hostAccess.ts";
import { requireKodeConnectHostScopes } from "../connect/hostPermissions.ts";
import { ConnectionBlockedError } from "../connection/model.ts";
import { errorI18nMessage, MarkedText } from "../errors/translatable.ts";
import {
  requireIndependentHostRoute,
  setHostDevicePolicy,
  readHostLink,
  prepareHostLink,
  updateHostTunnelCa,
  unlinkHostLocally,
} from "../connect/host.ts";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createRuntimeCommand,
} from "./runtime.ts";

const decodeEndpoint = Schema.decodeEffect(KodeConnectEndpoint);

const conflict = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The selected host or Connect account changed. Refresh and confirm it again.",
  });

export class ConnectHostSshError extends Schema.TaggedError<ConnectHostSshError>()(
  "ConnectHostSshError",
  {
    previousSessionRevoked: Schema.Boolean,
    detail: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}

export const isConnectHostSshError = Schema.is(ConnectHostSshError);

const wrapSshError = (error: unknown, previousSessionRevoked: boolean) => {
  const i18nMessage = errorI18nMessage(error);
  return new ConnectHostSshError({
    previousSessionRevoked,
    detail:
      error instanceof Error
        ? error.message
        : "The host operation failed after SSH authorization was saved.",
    ...(i18nMessage === undefined ? {} : { i18nMessage }),
    cause: error,
  });
};

const REQUIRED_HOST_LINK_SCOPES = [
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthRelayConfigureScope,
] as const;

const REQUIRED_HOST_POLICY_SCOPES = [
  AuthAccessWriteScope,
  AuthRelayWriteScope,
  AuthRelayConfigureScope,
] as const;

const requireHostScopes = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  options?: Parameters<typeof requireKodeConnectHostScopes>[1],
) => requireKodeConnectHostScopes(scopes, options);

export interface ConnectHostSshLinkInput {
  readonly sshTarget: DesktopSshEnvironmentTarget;
  readonly previousSessionId: AuthSessionId;
  readonly instanceId: string;
  readonly generation: string;
  readonly endpoint?: KodeConnectEndpoint;
  readonly label: string;
  readonly hostKeyId: string;
}

interface ConnectHostLinkInput {
  readonly instanceId: string;
  readonly generation: string;
  readonly endpoint?: KodeConnectEndpoint;
  readonly label: string;
  readonly hostKeyId: string;
}

interface ConnectHostUnlinkAndRemoveInput {
  readonly instanceId: string;
  readonly binding: KodeConnectBinding;
}

interface ConnectHostTunnelCaRefreshInput {
  readonly instanceId: string;
  readonly generation: string;
  readonly bindingId: string;
  readonly hostKeyId: string;
}

export interface ConnectHostSshTunnelCaRefreshInput extends ConnectHostTunnelCaRefreshInput {
  readonly sshTarget: DesktopSshEnvironmentTarget;
  readonly previousSessionId: AuthSessionId;
}

export function createConnectHostAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    | EnvironmentRegistry.EnvironmentRegistry
    | ConnectRuntime
    | HttpClient.HttpClient
    | ConnectionOnboarding.ConnectionOnboarding
    | R,
    E
  >,
) {
  const bindHost = Effect.fn("ConnectHost.bindHost")(function* (
    input: ConnectHostLinkInput,
    environmentId: EnvironmentId,
    verifyService: boolean,
  ) {
    const state = yield* readHostLink;
    if (
      state.environmentId !== environmentId ||
      state.hostIdentity.keyId !== input.hostKeyId ||
      (state.link !== null && state.link.state !== "revoked") ||
      state.officialBound === true ||
      state.connectAllowed === false
    )
      return yield* conflict();
    const connect = yield* ConnectRuntime;
    if (verifyService) {
      const instances = yield* connect.snapshot();
      const instance = instances.find((candidate) => candidate.id === input.instanceId);
      if (
        instance === undefined ||
        instance.providerId !== "kode-connect" ||
        instance.generation !== input.generation ||
        !instance.scopes?.includes("host-links:write")
      )
        return yield* conflict();
    }
    const endpoint =
      input.endpoint === undefined
        ? undefined
        : yield* decodeEndpoint(input.endpoint).pipe(Effect.mapError(conflict));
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
  });
  const status = createEnvironmentQueryAtomFamily(runtime, {
    label: "connect:host-status",
    execute: (_: void) => readHostLink,
  });
  const link = createEnvironmentCommand(runtime, {
    label: "connect:host-link",
    concurrency: {
      mode: "singleFlight",
      key: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: ConnectHostLinkInput;
      }) => target.environmentId,
    },
    execute: Effect.fnUntraced(function* (input: ConnectHostLinkInput, _registry, environmentId) {
      // Permission is checked again by the host on prepare. A service challenge has side effects too.
      yield* requireHostScopes(REQUIRED_HOST_LINK_SCOPES);
      return yield* bindHost(input, environmentId, false);
    }),
  });
  const linkWithSsh = createRuntimeCommand(runtime, {
    label: "connect:host-link-ssh",
    concurrency: {
      mode: "singleFlight",
      key: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: ConnectHostSshLinkInput;
      }) => target.environmentId,
    },
    execute: Effect.fnUntraced(function* (target: {
      readonly environmentId: EnvironmentId;
      readonly input: ConnectHostSshLinkInput;
    }) {
      const input = target.input;
      const { environmentId } = target;
      const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      // Elevation saves the new SSH credential before revoking the old session, so a revocation
      // failure must not abort binding or get reported as a binding failure.
      const previousSessionRevoked = yield* onboarding
        .registerSsh({
          target: input.sshTarget,
          expectedEnvironmentId: environmentId,
          administrative: true,
          previousSessionId: input.previousSessionId,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTags({
            SshPreviousSessionRevocationError: () => Effect.succeed(false),
          }),
        );
      const linked: KodeConnectLinkState = yield* registry
        .run(
          environmentId,
          Effect.gen(function* () {
            yield* requireHostScopes(REQUIRED_HOST_LINK_SCOPES, {
              excludeSessionId: input.previousSessionId,
              timeout: "15 seconds",
            });
            return yield* bindHost(input, environmentId, true);
          }),
        )
        .pipe(Effect.mapError((error) => wrapSshError(error, previousSessionRevoked)));
      return { link: linked, previousSessionRevoked };
    }),
  });
  const unlinkAndRemove = createEnvironmentCommand(runtime, {
    label: "connect:host-unlink-and-remove",
    concurrency: {
      mode: "singleFlight",
      key: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: ConnectHostUnlinkAndRemoveInput;
      }) => target.environmentId,
    },
    execute: Effect.fnUntraced(function* (
      input: ConnectHostUnlinkAndRemoveInput,
      _registry,
      environmentId,
    ) {
      yield* requireHostScopes([AuthRelayWriteScope]);
      const current = yield* readHostLink;
      const connect = yield* ConnectRuntime;
      const instances = yield* connect.snapshot();
      const instance = instances.find((candidate) => candidate.id === input.instanceId);
      if (
        current.environmentId !== environmentId ||
        current.link === null ||
        current.link.state !== "active" ||
        current.link.binding.bindingId !== input.binding.bindingId ||
        instance === undefined ||
        !matchesKodeConnectServiceBinding(instance, current.link.binding)
      )
        return yield* conflict();
      // Local revocation is authoritative even when the service cannot be reached.
      const state = yield* unlinkHostLocally(current.link.binding.bindingId);
      const remoteConfirmed = yield* connect.kodeConnect.unlinkHost(current.link.binding);
      yield* connect.kodeConnect.remove(input.instanceId);
      return { state, remoteConfirmed };
    }),
  });
  const unlink = createEnvironmentCommand(runtime, {
    label: "connect:host-unlink",
    execute: Effect.fnUntraced(function* (binding: KodeConnectBinding, _registry, environmentId) {
      yield* requireHostScopes([AuthRelayWriteScope]);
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
      _registry,
      _environmentId,
    ) {
      yield* requireHostScopes(REQUIRED_HOST_POLICY_SCOPES);
      return yield* setHostDevicePolicy(input);
    }),
  });

  const refreshTunnelCaInner = Effect.fn("ConnectHost.refreshTunnelCaInner")(function* (
    input: ConnectHostTunnelCaRefreshInput,
    environmentId: EnvironmentId,
  ) {
    const before = yield* readHostLink;
    if (
      before.environmentId !== environmentId ||
      before.hostIdentity.keyId !== input.hostKeyId ||
      before.link === null ||
      before.link.state !== "active" ||
      before.link.binding.bindingId !== input.bindingId ||
      before.link.binding.hostTunnelUrl === undefined
    )
      return yield* conflict();
    const connect = yield* ConnectRuntime;
    const instances = yield* connect.snapshot();
    const instance = instances.find((candidate) => candidate.id === input.instanceId);
    if (
      instance === undefined ||
      instance.providerId !== "kode-connect" ||
      !instance.enabled ||
      instance.generation !== input.generation ||
      !instance.scopes?.includes("host-links:write") ||
      !matchesKodeConnectServiceBinding(instance, before.link.binding)
    )
      return yield* conflict();
    yield* requireIndependentHostRoute();
    const command = yield* connect.kodeConnect.issueTunnelCa({
      instanceId: input.instanceId,
      generation: input.generation,
      binding: before.link.binding,
    });
    const current = yield* readHostLink;
    if (
      current.environmentId !== environmentId ||
      current.hostIdentity.keyId !== input.hostKeyId ||
      current.link === null ||
      current.link.state !== "active" ||
      current.link.binding.bindingId !== before.link.binding.bindingId ||
      stableStringify(current.link.binding) !== stableStringify(before.link.binding)
    )
      return yield* conflict();
    const state = yield* updateHostTunnelCa(command);
    return {
      state,
      hostTunnelCaSha256: command.hostTunnelCaSha256,
      caVersion: command.caVersion,
    };
  });
  const refreshTunnelCa = createEnvironmentCommand(runtime, {
    label: "connect:host-tunnel-ca-refresh",
    concurrency: {
      mode: "singleFlight",
      key: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: ConnectHostTunnelCaRefreshInput;
      }) => target.environmentId,
    },
    execute: Effect.fnUntraced(function* (
      input: ConnectHostTunnelCaRefreshInput,
      _registry,
      environmentId,
    ) {
      yield* requireHostScopes(REQUIRED_HOST_LINK_SCOPES);
      return yield* refreshTunnelCaInner(input, environmentId);
    }),
  });
  const refreshTunnelCaWithSsh = createRuntimeCommand(runtime, {
    label: "connect:host-tunnel-ca-refresh-ssh",
    concurrency: {
      mode: "singleFlight",
      key: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: ConnectHostSshTunnelCaRefreshInput;
      }) => target.environmentId,
    },
    execute: Effect.fnUntraced(function* (target: {
      readonly environmentId: EnvironmentId;
      readonly input: ConnectHostSshTunnelCaRefreshInput;
    }) {
      const input = target.input;
      const { environmentId } = target;
      const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const previousSessionRevoked = yield* onboarding
        .registerSsh({
          target: input.sshTarget,
          expectedEnvironmentId: environmentId,
          administrative: true,
          previousSessionId: input.previousSessionId,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTags({
            SshPreviousSessionRevocationError: () => Effect.succeed(false),
          }),
        );
      const result = yield* registry
        .run(
          environmentId,
          Effect.gen(function* () {
            yield* requireHostScopes(REQUIRED_HOST_LINK_SCOPES, {
              excludeSessionId: input.previousSessionId,
              timeout: "15 seconds",
            });
            return yield* refreshTunnelCaInner(input, environmentId);
          }),
        )
        .pipe(Effect.mapError((error) => wrapSshError(error, previousSessionRevoked)));
      return { ...result, previousSessionRevoked };
    }),
  });
  return {
    status,
    link,
    linkWithSsh,
    unlink,
    unlinkAndRemove,
    setDevicePolicy,
    refreshTunnelCa,
    refreshTunnelCaWithSsh,
  };
}
