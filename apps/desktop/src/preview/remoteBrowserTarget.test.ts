import { expect, test } from "vite-plus/test";
import { isRemoteBrowserRelayUrl, remoteBrowserTarget } from "./remoteBrowserTarget.ts";

test("a desktop relay remains bound to its environment, thread and tab", () => {
  const id = JSON.stringify(["environment-1", "thread-1", "epoch", "tab-1"]);
  const url =
    "wss://host/api/preview-stream/desktop?environmentId=environment-1&threadId=thread-1&tabId=tab-1";
  expect(remoteBrowserTarget(id)?.sessionKey).toBe(JSON.stringify(["environment-1", "thread-1"]));
  expect(isRemoteBrowserRelayUrl(id, url)).toBe(true);
  for (const next of [
    url.replace("thread-1", "thread-2"),
    url.replace("environment-1", "environment-2"),
    url.replace("tab-1", "tab-2"),
    url.replace("wss:", "https:"),
    url.replace("/desktop", "/ws"),
  ])
    expect(isRemoteBrowserRelayUrl(id, next)).toBe(false);
  expect(remoteBrowserTarget("not a runtime tab")).toBeNull();
});
