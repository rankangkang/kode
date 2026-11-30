import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({
  MessageChannelMain: class {
    port1 = Object.assign(new NodeEvents.EventEmitter(), { close: vi.fn(), start: vi.fn() });
    port2 = Object.assign(new NodeEvents.EventEmitter(), { close: vi.fn() });
    constructor() {
      ports.push(this.port1);
    }
  },
}));

import { requestWorkspaceClose } from "./WorkspaceClose.ts";
import { PREPARE_WORKSPACE_CLOSE_CHANNEL } from "../ipc/channels.ts";

const ports: NodeEvents.EventEmitter[] = [];
function makeWindow() {
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
    postMessage: vi.fn(),
  });
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
  });
  return { window: window as unknown as Electron.BrowserWindow, contents };
}

it.each([true, false])(
  "honors the renderer's decision (%s) after acknowledging the request",
  async (allowed) => {
    vi.useFakeTimers();
    try {
      const { window, contents } = makeWindow();
      const request = requestWorkspaceClose(window, "window");
      expect(contents.postMessage).toHaveBeenCalledWith(PREPARE_WORKSPACE_CLOSE_CHANNEL, "window", [
        expect.anything(),
      ]);
      const port = ports.at(-1)!;
      port.emit("message", { data: "ready" });
      await vi.advanceTimersByTimeAsync(10000);
      port.emit("message", { data: allowed });
      await expect(request).resolves.toBe(allowed);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("does not permit a quit when the renderer did not acknowledge the request", async () => {
  vi.useFakeTimers();
  try {
    const request = requestWorkspaceClose(makeWindow().window, "quit");
    await vi.advanceTimersByTimeAsync(3000);
    await expect(request).resolves.toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
