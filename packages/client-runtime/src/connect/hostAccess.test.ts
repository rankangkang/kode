import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  KodeConnectBinding,
  KodeConnectHostState,
  KodeConnectLinkState,
} from "@t3tools/contracts/kode-connect";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { type ConnectionCatalogEntry, SshConnectionProfile } from "../connection/catalog.ts";
import {
  KodeConnectConnectionTarget,
  type PreparedConnection,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import type { ConnectInstanceView } from "./directory.ts";
import {
  kodeConnectHostRouteIsIndependent,
  matchesKodeConnectServiceBinding,
  presentKodeConnectHostAccess,
  presentKodeConnectTunnelCaRecovery,
} from "./hostAccess.ts";

const environmentId = EnvironmentId.make("host-1");
const binding: KodeConnectBinding = {
  environmentId,
  label: "Work Mac",
  hostIdentity: {
    keyId: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/bnd_123",
    wsBaseUrl: "wss://connect.example.test/e/bnd_123",
  },
  bindingId: "bnd_123",
  serviceId: "https://connect.example.test",
  owner: { issuer: "https://connect.example.test", subject: "alice" },
  serviceIdentity: {
    keyId: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    publicKey: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
  },
};
const relayBinding: KodeConnectBinding = {
  ...binding,
  hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
};
const instance: Pick<ConnectInstanceView, "serviceId" | "signingKeyId" | "account"> = {
  serviceId: binding.serviceId,
  signingKeyId: binding.serviceIdentity.keyId,
  account: { issuer: binding.owner.issuer, subject: binding.owner.subject },
};
const active = (value: KodeConnectBinding): KodeConnectLinkState => ({
  binding: value,
  state: "active",
  revocations: [],
});
const hostState = (link: KodeConnectLinkState | null): KodeConnectHostState => ({
  environmentId,
  hostIdentity: binding.hostIdentity,
  link,
});
const sshEntry: ConnectionCatalogEntry = {
  target: new SshConnectionTarget({
    environmentId,
    connectionId: "ssh:host-1",
    label: "Work Mac",
  }),
  profile: Option.some(
    new SshConnectionProfile({
      environmentId,
      connectionId: "ssh:host-1",
      label: "Work Mac",
      target: { alias: "work", hostname: "work.example.test", username: "alice", port: null },
    }),
  ),
  enabled: true,
};
const preparedFor = (target: PreparedConnection["target"]): PreparedConnection => ({
  environmentId,
  label: "Work Mac",
  httpBaseUrl: "https://host.example.test",
  socketUrl: "wss://host.example.test",
  httpAuthorization: null,
  target,
});
const connected = { phase: "connected" as const, error: null, traceId: null };
const kodeTarget = new KodeConnectConnectionTarget({
  environmentId,
  label: "Work Mac",
  transport: "relay",
  generation: "gen-1",
  endpoint: relayBinding.endpoint,
  source: {
    instanceId: "inst-1",
    serviceId: relayBinding.serviceId,
    serviceKeyId: relayBinding.serviceIdentity.keyId,
    issuer: relayBinding.owner.issuer,
    subject: relayBinding.owner.subject,
    bindingId: relayBinding.bindingId,
    hostKeyId: relayBinding.hostIdentity.keyId,
    proofKeyThumbprint: "C".repeat(43),
  },
});
const kodeEntry: ConnectionCatalogEntry = {
  target: kodeTarget,
  profile: Option.none(),
  enabled: true,
};
const tunnelTrustFailure: KodeConnectHostState = {
  ...hostState(active(relayBinding)),
  tunnelStatus: {
    state: "disconnected",
    errorCode: "SELF_SIGNED_CERT_IN_CHAIN",
    checkedAt: "2026-12-23T00:01:00.000Z",
  },
};
const recoveryInstance = {
  ...instance,
  id: "inst-1",
  providerId: "kode-connect" as const,
  enabled: true,
  generation: "gen-1",
  scopes: ["host-links:write"],
};

describe("matchesKodeConnectServiceBinding", () => {
  it("requires the service, signing key, issuer and subject to match", () => {
    expect(matchesKodeConnectServiceBinding(instance, binding)).toBe(true);
    expect(
      matchesKodeConnectServiceBinding({ ...instance, serviceId: "https://other.test" }, binding),
    ).toBe(false);
    expect(
      matchesKodeConnectServiceBinding({ ...instance, signingKeyId: "other-key" }, binding),
    ).toBe(false);
    expect(
      matchesKodeConnectServiceBinding(
        { ...instance, account: { issuer: "https://other.test", subject: "alice" } },
        binding,
      ),
    ).toBe(false);
    expect(
      matchesKodeConnectServiceBinding(
        { ...instance, account: { issuer: binding.owner.issuer, subject: "bob" } },
        binding,
      ),
    ).toBe(false);
  });
});

describe("presentKodeConnectHostAccess", () => {
  it("describes the actual SSH route separately from the relay tunnel", () => {
    const access = presentKodeConnectHostAccess({
      entry: sshEntry,
      prepared: Option.some(preparedFor(sshEntry.target)),
      connection: connected,
      hostState: {
        ...hostState(active(relayBinding)),
        tunnelStatus: {
          state: "disconnected",
          errorCode: "SELF_SIGNED_CERT_IN_CHAIN",
          checkedAt: "2026-12-23T00:01:00.000Z",
        },
      },
      checkedAt: 1,
    });
    expect(access.headline).toBe(
      "Currently connected to this host via SSH; other devices cannot access it via Kode Connect until the relay tunnel reconnects.",
    );
    expect(access.route).toMatchObject({
      channel: "ssh",
      label: "SSH",
      status: "Connected",
      tone: "success",
    });
    expect(access.connect).toMatchObject({
      channel: "relay-tunnel",
      label: "Relay tunnel",
      status: "Disconnected",
      tone: "error",
      errorCode: "SELF_SIGNED_CERT_IN_CHAIN",
      shared: true,
    });
    expect(access.connect.guidance).toContain("kode connect refresh-tunnel-ca-v1");
    expect(access.connect.checkedAt).toBe(Date.parse("2026-12-23T00:01:00.000Z"));
  });

  it("presents the Kode Connect relay as its own route", () => {
    const prepared = Option.some(preparedFor(kodeTarget));
    expect(kodeConnectHostRouteIsIndependent(kodeEntry, prepared)).toBe(false);
    const access = presentKodeConnectHostAccess({
      entry: kodeEntry,
      prepared,
      connection: connected,
      hostState: tunnelTrustFailure,
      checkedAt: 1,
    });
    expect(access.route).toMatchObject({
      channel: "kode-connect",
      kind: "relay",
      label: "Kode Connect relay",
    });
    expect(access.headline).toBe(
      "Currently connected to this host via Kode Connect relay; other devices cannot access it via Kode Connect until the relay tunnel reconnects.",
    );
  });

  it("uses the live prepared route instead of an SSH profile that is merely configured", () => {
    const relayRoute = {
      target: new RelayConnectionTarget({ environmentId, label: "Work Mac" }),
      profile: Option.none(),
    };
    const entry: ConnectionCatalogEntry = { ...sshEntry, alternateRoutes: [relayRoute] };
    const prepared = Option.some(preparedFor(relayRoute.target));
    const access = presentKodeConnectHostAccess({
      entry,
      prepared,
      connection: connected,
      hostState: hostState(active(binding)),
      checkedAt: 1,
    });
    expect(access.route).toMatchObject({ channel: "t3-connect", label: "T3 Connect" });
    expect(access.headline).toBe(
      "Currently connected to this host via T3 Connect; other devices can access it via the configured Kode Connect.",
    );
  });

  it("keeps direct, local and Tailscale bindings distinct from relay tunnels", () => {
    const createdAt = (host: string) => ({
      ...binding,
      endpoint: {
        httpBaseUrl: `https://${host}/e/bnd_123`,
        wsBaseUrl: `wss://${host}/e/bnd_123`,
      },
    });
    const direct = presentKodeConnectHostAccess({
      entry: sshEntry,
      prepared: Option.some(preparedFor(sshEntry.target)),
      connection: connected,
      hostState: hostState(active(binding)),
      checkedAt: 1,
    });
    expect(direct.connect).toMatchObject({ channel: "direct", label: "Direct", status: "Linked" });

    const local = presentKodeConnectHostAccess({
      entry: sshEntry,
      prepared: Option.some(preparedFor(sshEntry.target)),
      connection: connected,
      hostState: hostState(active(createdAt("127.0.0.1"))),
      checkedAt: 1,
    });
    expect(local.connect).toMatchObject({
      channel: "local",
      label: "Local",
      status: "Linked",
      shared: true,
    });
    expect(local.headline).toBe(
      "Currently connected to this host via SSH; this host is shared through Kode Connect only on this device.",
    );
    const pendingLocal = presentKodeConnectHostAccess({
      entry: sshEntry,
      prepared: Option.some(preparedFor(sshEntry.target)),
      connection: connected,
      hostState: hostState({ ...active(createdAt("127.0.0.1")), state: "pending" }),
      checkedAt: 1,
    });
    expect(pendingLocal.headline).toBe(
      "Currently connected to this host via SSH; other devices cannot access it via Kode Connect yet.",
    );

    const tailscale = presentKodeConnectHostAccess({
      entry: sshEntry,
      prepared: Option.some(preparedFor(sshEntry.target)),
      connection: connected,
      hostState: hostState(active(createdAt("work.tailnet.ts.net"))),
      checkedAt: 1,
    });
    expect(tailscale.connect).toMatchObject({
      channel: "tailscale",
      label: "Tailscale",
      status: "Linked",
    });
  });

  it("reports an unshared host and the no-route state separately", () => {
    const access = presentKodeConnectHostAccess({
      entry: {
        target: new PrimaryConnectionTarget({
          environmentId,
          label: "Work Mac",
          httpBaseUrl: "http://127.0.0.1:3737",
          wsBaseUrl: "ws://127.0.0.1:3737",
        }),
        profile: Option.none(),
        enabled: true,
      },
      prepared: Option.none(),
      connection: { phase: "offline", error: null, traceId: null },
      hostState: hostState(null),
      checkedAt: null,
    });
    expect(access.route).toMatchObject({
      channel: "none",
      label: "No active route",
      status: "Offline",
    });
    expect(access.connect).toMatchObject({
      channel: "unshared",
      label: "Not shared",
      status: "Not shared",
      shared: false,
    });
    expect(access.headline).toBe("Not currently connected to this host.");
  });
});

describe("presentKodeConnectTunnelCaRecovery", () => {
  const base = {
    hostState: tunnelTrustFailure,
    entry: sshEntry,
    prepared: Option.some(preparedFor(sshEntry.target)),
    connection: connected,
    instances: [recoveryInstance],
    canConfigure: true,
    canWrite: true,
    canElevate: false,
  };

  it("offers in-place refresh only with a matching service and an independent route", () => {
    expect(presentKodeConnectTunnelCaRecovery(base)).toMatchObject({
      action: "available",
      instanceId: "inst-1",
      generation: "gen-1",
      bindingId: relayBinding.bindingId,
      hostKeyId: relayBinding.hostIdentity.keyId,
    });
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        prepared: Option.some(preparedFor(kodeTarget)),
      }),
    ).toMatchObject({ action: "cli", instanceId: null });
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        instances: [{ ...recoveryInstance, signingKeyId: "other-key" }],
      }),
    ).toMatchObject({ action: "cli", instanceId: null });
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        canWrite: false,
        canElevate: true,
      }),
    ).toMatchObject({ action: "ssh", instanceId: "inst-1" });
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        canConfigure: false,
        canWrite: false,
      }),
    ).toMatchObject({ action: "cli", instanceId: null });
  });

  it("does not offer certificate refresh for direct bindings or non-TLS failures", () => {
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        hostState: hostState(active(binding)),
      }),
    ).toBeNull();
    expect(
      presentKodeConnectTunnelCaRecovery({
        ...base,
        hostState: {
          ...tunnelTrustFailure,
          tunnelStatus: {
            state: "disconnected",
            errorCode: "ECONNREFUSED",
            checkedAt: "2026-12-23T00:01:00.000Z",
          },
        },
      }),
    ).toBeNull();
  });
});
