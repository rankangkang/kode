import type { ScopedThreadRef } from "@t3tools/contracts";
import { AuthPreviewOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react";
import * as Option from "effect/Option";
import { useRemoteBrowserSharing, setRemoteBrowserSharing } from "~/browser/remoteBrowserSharing";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";

export function RemoteBrowserSharingButton({
  threadRef,
  runtimeTabId,
}: {
  threadRef: ScopedThreadRef;
  runtimeTabId: string;
}) {
  const gt = useGT();
  const sharing = useRemoteBrowserSharing(threadRef, runtimeTabId);
  const prepared = Option.getOrNull(usePreparedConnection(threadRef.environmentId));
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  if (
    !window.desktopBridge?.preview?.remoteSharing ||
    (!sharing.enabled &&
      (!allowed || prepared?.descriptor?.capabilities.desktopBrowserRelay !== true))
  )
    return null;
  return (
    <Button
      size="xs"
      variant={sharing.enabled ? "secondary" : "outline"}
      aria-pressed={sharing.enabled}
      title={gt(
        "Allow agents in this thread to read and operate its browser tabs on this device. Interacting with a page pauses sharing.",
      )}
      onClick={() => {
        void setRemoteBrowserSharing(threadRef, !sharing.enabled).catch(() => {
          toastManager.add({ type: "error", title: gt("Could not change browser sharing") });
        });
      }}
    >
      {sharing.enabled ? gt("Pause agent access") : gt("Share with agent")}
    </Button>
  );
}
