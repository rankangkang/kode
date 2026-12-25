import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ readAccess: vi.fn() }));
vi.mock("./previewStream", () => ({ readPreviewStreamAccess: mocks.readAccess }));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => ({ settings: { linkedEnvironmentsEnabled: true }, environment: { label: "VPS" } }),
  },
}));
vi.mock("./server", () => ({ serverEnvironment: { configValueAtom: vi.fn() } }));
vi.mock("./peerLinks", () => ({ peerLinkEnvironment: { list: vi.fn() } }));
vi.mock("./environments", () => ({ useEnvironments: vi.fn() }));

import { prepareDesktopPeerBridge, finishDesktopPeerBridge } from "./desktopPeerBridge";

it.each(["", "/e/host-1", "/hosts/my%20host"])(
  "preserves the remote endpoint prefix %s when opening a desktop channel",
  async (prefix) => {
    const remoteId = EnvironmentId.make("remote");
    const localId = EnvironmentId.make("local");
    const list = vi.fn().mockResolvedValue([]);
    const update = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", { desktopBridge: { peerBridge: { list, update } } });
    mocks.readAccess.mockResolvedValue({
      httpBase: `https://remote.test${prefix}/api/preview-stream`,
      wsBase: `wss://remote.test${prefix}/api/preview-stream`,
      query: { wsTicket: "test-ticket" },
      credentials: false,
    });
    try {
      expect((await prepareDesktopPeerBridge(remoteId, localId))._tag).toBe("Success");
      expect(update).toHaveBeenLastCalledWith({
        type: "connect",
        remoteEnvironmentId: remoteId,
        url: `wss://remote.test${prefix}/api/peer-link/reverse-tunnel?wsTicket=test-ticket&peerEnvironmentId=local`,
      });
    } finally {
      finishDesktopPeerBridge(remoteId, { succeeded: true });
      mocks.readAccess.mockReset();
      vi.unstubAllGlobals();
    }
  },
);

it("rolls back a newly created grant when linking fails, while preserving pre-existing grants", async () => {
  const remoteId = EnvironmentId.make("remote");
  const localId = EnvironmentId.make("local");
  const list = vi.fn().mockResolvedValue([]);
  const update = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("window", { desktopBridge: { peerBridge: { list, update } } });
  mocks.readAccess.mockResolvedValue({
    httpBase: "https://remote.test/api/preview-stream",
    wsBase: "wss://remote.test/api/preview-stream",
    query: { wsTicket: "test-ticket" },
    credentials: false,
  });
  try {
    expect((await prepareDesktopPeerBridge(remoteId, localId))._tag).toBe("Success");
    finishDesktopPeerBridge(remoteId, { succeeded: false });
    expect(update).toHaveBeenLastCalledWith({
      type: "disable",
      remoteEnvironmentId: remoteId,
      localEnvironmentId: localId,
    });

    update.mockClear();
    list.mockResolvedValue([
      { remoteEnvironmentId: remoteId, localEnvironmentId: localId, label: "VPS", connected: true },
    ]);
    expect((await prepareDesktopPeerBridge(remoteId, localId))._tag).toBe("Success");
    finishDesktopPeerBridge(remoteId, { succeeded: false });
    expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ type: "disable" }));
  } finally {
    mocks.readAccess.mockReset();
    vi.unstubAllGlobals();
  }
});
