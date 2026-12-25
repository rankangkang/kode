import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EditorOpenRequest } from "@t3tools/contracts/editorWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";

import { openEditorRequest } from "~/editor/editorOpenRequests";
import { subscribeAtomChanges } from "~/rpc/atomRegistry";
import { environmentSummaries } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";

function EditorRequestEnvironment({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const router = useRouter();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const supported = prepared?.descriptor?.capabilities.editorOpenRequests === true;
  const lastHandledRequestIdRef = useRef<string | null>(null);

  const receive = useEffectEvent((request: EditorOpenRequest) => {
    if (request.requestId === lastHandledRequestIdRef.current) return;
    lastHandledRequestIdRef.current = request.requestId;
    const routeThreadRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    openEditorRequest(environmentId, request, {
      routeThreadRef,
      navigate: (threadRef: ScopedThreadRef) => {
        if (
          routeThreadRef !== null &&
          scopedThreadKey(routeThreadRef) === scopedThreadKey(threadRef)
        ) {
          return;
        }
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
      },
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes live editor-open requests from the connected server
  useEffect(() => {
    if (!allowed || !supported) return;
    return subscribeAtomChanges(
      serverEnvironment.editorOpenRequests({ environmentId, input: {} }),
      (result) => {
        if (AsyncResult.isSuccess(result)) receive(result.value);
      },
    );
  }, [allowed, environmentId, supported]);

  return null;
}

export function EditorOpenRequestsCoordinator() {
  const environments = useAtomValue(environmentSummaries.connectedEnvironmentIdsAtom);
  return environments.map((environmentId) => (
    <EditorRequestEnvironment key={environmentId} environmentId={environmentId} />
  ));
}
