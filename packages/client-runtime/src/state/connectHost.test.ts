import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KODE_CONNECT_HOST_PATH,
  type KodeConnectBinding,
  type KodeConnectHostState,
  type KodeConnectLinkState,
} from "@t3tools/contracts/kode-connect";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { ConnectInstanceView } from "../connect/directory.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { ConnectionBlockedError } from "../connection/model.ts";
import { PrimaryConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { ConnectRuntime } from "../connect/runtime.ts";
import { KodeConnectInstances } from "../connect/instances.ts";
import { createConnectHostAtoms } from "./connectHost.ts";

const ENVIRONMENT_ID = EnvironmentId.make("host-1");
const PREVIOUS_SESSION_ID = AuthSessionId.make("previous-session");
const CURRENT_SESSION_ID = AuthSessionId.make("current-session");
const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Test host",
  httpBaseUrl: "https://host.example.test",
  wsBaseUrl: "wss://host.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://host.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "host-token" },
  target: TARGET,
};
const HOST_KEY_ID = "A".repeat(43);
const SERVICE_KEY_ID = "B".repeat(43);
const SESSION = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: [AuthRelayReadScope, AuthRelayWriteScope, AuthRelayConfigureScope, AuthAccessWriteScope],
  sessionId: CURRENT_SESSION_ID,
} satisfies AuthSessionState;
const HOST_IDENTITY = {
  keyId: HOST_KEY_ID,
  publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
};
const BINDING: KodeConnectBinding = {
  bindingId: "bnd_123",
  environmentId: ENVIRONMENT_ID,
  label: TARGET.label,
  hostIdentity: HOST_IDENTITY,
  serviceId: "https://connect.example.test",
  owner: { issuer: "https://connect.example.test", subject: "alice" },
  serviceIdentity: {
    keyId: SERVICE_KEY_ID,
    publicKey: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
  },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/bnd_123",
    wsBaseUrl: "wss://connect.example.test/e/bnd_123",
  },
};
const RELAY_BINDING: KodeConnectBinding = {
  ...BINDING,
  hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
};
const ACTIVE_LINK: KodeConnectLinkState = { state: "active", binding: BINDING, revocations: [] };
const RELAY_LINK: KodeConnectLinkState = {
  state: "active",
  binding: RELAY_BINDING,
  revocations: [],
};
const HOST_UNLINKED: KodeConnectHostState = {
  environmentId: ENVIRONMENT_ID,
  hostIdentity: HOST_IDENTITY,
  link: null,
  connectAllowed: true,
  officialBound: false,
};
const HOST_LINKED: KodeConnectHostState = {
  ...HOST_UNLINKED,
  link: ACTIVE_LINK,
  devicePolicy: "strict",
};
const RELAY_HOST_LINKED: KodeConnectHostState = {
  ...HOST_LINKED,
  link: RELAY_LINK,
  tunnelStatus: {
    state: "disconnected",
    errorCode: "SELF_SIGNED_CERT_IN_CHAIN",
    checkedAt: "2026-12-23T00:01:00.000Z",
  },
};
const INSTANCE: ConnectInstanceView = {
  id: "inst-1",
  name: "Example Connect",
  providerId: "kode-connect",
  serviceId: BINDING.serviceId,
  enabled: true,
  account: { subject: BINDING.owner.subject, issuer: BINDING.owner.issuer },
  generation: "gen-1",
  signingKeyId: SERVICE_KEY_ID,
  scopes: ["host-links:write"],
  environments: [],
  listed: true,
  refreshing: false,
};
const SSH_TARGET = {
  alias: "devbox",
  hostname: "devbox.test",
  username: null,
  port: null,
};
const rpcSession = (): RpcSession => ({ closed: Effect.never }) as unknown as RpcSession;

const revokedHostState = (): KodeConnectHostState => ({
  ...HOST_LINKED,
  link: { state: "revoked", binding: BINDING, revocations: [] },
});

interface HarnessOptions {
  readonly initialHostState?: KodeConnectHostState;
  readonly initialInstance?: ConnectInstanceView;
  readonly onSsh?: (
    setHostState: (state: KodeConnectHostState) => void,
  ) => Effect.Effect<void, ConnectionOnboarding.SshPreviousSessionRevocationError>;
  readonly localUnlinkFails?: boolean;
  readonly remoteConfirmed?: boolean;
  readonly prepared?: PreparedConnection;
  readonly issueTunnelCaFails?: boolean;
  readonly updateCaFails?: boolean;
}

