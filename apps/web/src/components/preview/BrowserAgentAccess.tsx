import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react";
import * as Option from "effect/Option";
import { useRemoteBrowserSharing, setRemoteBrowserSharing } from "~/browser/remoteBrowserSharing";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useState } from "react";
import { previewBridge } from "./previewBridge";

export function BrowserAgentAccess({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const sharing = useRemoteBrowserSharing(threadRef);
  const defaults = useBrowserDefaults();
  const [busy, setBusy] = useState(false);
  const prepared = Option.getOrNull(usePreparedConnection(threadRef.environmentId));
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  if (
    !previewBridge?.remoteSharing ||
    (!sharing.enabled &&
      !sharing.previouslyShared &&
      (!allowed || prepared?.descriptor?.capabilities.desktopBrowserRelay !== true))
  )
    return null;
  const device = sharing.hostName ?? gt`This device`;
  const profile =
    defaults.profiles.find((entry) => entry.id === defaults.profileId)?.name ?? defaults.profileId;
  return (
    <div
      data-browser-agent-access
      className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2"
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-foreground">
          {sharing.enabled
            ? gt`This device's browser is shared with agents`
            : sharing.previouslyShared
              ? gt`Sharing this device's browser is paused`
              : gt`This device's browser is not shared with agents`}
        </p>
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {gt`New tabs use ${{ profile }} on ${{ device }}.`}
        </p>
        {!sharing.enabled && !sharing.previouslyShared ? (
          <p className="text-xs text-muted-foreground">
            {gt`Allow this thread to open, read, and operate tabs on this device until you pause access or quit the app.`}
          </p>
        ) : null}
      </div>
      <Button
        size="xs"
        variant={sharing.enabled ? "secondary" : "outline"}
        aria-pressed={sharing.enabled}
        disabled={
          busy ||
          !sharing.hostId ||
          (!sharing.enabled &&
            (!allowed || prepared?.descriptor?.capabilities.desktopBrowserRelay !== true))
        }
        title={gt`Allow agents in this thread to open, read, and operate browser tabs on this device. Interacting with a page pauses sharing.`}
        onClick={() => {
          setBusy(true);
          void setRemoteBrowserSharing(threadRef, !sharing.enabled)
            .catch(() => {
              toastManager.add({ type: "error", title: gt`Could not change browser sharing` });
            })
            .finally(() => setBusy(false));
        }}
      >
        {sharing.enabled
          ? gt`Pause agent access`
          : sharing.previouslyShared
            ? gt`Resume agent access`
            : gt`Allow agent access`}
      </Button>
    </div>
  );
}
