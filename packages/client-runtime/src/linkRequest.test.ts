import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile } from "./connection/catalog.ts";
import {
  BearerConnectionTarget,
  KodeConnectConnectionTarget,
  RelayConnectionTarget,
} from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import type { ConnectInstanceView } from "./connect/directory.ts";
import type { RelayDiscoveredEnvironment } from "./relay/discovery.ts";
import {
  ANOTHER_ADDRESS,
  linkableMachines,
  linkedEnvironmentName,
  linkedEnvironmentNames,
  linkPairing,
  linkRequestAnswerInput,
  linkRequestFailureMessage,
  linkRequestTarget,
  linkRequestTargetName,
  staleLinkChoices,
} from "./linkRequest.ts";

const item = {
  id: TurnItemId.make("turn-item:link-request:1"),
  threadId: ThreadId.make("thread-1"),
};

describe("linkRequestAnswerInput", () => {
  const vps = {
    environmentId: EnvironmentId.make("environment-vps"),
    label: "VPS",
    urls: ["https://vps.ts.net", "http://10.0.0.2:3773"],
  };

  it("answers with the machine picked and every address known for it", () => {
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: vps,
        access: "auto",
        pairingCode: "  abc  ",
      }),
    ).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "link", ...vps, access: "auto", pairingCode: "abc" },
    });
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: { url: " https://box.ts.net " },
        access: "auto",
        pairingCode: "abc",
      }),
    ).toMatchObject({ answer: { urls: ["https://box.ts.net"] } });
  });

  it("answers with an explicitly authorized desktop channel without inventing an address", () => {
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: { ...vps, urls: ["http://192.168.1.10:3773"], viaReverseTunnel: true },
        access: "auto",
        pairingCode: "abc",
      }),
    ).toMatchObject({
      answer: { environmentId: vps.environmentId, urls: [], viaReverseTunnel: true },
    });
  });

  it("answers through Kode Connect with no address", () => {
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: { ...vps, urls: [], viaKodeConnect: true },
        access: "auto",
        pairingCode: " abc ",
      }),
    ).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: {
        type: "link",
        environmentId: vps.environmentId,
        label: "VPS",
        urls: [],
        viaKodeConnect: true,
        access: "auto",
        pairingCode: "abc",
      },
    });
  });

  it("prefers Kode Connect when both channels are flagged", () => {
    const input = linkRequestAnswerInput(item, {
      type: "link",
      target: {
        ...vps,
        urls: ["https://vps.ts.net"],
        viaReverseTunnel: true,
        viaKodeConnect: true,
      },
      access: "auto",
      pairingCode: "abc",
    });
    expect(input).toMatchObject({ answer: { urls: [], viaKodeConnect: true } });
    expect(input?.answer).not.toHaveProperty("viaReverseTunnel");
  });
});

const presentation = (
  id: string,
  label: string,
  options: {
    readonly saved?: ReadonlyArray<string>;
    readonly reported?: ReadonlyArray<string>;
    readonly connected?: boolean;
  } = {},
): EnvironmentPresentation & { readonly environmentId: EnvironmentId } => {
  const environmentId = EnvironmentId.make(id);
  const [first, ...rest] = (options.saved ?? []).map((httpBaseUrl, index) => {
    const connectionId = `${id}-${index}`;
    return {
      target: new BearerConnectionTarget({ environmentId, label, connectionId }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId,
          environmentId,
          label,
          httpBaseUrl,
          wsBaseUrl: httpBaseUrl,
        }),
      ),
    };
  });
  return {
    environmentId,
    entry: {
      ...(first ?? {
        target: new RelayConnectionTarget({ environmentId, label }),
        profile: Option.none(),
      }),
      ...(rest.length === 0 ? {} : { alternateRoutes: rest }),
      enabled: true,
    },
    connection: {
      phase: options.connected === false ? "offline" : "connected",
      error: null,
      traceId: null,
    },
    serverConfig:
      options.reported === undefined
        ? null
        : ({
            environment: { platform: { machine: "laptop" } },
            directEndpoints: options.reported.map((httpBaseUrl) => ({
              kind: "tailnet",
              httpBaseUrl,
            })),
          } as unknown as ServerConfig),
    refusedRouteIds: [],
  };
};

