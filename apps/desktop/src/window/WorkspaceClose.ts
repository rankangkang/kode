// oxlint-disable effecttsgo/global-timers -- Electron's close-request handshake runs at a native callback boundary.
import * as Electron from "electron";
import { PREPARE_WORKSPACE_CLOSE_CHANNEL } from "../ipc/channels.ts";

export function requestWorkspaceClose(
  window: Electron.BrowserWindow,
  reason: "window" | "quit",
): Promise<boolean> {
  if (window.isDestroyed()) return Promise.resolve(true);
  const contents = window.webContents;
  if (contents.isDestroyed() || contents.isCrashed() || contents.isLoadingMainFrame()) {
    return Promise.resolve(true);
  }
  const { port1, port2 } = new Electron.MessageChannelMain();
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (allowed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      contents.removeListener("render-process-gone", onGone);
      window.removeListener("closed", onGone);
      port1.close();
      resolve(allowed);
    };
    const onGone = () => finish(true);
    // Bound the handshake, not the time the user spends deciding whether to save.
    const timeout = setTimeout(() => finish(false), 3000);
    contents.once("render-process-gone", onGone);
    window.once("closed", onGone);
    port1.on("message", ({ data }) => {
      if (data === "ready") clearTimeout(timeout);
      else if (typeof data === "boolean") finish(data);
    });
    port1.on("close", () => finish(false));
    port1.start();
    try {
      contents.postMessage(PREPARE_WORKSPACE_CLOSE_CHANNEL, reason, [port2]);
    } catch {
      port2.close();
      finish(contents.isDestroyed() || contents.isCrashed());
    }
  });
}
