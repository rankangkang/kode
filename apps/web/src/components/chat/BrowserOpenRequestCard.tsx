import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react";
import { CheckIcon, GlobeIcon, MinusIcon } from "lucide-react";
import { useState } from "react";

import { openNativeBrowserRequest } from "~/browser/nativeBrowserRequests";
import { useRemoteBrowserSharing } from "~/browser/remoteBrowserSharing";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { isElectron } from "~/env";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewEnvironment } from "~/state/preview";
import { Button } from "../ui/button";
import { WorkLogRow } from "./WorkLog";

export function BrowserOpenRequestCard({
  environmentId,
  item,
  visibility,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "browser_open_request" }>;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const gt = useGT();
  const allowed = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const answer = useAtomCommand(previewEnvironment.answerBrowserOpen);
  const ref = scopeThreadRef(environmentId, item.threadId);
  const sharing = useRemoteBrowserSharing(ref);
  const defaults = useBrowserDefaults();
  const previews = useThreadPreviewState(ref);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending =
    item.browserStatus === "pending" && item.status === "waiting" && visibility === "local";
  const opened = item.browserStatus === "opened";
  const opening = item.browserStatus === "opening" && item.status === "running";
  const failed = item.browserStatus === "failed";
  const device = sharing.hostName ?? gt`This device`;
  const profile =
    defaults.profiles.find((entry) => entry.id === defaults.profileId)?.name ?? defaults.profileId;
  const existingTab = item.tabId ? previews.sessions[item.tabId] : undefined;
  const canView = isElectron && existingTab !== undefined && item.hostId === sharing.hostId;
  const viewExisting = () => {
    if (item.tabId) useRightPanelStore.getState().openBrowser(ref, item.tabId);
  };
  if (!pending && !opening && !failed) {
    const Icon = opened ? CheckIcon : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {opened
              ? gt`Opened a browser tab on the approved device`
              : item.browserStatus === "declined"
                ? gt`Browser access declined`
                : item.failureReason === "timed_out"
                  ? gt`Browser request expired`
                  : gt`Native browser request closed`}
            {item.hostLabel ? <> · {item.hostLabel}</> : null}
          </>
        }
        trailing={
          canView ? (
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={!allowed}
              onClick={viewExisting}
            >{gt`View browser`}</Button>
          ) : undefined
        }
      />
    );
  }
  const respond = async (open: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (open)
        await openNativeBrowserRequest(scopeThreadRef(environmentId, item.threadId), item.id, true);
      else {
        const result = await answer({
          environmentId,
          input: { threadId: item.threadId, turnItemId: item.id, answer: { type: "decline" } },
        });
        if (result._tag === "Failure")
          setError(thrownErrorMessage(squashAtomCommandFailure(result)));
      }
    } catch (cause) {
      setError(thrownErrorMessage(cause));
    }
    setBusy(false);
  };
  return (
    <section
      data-v2-item-type={item.type}
      aria-label={gt`Native browser request`}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <GlobeIcon className="size-3.5 shrink-0 text-icon-muted" aria-hidden />
        {pending
          ? gt`Allow this thread to use this device's browser?`
          : opening
            ? gt`Opening browser on the approved device`
            : gt`Could not connect to the approved browser`}
      </h3>
      {item.url ? (
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{item.url}</p>
      ) : null}
      {pending ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Agents in this thread can open, read, and operate browser tabs on this device until you
            pause access or quit the app.
          </T>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {opening
            ? gt`Access was allowed. Waiting for the desktop browser to connect.`
            : gt`Access was allowed, but the desktop browser did not connect. Open the existing tab and check agent access in Browser.`}
        </p>
      )}
      {pending && isElectron ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">{gt`Device: ${{ device }} · Browser profile: ${{ profile }}`}</p>
      ) : item.hostLabel ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">{item.hostLabel}</p>
      ) : null}
      {!isElectron && pending ? (
        <p className="text-xs text-muted-foreground">
          <T>Open this thread in the desktop app to allow access on that device.</T>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {canView ? (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="outline"
            disabled={!allowed}
            onClick={viewExisting}
          >{gt`View browser`}</Button>
        </div>
      ) : null}
      {pending ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={!allowed || busy}
            onClick={() => void respond(false)}
          >
            <T>Not now</T>
          </Button>
          <Button
            size="sm"
            disabled={!isElectron || !sharing.hostId || !allowed || busy}
            onClick={() => void respond(true)}
          >
            {sharing.previouslyShared && !sharing.enabled
              ? gt`Resume access and open`
              : gt`Allow access and open`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