const makeHarness = Effect.fn("TestConnectHost.makeHarness")(function* (
  options: HarnessOptions = {},
) {
  const events: string[] = [];
  let hostState = options.initialHostState ?? HOST_UNLINKED;
  const instance = options.initialInstance ?? INSTANCE;
  const setHostState = (next: KodeConnectHostState) => {
    hostState = next;
  };

  const fetchFn: typeof fetch = async (resource, init) => {
    const request = resource instanceof Request ? resource : new Request(resource, init);
    const url = new URL(request.url);
    if (url.pathname === "/api/auth/session") {
      events.push("require-scopes");
      return Response.json(SESSION);
    }
    if (url.pathname === `${KODE_CONNECT_HOST_PATH}/link`) {
      if (request.method === "GET") return Response.json(hostState);
      if (request.method === "POST") return Response.json({ proof: "host-proof" });
      if (request.method === "DELETE") {
        events.push("unlink-local");
        if (options.localUnlinkFails) {
          return Response.json(
            {
              type: "about:blank",
              title: "Unlink failed",
              status: 500,
              code: "service_unavailable",
            },
            { status: 500 },
          );
        }
        return Response.json(revokedHostState());
      }
    }
    if (url.pathname === `${KODE_CONNECT_HOST_PATH}/tunnel-ca` && request.method === "POST") {
      events.push("update-tunnel-ca");
      if (options.updateCaFails) {
        return Response.json(
          {
            type: "about:blank",
            title: "Binding conflict",
            status: 409,
            code: "binding_conflict",
          },
          { status: 409 },
        );
      }
      hostState = {
        ...hostState,
        tunnelStatus: {
          state: "connected",
          checkedAt: "2026-12-23T00:02:00.000Z",
        },
      };
      return Response.json(hostState);
    }
    return new Response("Not found", { status: 404 });
  };

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    prepared: yield* SubscriptionRef.make(Option.some(options.prepared ?? PREPARED)),
    session: yield* SubscriptionRef.make(Option.some(rpcSession())),
  } as never);
  const registryService = EnvironmentRegistry.EnvironmentRegistry.of({
    run: <A, E, R>(_environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as never);
  const kodeConnectInstances = KodeConnectInstances.of({
    authorities: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, string>>(new Map()),
    authorizeHttp: () =>
      Effect.succeed({
        httpAuthorization: (options.prepared ?? PREPARED).httpAuthorization,
        httpBaseUrl: (options.prepared ?? PREPARED).httpBaseUrl,
      }),
    isCurrent: () => Effect.succeed(true),
  } as never);
  const onboarding = ConnectionOnboarding.ConnectionOnboarding.of({
    registerSsh: () =>
      Effect.sync(() => {
        events.push("ssh");
      }).pipe(Effect.andThen(options.onSsh?.(setHostState) ?? Effect.void)),
  } as never);
  const connectRuntime = ConnectRuntime.of({
    snapshot: () => Effect.succeed([instance]),
    kodeConnect: {
      linkHost: () =>
        Effect.sync(() => {
          events.push("linkHost");
          return ACTIVE_LINK;
        }),
      unlinkHost: () =>
        Effect.sync(() => {
          events.push("remote-unlink");
          return options.remoteConfirmed ?? true;
        }),
      issueTunnelCa: () =>
        options.issueTunnelCaFails
          ? Effect.fail(
              new ConnectionBlockedError({
                reason: "configuration",
                detail: "The service rejected the tunnel certificate update.",
              }),
            )
          : Effect.sync(() => {
              events.push("issue-tunnel-ca");
              return {
                proof: "service-proof",
                hostTunnelCaSha256: "a".repeat(64),
                caVersion: 2,
              };
            }),
      remove: () =>
        Effect.sync(() => {
          events.push("remove");
        }),
    },
  } as never);

  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registryService),
      Layer.succeed(ConnectRuntime, connectRuntime),
      Layer.succeed(KodeConnectInstances, kodeConnectInstances),
      Layer.succeed(ConnectionOnboarding.ConnectionOnboarding, onboarding),
      RpcHttp.layerRemoteHttpClient(fetchFn),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (registry) => Effect.sync(() => registry.dispose()),
  );
  return {
    atoms: createConnectHostAtoms(runtime),
    registry,
    events,
    hostState: () => hostState,
  };
});

