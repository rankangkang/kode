import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ enabled: false, calls: vi.fn(), shown: vi.fn() }));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: {
    remoteSharing: async (input: { enabled?: boolean }) => {
      if (input.enabled !== undefined) state.enabled = input.enabled;
      return { enabled: state.enabled, hostId: "this-desktop", hostName: "My laptop" };
    },
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: state.calls,
  squashAtomCommandFailure: () => new Error("Request failed"),
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/state/preview", () => ({ previewEnvironment: { answerBrowserOpen: "answer" } }));
vi.mock("~/state/presentation", () => ({ environmentSummaries: {} }));
vi.mock("~/state/session", () => ({
  useEnvironmentScope: vi.fn(),
  usePreparedConnection: vi.fn(),
}));
vi.mock("~/previewStateStore", () => ({
  applyPreviewServerSnapshot: vi.fn(),
  updatePreviewServerSnapshot: vi.fn(),
}));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: { getState: () => ({ openBrowser: state.shown }) },
}));
vi.mock("./browserDefaults", () => ({
  resolveBrowserDefaults: async () => ({
    profileId: "local-profile",
    viewport: { _tag: "fill" },
    appearance: "system",
    zoomFactor: 1,
  }),
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { openNativeBrowserRequest } from "./nativeBrowserRequests";

describe("native browser consent", () => {
  it("opens only under a live device grant, deduplicates consent, and uses the device profile", async () => {
    state.enabled = false;
    state.calls.mockReset().mockResolvedValue({ _tag: "Success", value: { tabId: "native-tab" } });
    state.shown.mockReset();
    const ref = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
    const request = TurnItemId.make("request-1");
    await openNativeBrowserRequest(ref, request, false);
    expect(state.calls).not.toHaveBeenCalled();
    await Promise.all([
      openNativeBrowserRequest(ref, request, true),
      openNativeBrowserRequest(ref, request, true),
    ]);
    expect(state.calls).toHaveBeenCalledTimes(1);
    expect(state.calls.mock.calls[0]?.[2]).toMatchObject({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        turnItemId: request,
        answer: {
          type: "open",
          hostId: "this-desktop",
          hostLabel: "My laptop",
          profileId: "local-profile",
        },
      },
    });
    state.enabled = false;
    await openNativeBrowserRequest(ref, TurnItemId.make("request-2"), false);
    expect(state.calls).toHaveBeenCalledTimes(1);
    state.enabled = true;
    await openNativeBrowserRequest(ref, TurnItemId.make("request-2"), false);
    expect(state.calls).toHaveBeenCalledTimes(2);
    expect(state.shown).toHaveBeenCalledTimes(1);
  });
});