const discovered = (
  id: string,
  label: string,
  machine?: "mac-mini",
): RelayDiscoveredEnvironment => ({
  environment: {
    environmentId: EnvironmentId.make(id),
    label,
    endpoint: {
      httpBaseUrl: `https://${id}.t3.example`,
      wsBaseUrl: `wss://${id}.t3.example`,
      providerKind: "cloudflare_tunnel",
    },
    linkedAt: "2026-10-01T00:00:00.000Z",
  },
  availability: "online",
  status:
    machine === undefined
      ? Option.none()
      : Option.some({
          environmentId: EnvironmentId.make(id),
          endpoint: {
            httpBaseUrl: `https://${id}.t3.example`,
            wsBaseUrl: `wss://${id}.t3.example`,
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-10-01T00:00:00.000Z",
          descriptor: {
            environmentId: EnvironmentId.make(id),
            label,
            platform: { os: "darwin", arch: "arm64", machine },
            serverVersion: "1.0.0",
            capabilities: {},
          },
        } as unknown as RelayEnvironmentStatusResponse),
  error: Option.none(),
});

const kodeConnectSource = (instanceId: string, environmentId: EnvironmentId) => ({
  instanceId,
  serviceId: "https://connect.example.test",
  serviceKeyId: "service-key",
  issuer: "https://connect.example.test",
  subject: "user-1",
  bindingId: `binding-${environmentId}`,
  hostKeyId: `host-key-${environmentId}`,
  proofKeyThumbprint: "proof-key",
});

const kodePresentation = (
  id: string,
  label: string,
  options: {
    readonly saved?: ReadonlyArray<{
      readonly endpoint: string;
      readonly transport?: "direct" | "relay";
    }>;
    readonly peerRelay?: boolean;
    readonly reported?: ReadonlyArray<string>;
  } = {},
): EnvironmentPresentation & { readonly environmentId: EnvironmentId } => {
  const environmentId = EnvironmentId.make(id);
  const routes = (options.saved ?? []).map(({ endpoint, transport }) => ({
    target: new KodeConnectConnectionTarget({
      environmentId,
      label,
      source: kodeConnectSource("inst-1", environmentId),
      generation: "gen-1",
      endpoint: { httpBaseUrl: endpoint, wsBaseUrl: endpoint.replace(/^https:/, "wss:") },
      ...(transport === undefined ? {} : { transport }),
    }),
    profile: Option.none(),
  }));
  const [first, ...rest] = routes;
  return {
    environmentId,
    entry: {
      ...(first ?? {
        target: new RelayConnectionTarget({ environmentId, label }),
        profile: Option.none(),
      }),
      ...(rest.length === 0 ? {} : { alternateRoutes: rest }),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig:
      options.peerRelay === undefined && options.reported === undefined
        ? null
        : ({
            environment: {
              platform: { machine: "laptop" },
              capabilities: options.peerRelay === true ? { kodeConnectPeerRelay: true } : {},
            },
            directEndpoints: (options.reported ?? []).map((httpBaseUrl) => ({
              kind: "tailnet",
              httpBaseUrl,
            })),
          } as unknown as ServerConfig),
    refusedRouteIds: [],
  };
};

const kodeConnectInstance = (
  id: string,
  environments: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  overrides: Partial<ConnectInstanceView> = {},
): ConnectInstanceView => ({
  id,
  name: id,
  providerId: "kode-connect",
  serviceId: "https://connect.example.test",
  enabled: true,
  account: { subject: "user-1", issuer: "https://connect.example.test" },
  peerRelaySupported: true,
  environments: environments.map(({ id: environmentId, label }) => {
    const resolved = EnvironmentId.make(environmentId);
    return {
      environmentId: resolved,
      label,
      endpoint: {
        httpBaseUrl: "https://connect.example.test/e/binding",
        wsBaseUrl: "wss://connect.example.test/e/binding",
      },
      availability: "online",
      source: {
        providerId: "kode-connect",
        ...kodeConnectSource(id, resolved),
      },
    };
  }),
  listed: true,
  refreshing: false,
  ...overrides,
});

describe("linkedEnvironmentName", () => {
  const vm = EnvironmentId.make("environment-vm");
  const links = [
    { environmentId: vm, label: "old name" },
    { environmentId: EnvironmentId.make("environment-other"), label: "other" },
    { environmentId: vm, label: "fs-17" },
  ];

  it("names one machine as the full map does", () => {
    for (const localLabel of [null, "My VM"]) {
      const environments = localLabel === null ? [] : [{ environmentId: vm, label: localLabel }];
      expect(linkedEnvironmentName({ links, environmentId: vm, localLabel })).toBe(
        linkedEnvironmentNames({ links, environments }).get(vm),
      );
    }
    expect(
      linkedEnvironmentName({
        links,
        environmentId: EnvironmentId.make("environment-unlinked"),
        localLabel: "Saved",
      }),
    ).toBeUndefined();
  });
});

describe("linkableMachines", () => {
  it("offers reverse transport only for the current desktop's local backend and a capable remote", () => {
    const local = presentation("local", "Mac", {
      saved: ["http://127.0.0.1:3773"],
      reported: ["http://192.168.1.10:3773"],
    });
    const other = presentation("other", "Other");
    const base = {
      environments: [local, other],
      threadEnvironmentId: EnvironmentId.make("remote"),
      links: [],
      connect: new Map(),
    };
    expect(linkableMachines(base).some((machine) => machine.viaReverseTunnel)).toBe(false);
    const machines = linkableMachines({
      ...base,
      reversePeer: { localEnvironmentId: local.environmentId, supported: true },
    });
    expect(machines[0]).toMatchObject({
      urls: ["http://192.168.1.10:3773"],
      viaReverseTunnel: true,
    });
    expect(machines[1]?.viaReverseTunnel).toBeUndefined();
    expect(
      linkableMachines({
        ...base,
        reversePeer: { localEnvironmentId: local.environmentId, supported: false },
      }).some((machine) => machine.viaReverseTunnel),
    ).toBe(false);
    // Keep direct routing when the local machine already has a tailnet or public/Connect address.
    const tailnetLocal = presentation("local", "Mac", {
      saved: ["http://127.0.0.1:3773"],
      reported: ["http://192.168.1.10:3773", "https://mac.tail1234.ts.net"],
    });
    expect(
      linkableMachines({
        ...base,
        environments: [tailnetLocal, other],
        reversePeer: { localEnvironmentId: local.environmentId, supported: true },
      })[0]?.viaReverseTunnel,
    ).toBeUndefined();
    const connectLocal = presentation("local", "Mac", {
      saved: ["http://127.0.0.1:3773"],
      reported: ["https://mac.connect.example.com"],
    });
    expect(
      linkableMachines({
        ...base,
        environments: [connectLocal, other],
        reversePeer: { localEnvironmentId: local.environmentId, supported: true },
      })[0]?.viaReverseTunnel,
    ).toBeUndefined();
  });

  it("lists the other machines with reported addresses before saved ones, once each", () => {
    const here = presentation("environment-here", "Here", { saved: ["http://localhost:3773"] });
    // A loopback address would name the linking server itself, so it is no address of the VPS.
    const vps = presentation("environment-vps", "VPS", {
      saved: ["https://vps.example.com", "https://vps.ts.net", "http://127.0.0.1:3773"],
      reported: ["https://vps.ts.net", "http://localhost:3773"],
    });
    const mini = presentation("environment-mini", "Mini", { connected: false });
    expect(
      linkableMachines({
        environments: [here, vps, mini],
        threadEnvironmentId: here.environmentId,
        links: [{ environmentId: mini.environmentId, status: "unreachable" }],
        connect: new Map(),
      }),
    ).toEqual([
      {
        environmentId: vps.environmentId,
        label: "VPS",
        machine: "laptop",
        connected: true,
        connectOnly: false,
        linked: false,
        saved: { enabled: vps.entry.enabled, connection: vps.connection },
        urls: ["https://vps.ts.net", "https://vps.example.com"],
      },
      {
        environmentId: mini.environmentId,
        label: "Mini",
        machine: "server",
        connected: false,
        connectOnly: false,
        linked: true,
        saved: { enabled: mini.entry.enabled, connection: mini.connection },
        urls: [],
      },
    ]);
  });

  it("reaches a machine saved only over T3 Connect at its Connect address", () => {
    const here = presentation("environment-here", "Here", { saved: ["http://localhost:3773"] });
    const box = presentation("environment-box", "Box");
    const [listed] = linkableMachines({
      environments: [here, box],
      threadEnvironmentId: here.environmentId,
      links: [],
      connect: new Map([[box.environmentId, discovered(box.environmentId, "Box")]]),
    });
    expect(listed?.urls).toEqual(["https://environment-box.t3.example"]);
    // Until discovery has found it, there is no address to offer.
    expect(
      linkableMachines({
        environments: [here, box],
        threadEnvironmentId: here.environmentId,
        links: [],
        connect: new Map(),
      })[0]?.urls,
    ).toEqual([]);
  });

  it("offers machines only on T3 Connect after the saved ones, at their Connect address", () => {
    const here = presentation("environment-here", "Here", { saved: ["http://localhost:3773"] });
    const vps = presentation("environment-vps", "VPS", { saved: ["https://vps.ts.net"] });
    const listed = linkableMachines({
      environments: [here, vps],
      threadEnvironmentId: here.environmentId,
      links: [{ environmentId: EnvironmentId.make("environment-old"), status: "reachable" }],
      connect: new Map([
        // This environment and saved machines are listed once, as saved.
        [here.environmentId, discovered(here.environmentId, "Here")],
        [vps.environmentId, discovered(vps.environmentId, "VPS")],
        ["environment-mini", discovered("environment-mini", "Mac mini", "mac-mini")],
        ["environment-old", discovered("environment-old", "Old box")],
      ]),
    });
    expect(listed.map((machine) => [machine.label, machine.connectOnly])).toEqual([
      ["VPS", false],
      ["Mac mini", true],
      ["Old box", true],
    ]);
    expect(listed[1]).toEqual({
      environmentId: EnvironmentId.make("environment-mini"),
      label: "Mac mini",
      machine: "mac-mini",
      connected: false,
      connectOnly: true,
      linked: false,
      saved: null,
      urls: ["https://environment-mini.t3.example"],
    });
    expect(listed[2]).toMatchObject({ machine: "server", linked: true });

    // A Connect record that publishes only a loopback address gives the machine none.
    const local = discovered("environment-local", "Local");
    const published = {
      ...local,
      environment: {
        ...local.environment,
        endpoint: { ...local.environment.endpoint, httpBaseUrl: "http://127.0.0.1:3773/" },
      },
    };
    expect(
      linkableMachines({
        environments: [],
        threadEnvironmentId: EnvironmentId.make("environment-here"),
        links: [],
        connect: new Map([["environment-local", published]]),
      })[0]?.urls,
    ).toEqual([]);
  });

  it("keeps relayed and path-scoped Kode Connect endpoints out of direct addresses", () => {
    const here = presentation("environment-here", "Here", { saved: ["http://localhost:3773"] });
    const relayed = kodePresentation("environment-relayed", "Relayed", {
      saved: [{ endpoint: "https://connect.example.test/e/binding-relayed", transport: "relay" }],
    });
    const pathScoped = kodePresentation("environment-path", "Path", {
      saved: [{ endpoint: "https://connect.example.test/e/binding-path", transport: "direct" }],
    });
    const direct = kodePresentation("environment-direct", "Direct", {
      saved: [{ endpoint: "https://connect.example.test", transport: "direct" }],
    });
    const machines = linkableMachines({
      environments: [here, relayed, pathScoped, direct],
      threadEnvironmentId: here.environmentId,
      links: [],
      connect: new Map(),
    });
    expect(machines.find((m) => m.environmentId === relayed.environmentId)?.urls).toEqual([]);
    expect(machines.find((m) => m.environmentId === pathScoped.environmentId)?.urls).toEqual([]);
    expect(machines.find((m) => m.environmentId === direct.environmentId)?.urls).toEqual([
      "https://connect.example.test",
    ]);
  });

  it("offers saved and Connect-only machines on a shared peer-relay instance", () => {
    const here = kodePresentation("environment-here", "Here", { peerRelay: true });
    const box = kodePresentation("environment-box", "Box");
    const mini = kodePresentation("environment-mini", "Mini");
    const other = presentation("environment-other", "Other", { saved: ["https://other.ts.net"] });
    const instance = kodeConnectInstance("inst-1", [
      { id: "environment-here", label: "Here" },
      { id: "environment-box", label: "Box" },
      { id: "environment-mini", label: "Mini" },
    ]);
    const machines = linkableMachines({
      environments: [here, box, other],
      threadEnvironmentId: here.environmentId,
      links: [],
      connect: new Map(),
      kodeConnect: [instance],
    });
    expect(machines.find((m) => m.environmentId === box.environmentId)).toMatchObject({
      connectOnly: false,
      saved: { enabled: true },
      urls: [],
      viaKodeConnect: true,
    });
    expect(machines.find((m) => m.environmentId === mini.environmentId)).toEqual({
      environmentId: mini.environmentId,
      label: "Mini",
      machine: "server",
      connected: false,
      connectOnly: true,
      linked: false,
      saved: null,
      urls: [],
      viaKodeConnect: true,
    });
    expect(
      machines.find((m) => m.environmentId === other.environmentId)?.viaKodeConnect,
    ).toBeUndefined();
  });

  it("uses Kode Connect only when both hosts support it and no routable direct address exists", () => {
    const here = (peerRelay: boolean) =>
      kodePresentation("environment-here", "Here", { peerRelay });
    const box = kodePresentation("environment-box", "Box");
    const direct = kodePresentation("environment-direct", "Direct", {
      reported: ["https://direct.ts.net"],
    });
    const instance = kodeConnectInstance("inst-1", [
      { id: "environment-here", label: "Here" },
      { id: "environment-box", label: "Box" },
      { id: "environment-direct", label: "Direct" },
    ]);
    const withoutSource = linkableMachines({
      environments: [here(false), box, direct],
      threadEnvironmentId: EnvironmentId.make("environment-here"),
      links: [],
      connect: new Map(),
      kodeConnect: [instance],
    });
    expect(withoutSource.some((m) => m.viaKodeConnect)).toBe(false);
    expect(withoutSource.some((m) => m.connectOnly)).toBe(false);

    const withoutService = linkableMachines({
      environments: [here(true), box, direct],
      threadEnvironmentId: EnvironmentId.make("environment-here"),
      links: [],
      connect: new Map(),
      kodeConnect: [{ ...instance, peerRelaySupported: false }],
    });
    expect(withoutService.some((m) => m.viaKodeConnect)).toBe(false);
    expect(withoutService.some((m) => m.connectOnly)).toBe(false);

    const withDirect = linkableMachines({
      environments: [here(true), box, direct],
      threadEnvironmentId: EnvironmentId.make("environment-here"),
      links: [],
      connect: new Map(),
      kodeConnect: [instance],
    });
    expect(withDirect.find((m) => m.environmentId === direct.environmentId)?.urls).toEqual([
      "https://direct.ts.net",
    ]);
    expect(
      withDirect.find((m) => m.environmentId === direct.environmentId)?.viaKodeConnect,
    ).toBeUndefined();
    expect(withDirect.find((m) => m.environmentId === box.environmentId)?.viaKodeConnect).toBe(
      true,
    );
  });

  it("marks saved machines on peer-relay instances when there is no source environment", () => {
    const box = kodePresentation("environment-box", "Box");
    const instance = kodeConnectInstance("inst-1", [
      { id: "environment-box", label: "Box" },
      { id: "environment-mini", label: "Mini" },
    ]);
    const machines = linkableMachines({
      environments: [box],
      threadEnvironmentId: null,
      links: [],
      connect: new Map(),
      kodeConnect: [instance],
    });
    expect(machines).toHaveLength(1);
    expect(machines[0]?.viaKodeConnect).toBe(true);
  });

  it("prefers Kode Connect over the desktop channel when both apply", () => {
    const local = presentation("environment-local", "Mac", {
      saved: ["http://127.0.0.1:3773"],
    });
    const remote = kodePresentation("environment-remote", "Remote", { peerRelay: true });
    const instance = kodeConnectInstance("inst-1", [
      { id: "environment-local", label: "Mac" },
      { id: "environment-remote", label: "Remote" },
    ]);
    const [machine] = linkableMachines({
      environments: [local, remote],
      threadEnvironmentId: remote.environmentId,
      links: [],
      connect: new Map(),
      kodeConnect: [instance],
      reversePeer: { localEnvironmentId: local.environmentId, supported: true },
    });
    expect(machine).toMatchObject({ viaKodeConnect: true });
    expect(machine?.viaReverseTunnel).toBeUndefined();
  });
});

describe("linkPairing", () => {
  const saved = (
    connection: Partial<EnvironmentPresentation["connection"]> = {},
    enabled = true,
  ) => ({
    saved: {
      enabled,
      connection: { phase: "connected" as const, error: null, traceId: null, ...connection },
    },
  });
  const ready = {
    machine: saved(),
    needsAddress: false,
    prepared: true,
    access: "granted" as const,
    mintFailed: false,
    pasted: false,
    pasteChosen: false,
  };

  it("creates codes only on a saved machine at its own addresses, once it is ready", () => {
    expect(linkPairing(ready)).toEqual({ kind: "mint" });
    // Anything can answer at a typed address, or as a machine this app has no session with.
    expect(linkPairing({ ...ready, needsAddress: true })).toEqual({
      kind: "manual",
      denied: false,
    });
    expect(linkPairing({ ...ready, machine: { saved: null } })).toEqual({
      kind: "manual",
      denied: false,
    });
    expect(linkPairing({ ...ready, machine: undefined }).kind).toBe("manual");
    expect(linkPairing({ ...ready, mintFailed: true }).kind).toBe("manual");
    expect(linkPairing({ ...ready, access: "denied" })).toEqual({ kind: "manual", denied: true });
    // Still asking the machine is not a reason to ask the user for a code.
    expect(linkPairing({ ...ready, access: "pending" })).toEqual({ kind: "checking" });
    expect(linkPairing({ ...ready, prepared: false })).toEqual({ kind: "checking" });
  });

  it("says why a saved machine cannot create a code yet", () => {
    const reason = (machine: ReturnType<typeof saved>) =>
      linkPairing({ ...ready, machine, access: "pending", prepared: false });
    expect(reason(saved({ phase: "reconnecting", error: "refused" }))).toEqual({
      kind: "unavailable",
      reason: "offline",
    });
    expect(reason(saved({}, false))).toEqual({ kind: "unavailable", reason: "disabled" });
    expect(reason(saved({ phase: "reconnecting", awaitingApproval: true }))).toMatchObject({
      reason: "approval",
    });
    expect(reason(saved({ phase: "error" }))).toMatchObject({ reason: "failed" });
    expect(reason(saved({ phase: "connecting" }))).toMatchObject({ reason: "connecting" });
    // A failed attempt is not a reason to ask for a code while the machine is away.
    expect(
      linkPairing({ ...ready, machine: saved({ phase: "reconnecting" }), mintFailed: true }),
    ).toMatchObject({ kind: "unavailable" });
    // A saved machine with no address yet still says it is away, so Reconnect can find one.
    expect(
      linkPairing({ ...ready, machine: saved({ phase: "reconnecting" }), needsAddress: true }),
    ).toMatchObject({ kind: "unavailable", reason: "offline" });
  });

  it("uses a typed code across connection changes, and asking to paste only while it must", () => {
    const offline = { ...ready, machine: saved({ phase: "reconnecting" }) };
    expect(linkPairing({ ...offline, pasted: true })).toEqual({ kind: "manual", denied: false });
    expect(linkPairing({ ...ready, pasted: true })).toEqual({ kind: "manual", denied: false });
    expect(linkPairing({ ...ready, access: "denied", pasted: true })).toEqual({
      kind: "manual",
      denied: true,
    });
    expect(linkPairing({ ...offline, pasteChosen: true }).kind).toBe("manual");
    expect(linkPairing({ ...ready, pasteChosen: true })).toEqual({ kind: "mint" });
    // Once codes can be created again the choice is dropped, so a later outage offers Reconnect.
    expect(staleLinkChoices({ ...ready, pasteChosen: true }).pasteChosen).toBe(true);
    expect(staleLinkChoices({ ...offline, pasteChosen: true }).pasteChosen).toBe(false);
    // A failed code is dropped while the machine is away, even with a code typed meanwhile.
    expect(staleLinkChoices({ ...offline, mintFailed: true, pasted: true }).mintFailed).toBe(true);
    expect(staleLinkChoices({ ...ready, mintFailed: true }).mintFailed).toBe(false);
  });
});

describe("linkRequestTarget", () => {
  const box = {
    environmentId: EnvironmentId.make("environment-box"),
    label: "Box",
    machine: "server",
    connected: true,
    connectOnly: false,
    linked: false,
    saved: null,
    urls: ["http://10.0.0.2:3773", "https://box.t3connect.example/"],
  } as const;

  it("takes a machine from an address the agent gave only where this app already reaches it", () => {
    // Anything can answer at an address as the box, so an id beside one is not trusted.
    const unfamiliar = {
      url: "https://other.example",
      environmentId: box.environmentId,
      label: "Box",
    };
    expect(linkRequestTarget(unfamiliar, [box], null)).toEqual({ kind: "address" });
    expect(linkRequestTarget(unfamiliar, [box], box.environmentId)).toEqual({ kind: "address" });
    expect(linkRequestTargetName(unfamiliar)).toBe("https://other.example");
    // A username in the address must not pass for the host the code goes to.
    expect(linkRequestTargetName({ url: "https://box.t3connect.example@other.example/x" })).toBe(
      "https://other.example",
    );
    // A known address in another spelling is the box, linked at its own addresses only.
    expect(
      linkRequestTarget({ url: "https://BOX.t3connect.example:443/mcp" }, [box], null),
    ).toEqual({
      kind: "machine",
      environmentId: box.environmentId,
      label: "Box",
      urls: box.urls,
      linked: false,
    });
    expect(linkRequestTarget({ url: "http://box.t3connect.example" }, [box], null)).toEqual({
      kind: "address",
    });
    expect(linkRequestTarget({ url: "not a url" }, [box], null)).toEqual({ kind: "address" });
    expect(linkRequestTarget({ url: "blob:https://box.t3connect.example/1" }, [box], null)).toEqual(
      { kind: "address" },
    );
    // A private address two machines share names neither.
    const mini = { ...box, environmentId: EnvironmentId.make("environment-mini") };
    expect(linkRequestTarget({ url: "http://10.0.0.2:3773" }, [box, mini], null)).toEqual({
      kind: "address",
    });
  });

  it("links the machine the agent named or the user picked, at the addresses this app has", () => {
    expect(linkRequestTarget({ environmentId: box.environmentId }, [box], null)).toMatchObject({
      kind: "machine",
      label: "Box",
      urls: box.urls,
    });
    expect(linkRequestTarget({}, [box], box.environmentId)).toMatchObject({ kind: "machine" });
    expect(linkRequestTarget({}, [box], ANOTHER_ADDRESS)).toEqual({ kind: "address" });
    expect(linkRequestTarget({}, [box], null)).toEqual({ kind: "none" });
  });

  it("names a Kode Connect machine with no direct addresses", () => {
    const kode = { ...box, urls: [], viaKodeConnect: true };
    expect(linkRequestTarget({ environmentId: box.environmentId }, [kode], null)).toEqual({
      kind: "machine",
      environmentId: box.environmentId,
      label: "Box",
      urls: [],
      linked: false,
      viaKodeConnect: true,
    });
  });
});

describe("linkRequestFailureMessage", () => {
  it("passes through only known user-facing errors", () => {
    expect(
      linkRequestFailureMessage({ _tag: "PeerLinkRequestError", message: "Already answered." }),
    ).toBe("Already answered.");
    expect(linkRequestFailureMessage({ _tag: "SchemaError", message: "code=abc" })).toBe(
      "Could not answer the request. Try again.",
    );
  });
});
