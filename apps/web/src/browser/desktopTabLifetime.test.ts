import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { closeTab, createTab, stopBrowserRecording } = vi.hoisted(() => ({
  closeTab: vi.fn<(tabId: string) => Promise<void>>(async () => undefined),
  createTab: vi.fn<() => Promise<void>>(),
  stopBrowserRecording: vi.fn(async () => null),
}));

vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { closeTab, createTab },
}));

vi.mock("./browserRecording", () => ({
  stopBrowserRecording,
}));

import { acquireDesktopTab } from "./desktopTabLifetime";
import { __setClientSettingsForTests } from "~/hooks/useSettings";

describe("desktopTabLifetime", () => {
  beforeEach(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    closeTab.mockClear();
    createTab.mockClear();
    stopBrowserRecording.mockClear();
    vi.stubGlobal("window", globalThis);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("waits for an in-flight close before recreating a reacquired tab", async () => {
    vi.useFakeTimers();
    let resolveClose: (() => void) | undefined;
    createTab.mockResolvedValue(undefined);
    closeTab.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveClose = resolve;
      }),
    );

    const initial = acquireDesktopTab("tab_close_reacquire");
    await initial.ready;
    initial.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(closeTab).toHaveBeenCalledWith("tab_close_reacquire");

    const reacquired = acquireDesktopTab("tab_close_reacquire");
    expect(createTab).toHaveBeenCalledTimes(1);

    resolveClose?.();
    await reacquired.ready;
    expect(createTab).toHaveBeenCalledTimes(2);
  });

  it("retries a failed creation on reacquisition without closing or duplicating the tab", async () => {
    vi.useFakeTimers();
    createTab.mockRejectedValueOnce(new Error("Access paused")).mockResolvedValue(undefined);
    const initial = acquireDesktopTab("tab_retry_native", undefined, {
      hostId: "this-device",
      enabled: false,
    });
    await expect(initial.ready).rejects.toThrow("Access paused");
    initial.release();
    const paused = acquireDesktopTab("tab_retry_native", undefined, {
      hostId: "this-device",
      enabled: false,
    });
    await expect(paused.ready).rejects.toThrow("Access paused");
    expect(createTab).toHaveBeenCalledTimes(1);
    paused.release();
    const retried = acquireDesktopTab("tab_retry_native", undefined, {
      hostId: "this-device",
      enabled: true,
    });
    await retried.ready;
    expect(createTab).toHaveBeenCalledTimes(2);
    expect(closeTab).not.toHaveBeenCalled();
    retried.release();
    await vi.advanceTimersByTimeAsync(0);
  });
});
