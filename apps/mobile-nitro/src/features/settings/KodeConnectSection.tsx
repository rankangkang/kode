import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  presentKodeConnectTunnelCaRecovery,
  presentKodeConnectTunnelStatus,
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
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { View } from "nitro-ui-renderer";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { connectHost, connectManagement } from "../../connection/connect.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ActionRow, Note } from "./controls.tsx";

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
  const theme = useTheme();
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
  const instances = useAtomValue(connectManagement.instances);
  const canConfigure = useEnvironmentScope(props.environmentId, AuthRelayConfigureScope);
  const canWrite = useEnvironmentScope(props.environmentId, AuthRelayWriteScope);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (presentation === null) return null;
  const link = hostState?.link;
  if (!link || link.state !== "active") return null;
  const tunnel = presentKodeConnectTunnelStatus(link, hostState?.tunnelStatus, m);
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
  const serviceHost = link.binding.serviceId.replace(/^https:\/\//u, "");
  const statusLabel = tunnel?.label ?? m(msg("Linked"));
  const subtitle = `${link.binding.owner.subject} · ${statusLabel}`;
  const iconColor = tunnel?.tone === "error" ? theme.danger : theme.muted;
  const guidance = actionable
    ? m(msg("The relay tunnel certificate is not trusted. Refresh it without unlinking this host."))
    : (tunnel?.guidance ?? null);
  return (
    <View layout={{ gap: 8 }}>
      <GroupedSection title={m(msg("Kode Connect"))}>
        <GroupedRow icon="cloud" iconColor={iconColor} title={serviceHost} subtitle={subtitle} />
        {actionable ? (
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Refresh tunnel certificate"))}
            busyTitle={m(msg("Refreshing certificate…"))}
            busy={busy}
            onPress={() => void refreshCertificate()}
          />
        ) : null}
      </GroupedSection>
      {guidance !== null ? (
        <Note {...(tunnel?.tone === "error" ? { tone: "danger" as const } : {})}>{guidance}</Note>
      ) : null}
      {notice !== null ? <Note>{notice}</Note> : null}
      {error !== null ? <Note tone="danger">{error}</Note> : null}
    </View>
  );
}
