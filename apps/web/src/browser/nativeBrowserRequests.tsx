import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { BrowserOpenRequest } from "@t3tools/contracts/preview";
import { useEffect } from "react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { previewBridge } from "~/components/preview/previewBridge";
import { updatePreviewServerSnapshot, applyPreviewServerSnapshot } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { environmentSummaries } from "~/state/presentation";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { resolveBrowserDefaults } from "./browserDefaults";
import { setRemoteBrowserSharing, useRemoteBrowserSharing } from "./remoteBrowserSharing";

const opening = new Map<string, Promise<void>>();

export function openNativeBrowserRequest(
  ref: ScopedThreadRef,
  turnItemId: BrowserOpenRequest["turnItemId"],
  confirm: boolean,
): Promise<void> {
  const key = `${ref.environmentId}:${turnItemId}`;
  const existing = opening.get(key);
  if (existing) return existing;
  const work = (async () => {
    if (!previewBridge?.remoteSharing) return;
    const sharing = confirm
      ? await setRemoteBrowserSharing(ref, true)
      : await previewBridge.remoteSharing(ref);
    if (!sharing?.enabled) return;
    const defaults = await resolveBrowserDefaults();
    const opened = await runAtomCommand(appAtomRegistry, previewEnvironment.answerBrowserOpen, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        turnItemId,
        answer: {
          type: "open",
          hostId: sharing.hostId,
          ...(sharing.hostName === undefined ? {} : { hostLabel: sharing.hostName }),
          profileId: defaults.profileId,
          viewport: defaults.viewport,
          colorScheme: defaults.appearance,
          zoomFactor: defaults.zoomFactor,
        },
      },
    });
    if (opened._tag === "Failure") throw squashAtomCommandFailure(opened);
    if (opened.value === null) return;
    if (confirm) {
      applyPreviewServerSnapshot(ref, opened.value);
      useRightPanelStore.getState().openBrowser(ref, opened.value.tabId);
    } else {
      updatePreviewServerSnapshot(ref, opened.value);
    }
  })().finally(() => opening.delete(key));
  opening.set(key, work);
  return work;
}

function AuthorizedBrowserRequest({
  environmentId,
  request,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: BrowserOpenRequest;
}) {
  const ref = scopeThreadRef(environmentId, request.threadId);
  const sharing = useRemoteBrowserSharing(ref);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fulfills pending native browser requests only under this device's live thread grant
  useEffect(() => {
    if (
      !sharing.enabled ||
      (request.preferredHostId !== undefined && request.preferredHostId !== sharing.hostId)
    )
      return;
    void openNativeBrowserRequest(
      { environmentId, threadId: request.threadId },
      request.turnItemId,
      false,
    ).catch(() => undefined);
  }, [
    environmentId,
    request.threadId,
    request.turnItemId,
    request.preferredHostId,
    sharing.enabled,
    sharing.hostId,
  ]);
  return null;
}

const inactiveRequests = Atom.make<AsyncResult.AsyncResult<ReadonlyArray<BrowserOpenRequest>>>(
  AsyncResult.success([]),
);

function BrowserRequestEnvironment({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const requests = useAtomValue(
    allowed && prepared?.descriptor?.capabilities.desktopBrowserOpen === true
      ? previewEnvironment.browserOpenRequests({ environmentId, input: {} })
      : inactiveRequests,
  );
  return AsyncResult.isSuccess(requests)
    ? requests.value.map((request) => (
        <AuthorizedBrowserRequest
          key={request.turnItemId}
          environmentId={environmentId}
          request={request}
        />
      ))
    : null;
}

export function NativeBrowserRequests() {
  const environments = useAtomValue(environmentSummaries.connectedEnvironmentIdsAtom);
  return environments.map((environmentId) => (
    <BrowserRequestEnvironment key={environmentId} environmentId={environmentId} />
  ));
}
