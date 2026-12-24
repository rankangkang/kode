import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  presentKodeConnectHostAccess,
  presentKodeConnectTunnelCaRecovery,
} from "@t3tools/client-runtime/connect";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { connectHost, connectManagement } from "../../connection/connect.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, Note, TextBlock } from "./controls.tsx";

function failureText(
  result: AtomCommandResult<unknown, unknown>,
  resolve: MessageResolver,
): string | null {
  if (result._tag === "Success") return null;
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error
    ? (errorDisplayMessage(failure, resolve) ?? failure.message)
    : resolve(msg("The action could not be completed. Try again."));
}

/** Shared Kode Connect host status and in-place tunnel certificate recovery. */
export function KodeConnectSection(props: { readonly environmentId: EnvironmentId }) {
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const canRead = useEnvironmentScope(props.environmentId, AuthRelayReadScope);
  if (
    !canRead ||
    presentation === null ||
    !presentation.entry.enabled ||
    presentation.connection.phase !== "connected" ||
    presentation.serverConfig?.environment.capabilities.kodeConnectV1Host !== true
  )
    return null;
  return <KodeConnectSectionContent environmentId={props.environmentId} />;
}

function KodeConnectSectionContent(props: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(props.environmentId),
  );
  const statusAtom = connectHost.status({
    environmentId: props.environmentId,
    input: undefined,
  });
  const statusResult = useAtomValue(statusAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  const hostState = AsyncResult.getOrElse(statusResult, () => null);
  const checkedAt = statusResult._tag === "Success" ? statusResult.timestamp : null;
  const instances = useAtomValue(connectManagement.instances);
  const canConfigure = useEnvironmentScope(props.environmentId, AuthRelayConfigureScope);
  const canWrite = useEnvironmentScope(props.environmentId, AuthRelayWriteScope);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (presentation === null) return null;
  const access = presentKodeConnectHostAccess(
    {
      entry: presentation.entry,
      prepared,
      connection: presentation.connection,
      hostState,
      checkedAt,
    },
    m,
  );
  if (!access.connect.shared) return null;
  const recovery = presentKodeConnectTunnelCaRecovery({
    hostState,
    entry: presentation.entry,
    prepared,
    connection: presentation.connection,
    instances,
    canConfigure,
    canWrite,
    canElevate: false,
  });
  const actionable = recovery?.action === "available";
  const refreshCertificate = async () => {
    if (
      busy ||
      recovery?.action !== "available" ||
      recovery.instanceId === null ||
      recovery.generation === null
    )
      return;
    setBusy(true);
    setNotice(null);
    setError(null);
    const result = await runAtomCommand(appAtomRegistry, connectHost.refreshTunnelCa, {
      environmentId: props.environmentId,
      input: {
        instanceId: recovery.instanceId,
        generation: recovery.generation,
        bindingId: recovery.bindingId,
        hostKeyId: recovery.hostKeyId,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setNotice(
        m(
          msg(
            "The host binding was kept. The relay tunnel will reconnect with the new certificate.",
          ),
        ),
      );
    } else {
      setError(failureText(result, mNow));
    }
    refreshStatus();
  };
  return (
    <GroupedSection title={m(msg("Kode Connect"))}>
      <TextBlock
        title={access.headline}
        lines={[
          `${access.route.label} · ${access.route.status}`,
          `${access.connect.label} · ${access.connect.status}`,
          actionable ? undefined : access.connect.guidance,
          notice,
        ]}
      />
      {actionable ? (
        <ActionRow
          icon="arrow.clockwise"
          title={m(msg("Refresh tunnel certificate"))}
          busyTitle={m(msg("Refreshing certificate…"))}
          busy={busy}
          onPress={() => void refreshCertificate()}
        />
      ) : null}
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </GroupedSection>
  );
}