const sshLinkInput = {
  sshTarget: SSH_TARGET,
  previousSessionId: PREVIOUS_SESSION_ID,
  instanceId: INSTANCE.id,
  generation: "gen-1",
  hostKeyId: HOST_IDENTITY.keyId,
  label: TARGET.label,
};

describe("connect host orchestration", () => {
  it.effect("single-flights SSH elevation and binds only after permission readiness", () =>
    Effect.gen(function* () {
      const started = Latch.makeUnsafe();
      const release = Latch.makeUnsafe();
      const harness = yield* makeHarness({
        onSsh: () => Effect.sync(() => started.openUnsafe()).pipe(Effect.andThen(release.await)),
      });
      const target = { environmentId: ENVIRONMENT_ID, input: sshLinkInput };
      const first = yield* Effect.forkChild(
        harness.atoms.linkWithSsh.run(harness.registry, target),
        {
          startImmediately: true,
        },
      );
      yield* started.await;
      const second = yield* Effect.forkChild(
        harness.atoms.linkWithSsh.run(harness.registry, target),
        { startImmediately: true },
      );
      yield* Effect.yieldNow;
      release.openUnsafe();
      const [firstResult, secondResult] = yield* Effect.all([
        Fiber.join(first),
        Fiber.join(second),
      ]);

      expect(firstResult).toEqual({ link: ACTIVE_LINK, previousSessionRevoked: true });
      expect(secondResult).toEqual(firstResult);
      expect(harness.events).toEqual(["ssh", "require-scopes", "linkHost"]);
    }),
  );

  it.effect("continues binding when SSH saved but the previous session could not be revoked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        onSsh: () =>
          Effect.fail(
            new ConnectionOnboarding.SshPreviousSessionRevocationError({
              detail: "Old session could not be revoked.",
            }),
          ),
      });
      const result = yield* harness.atoms.linkWithSsh.run(harness.registry, {
        environmentId: ENVIRONMENT_ID,
        input: sshLinkInput,
      });
      expect(result).toEqual({ link: ACTIVE_LINK, previousSessionRevoked: false });
      expect(harness.events).toEqual(["ssh", "require-scopes", "linkHost"]);
    }),
  );

  it.effect("re-verifies the host key and service generation after elevation", () =>
    Effect.gen(function* () {
      const hostKeyChanged = yield* makeHarness({
        onSsh: (setHostState) =>
          Effect.sync(() =>
            setHostState({
              ...HOST_UNLINKED,
              hostIdentity: { ...HOST_IDENTITY, keyId: "changed-host-key" },
            }),
          ),
      });
      const hostKeyExit = yield* Effect.exit(
        hostKeyChanged.atoms.linkWithSsh.run(hostKeyChanged.registry, {
          environmentId: ENVIRONMENT_ID,
          input: sshLinkInput,
        }),
      );
      expect(Exit.isFailure(hostKeyExit)).toBe(true);
      expect(hostKeyChanged.events).toEqual(["ssh", "require-scopes"]);

      const generationChanged = yield* makeHarness({
        initialInstance: { ...INSTANCE, generation: "gen-2" },
      });
      const generationExit = yield* Effect.exit(
        generationChanged.atoms.linkWithSsh.run(generationChanged.registry, {
          environmentId: ENVIRONMENT_ID,
          input: sshLinkInput,
        }),
      );
      expect(Exit.isFailure(generationExit)).toBe(true);
      expect(generationChanged.events).toEqual(["ssh", "require-scopes"]);
    }),
  );

  it.effect("unlinks locally before remote unlink and service removal", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ initialHostState: HOST_LINKED });
      const result = yield* harness.atoms.unlinkAndRemove.run(harness.registry, {
        environmentId: ENVIRONMENT_ID,
        input: { instanceId: INSTANCE.id, binding: BINDING },
      });
      expect(result).toEqual({ state: revokedHostState(), remoteConfirmed: true });
      expect(harness.events).toEqual(["require-scopes", "unlink-local", "remote-unlink", "remove"]);
    }),
  );

  it.effect("does not remove the service when local unlink fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialHostState: HOST_LINKED,
        localUnlinkFails: true,
      });
      const exit = yield* Effect.exit(
        harness.atoms.unlinkAndRemove.run(harness.registry, {
          environmentId: ENVIRONMENT_ID,
          input: { instanceId: INSTANCE.id, binding: BINDING },
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(harness.events).toEqual(["require-scopes", "unlink-local"]);
    }),
  );

  it.effect("refreshes a relayed tunnel CA in place without unlinking", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ initialHostState: RELAY_HOST_LINKED });
      const result = yield* harness.atoms.refreshTunnelCa.run(harness.registry, {
        environmentId: ENVIRONMENT_ID,
        input: {
          instanceId: INSTANCE.id,
          generation: "gen-1",
          bindingId: RELAY_BINDING.bindingId,
          hostKeyId: HOST_IDENTITY.keyId,
        },
      });
      expect(result).toMatchObject({
        hostTunnelCaSha256: "a".repeat(64),
        caVersion: 2,
        state: {
          link: { state: "active", binding: { bindingId: RELAY_BINDING.bindingId } },
          tunnelStatus: { state: "connected" },
        },
      });
      expect(harness.events).toEqual(["require-scopes", "issue-tunnel-ca", "update-tunnel-ca"]);
      expect(harness.hostState().link?.binding.bindingId).toBe(RELAY_BINDING.bindingId);
    }),
  );

  it.effect("rejects CA refresh for a changed identity or a relay-only route", () =>
    Effect.gen(function* () {
      const generationChanged = yield* makeHarness({ initialHostState: RELAY_HOST_LINKED });
      const generationExit = yield* Effect.exit(
        generationChanged.atoms.refreshTunnelCa.run(generationChanged.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            instanceId: INSTANCE.id,
            generation: "gen-2",
            bindingId: RELAY_BINDING.bindingId,
            hostKeyId: HOST_IDENTITY.keyId,
          },
        }),
      );
      expect(Exit.isFailure(generationExit)).toBe(true);
      expect(generationChanged.events).toEqual(["require-scopes"]);

      const redirected = yield* makeHarness({
        initialHostState: RELAY_HOST_LINKED,
        prepared: {
          ...PREPARED,
          target: { ...PREPARED.target, _tag: "KodeConnectConnectionTarget" } as never,
        },
      });
      const relayExit = yield* Effect.exit(
        redirected.atoms.refreshTunnelCa.run(redirected.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            instanceId: INSTANCE.id,
            generation: "gen-1",
            bindingId: RELAY_BINDING.bindingId,
            hostKeyId: HOST_IDENTITY.keyId,
          },
        }),
      );
      expect(Exit.isFailure(relayExit)).toBe(true);
      expect(redirected.events).toEqual(["require-scopes"]);
    }),
  );

  it.effect("keeps the host binding when the CA update fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialHostState: RELAY_HOST_LINKED,
        updateCaFails: true,
      });
      const exit = yield* Effect.exit(
        harness.atoms.refreshTunnelCa.run(harness.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            instanceId: INSTANCE.id,
            generation: "gen-1",
            bindingId: RELAY_BINDING.bindingId,
            hostKeyId: HOST_IDENTITY.keyId,
          },
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(harness.events).toEqual(["require-scopes", "issue-tunnel-ca", "update-tunnel-ca"]);
      expect(harness.hostState().link?.state).toBe("active");
      expect(harness.hostState().link?.binding.bindingId).toBe(RELAY_BINDING.bindingId);
    }),
  );

  it.effect("preserves the old-session warning when SSH-refreshed CA fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialHostState: RELAY_HOST_LINKED,
        updateCaFails: true,
        onSsh: () =>
          Effect.fail(
            new ConnectionOnboarding.SshPreviousSessionRevocationError({
              detail: "Old session could not be revoked.",
            }),
          ),
      });
      const exit = yield* Effect.exit(
        harness.atoms.refreshTunnelCaWithSsh.run(harness.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            sshTarget: SSH_TARGET,
            previousSessionId: PREVIOUS_SESSION_ID,
            instanceId: INSTANCE.id,
            generation: "gen-1",
            bindingId: RELAY_BINDING.bindingId,
            hostKeyId: HOST_IDENTITY.keyId,
          },
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Exit.findErrorOption(exit);
        expect(Option.getOrUndefined(error)).toMatchObject({
          _tag: "ConnectHostSshError",
          previousSessionRevoked: false,
        });
      }
      expect(harness.events).toEqual([
        "ssh",
        "require-scopes",
        "issue-tunnel-ca",
        "update-tunnel-ca",
      ]);
      expect(harness.hostState().link?.state).toBe("active");
    }),
  );
});
