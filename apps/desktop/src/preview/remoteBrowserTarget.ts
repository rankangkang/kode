import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DESKTOP_BROWSER_RELAY_PATH } from "@t3tools/contracts/desktopBrowser";

export function remoteBrowserTarget(runtimeTabId: string) {
  try {
    const parts: unknown = JSON.parse(runtimeTabId);
    if (
      !Array.isArray(parts) ||
      parts.length !== 4 ||
      ![parts[0], parts[1], parts[3]].every((part) => typeof part === "string" && part.length > 0)
    )
      return null;
    const [environmentId, threadId, , tabId] = parts as [string, string, unknown, string];
    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId,
      tabId,
      sessionKey: remoteBrowserSessionKey(environmentId, threadId),
    };
  } catch {
    return null;
  }
}

export function isRemoteBrowserRelayUrl(runtimeTabId: string, rawUrl: string) {
  const target = remoteBrowserTarget(runtimeTabId);
  if (!target) return false;
  try {
    const url = new URL(rawUrl);
    return (
      ["ws:", "wss:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname.endsWith(DESKTOP_BROWSER_RELAY_PATH) &&
      url.searchParams.get("environmentId") === target.environmentId &&
      url.searchParams.get("threadId") === target.threadId &&
      url.searchParams.get("tabId") === target.tabId
    );
  } catch {
    return false;
  }
}

export const remoteBrowserSessionKey = (environmentId: string, threadId: string) =>
  JSON.stringify([environmentId, threadId]);
