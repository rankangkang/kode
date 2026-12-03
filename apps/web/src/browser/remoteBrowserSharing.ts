import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";
import * as Option from "effect/Option";
import { create } from "zustand";
import { previewBridge } from "~/components/preview/previewBridge";
import { readPreviewStreamAccess } from "~/state/previewStream";
import { usePreparedConnection } from "~/state/session";

const EMPTY_SHARING = { enabled: false, hostId: "" };
const useSharingStore = create<{
  sessions: Record<string, typeof EMPTY_SHARING>;
}>(() => ({ sessions: {} }));
const sessionKey = (ref: ScopedThreadRef) => JSON.stringify([ref.environmentId, ref.threadId]);
function updateSharing(key: string, value: typeof EMPTY_SHARING) {
  const previous = useSharingStore.getState().sessions[key];
  if (previous?.enabled === value.enabled && previous.hostId === value.hostId) return;
  useSharingStore.setState((state) => ({ sessions: { ...state.sessions, [key]: value } }));
}

export function useRemoteBrowserSharing(ref: ScopedThreadRef, runtimeTabId?: string) {
  const key = sessionKey(ref);
  const state = useSharingStore((store) => store.sessions[key] ?? EMPTY_SHARING);
  const { environmentId, threadId } = ref;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop-owned grant and observes local revocation events
  useEffect(() => {
    if (!previewBridge?.remoteSharing) return;
    let disposed = false;
    void previewBridge
      .remoteSharing({ environmentId, threadId })
      .then((value) => {
        if (!disposed) updateSharing(key, value);
      })
      .catch(() => undefined);
    const stop = previewBridge.onStateChange((tabId, changed) => {
      if (runtimeTabId !== tabId || changed.agentSharing === undefined) return;
      const current = useSharingStore.getState().sessions[key];
      if (current) updateSharing(key, { ...current, enabled: changed.agentSharing });
    });
    return () => {
      disposed = true;
      stop();
    };
  }, [environmentId, threadId, key, runtimeTabId]);
  return state;
}

export async function setRemoteBrowserSharing(ref: ScopedThreadRef, enabled: boolean) {
  const state = await previewBridge?.remoteSharing({ ...ref, enabled });
  if (state) updateSharing(sessionKey(ref), state);
}

export function useRemoteBrowserRelay(
  ref: ScopedThreadRef,
  runtimeTabId: string,
  enabled: boolean,
  tabId: string,
) {
  const sharing = useRemoteBrowserSharing(ref, runtimeTabId);
  const connection = usePreparedConnection(ref.environmentId);
  const prepared = Option.getOrNull(connection);
  const supported = prepared?.descriptor?.capabilities.desktopBrowserRelay === true;
  const { environmentId, threadId } = ref;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the explicitly shared native tab attached to the authenticated environment transport
  useEffect(() => {
    if (
      !prepared ||
      !enabled ||
      !supported ||
      !sharing.enabled ||
      !sharing.hostId ||
      !previewBridge?.connectRemoteBrowser
    )
      return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = async () => {
      const access = await readPreviewStreamAccess(environmentId, true);
      if (!disposed && access) {
        const url = new URL(`${access.wsBase.replace(/\/$/, "")}/desktop`);
        for (const [name, value] of Object.entries(access.query)) url.searchParams.set(name, value);
        for (const [name, value] of Object.entries({
          environmentId,
          threadId,
          hostId: sharing.hostId,
          tabId,
        }))
          url.searchParams.set(name, value);
        await previewBridge?.connectRemoteBrowser(runtimeTabId, url.href).catch(() => undefined);
      }
      if (!disposed)
        timer = setTimeout(() => {
          void connect();
        }, 5_000);
    };
    void connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      void previewBridge?.connectRemoteBrowser(runtimeTabId).catch(() => undefined);
    };
  }, [
    enabled,
    supported,
    sharing.enabled,
    sharing.hostId,
    environmentId,
    threadId,
    runtimeTabId,
    tabId,
    prepared,
  ]);
}
