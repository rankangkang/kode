import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { findPendingConnectReauth, hasConnectRecoveryTargets } from "./connectRecovery";

const source = {
  instanceId: "instance-1",
  serviceId: "https://connect.example.test",
  serviceKeyId: "service-key",
  issuer: "https://connect.example.test",
  subject: "user-1",
  bindingId: "binding-1",
  hostKeyId: "host-key",
  proofKeyThumbprint: "proof-key",
};

function instance(overrides: Partial<ConnectInstanceView> = {}): ConnectInstanceView {
  return {
    id: "instance-1",
    name: "Private Connect",
    providerId: "kode-connect",
    serviceId: "https://connect.example.test",
    enabled: true,
    environments: [],
    listed: false,
    refreshing: false,
    ...overrides,
  };
}

describe("Connect recovery launch targets", () => {
  it("keeps Home for enabled reauth, dormant selections, and signed-in hosts", () => {
    const dormantSelection = {
      environmentId: EnvironmentId.make("host-1"),
      label: "Alpha",
      enabled: true,
      source,
    };
    expect(
      hasConnectRecoveryTargets([
        instance({
          reauthRequired: true,
          pendingSelections: [dormantSelection],
        }),
      ]),
    ).toBe(true);
    expect(
      hasConnectRecoveryTargets([
        instance({
          pendingSelections: [{ ...dormantSelection, enabled: false }],
        }),
      ]),
    ).toBe(false);
    expect(
      hasConnectRecoveryTargets([
        instance({
          account: { subject: "user-1" },
          environments: [
            {
              environmentId: EnvironmentId.make("host-1"),
              label: "Alpha",
              endpoint: {
                httpBaseUrl: "https://host.example.test",
                wsBaseUrl: "wss://host.example.test",
              },
              availability: "online",
              source: { providerId: "kode-connect", ...source },
            },
          ],
        }),
      ]),
    ).toBe(true);
    expect(
      hasConnectRecoveryTargets([
        instance({
          enabled: false,
          reauthRequired: true,
          pendingSelections: [dormantSelection],
        }),
      ]),
    ).toBe(false);
  });

  it("matches an unknown thread to a pending selection on a reauth service", () => {
    const dormancy = instance({
      reauthRequired: true,
      pendingSelections: [
        {
          environmentId: EnvironmentId.make("host-1"),
          label: "Alpha",
          enabled: true,
          source,
        },
      ],
    });
    const environmentId = EnvironmentId.make("host-1");
    expect(findPendingConnectReauth([dormancy], environmentId)).toEqual({
      instance: dormancy,
      selection: dormancy.pendingSelections![0],
    });
    expect(
      findPendingConnectReauth([{ ...dormancy, reauthRequired: undefined }], environmentId),
    ).toBeNull();
    expect(findPendingConnectReauth([dormancy], EnvironmentId.make("unknown-host"))).toBeNull();
  });
});
