import type { KodeConnectBinding, KodeConnectHostState } from "@t3tools/contracts/kode-connect";
import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { ConnectionCatalogEntry, ConnectionRoute } from "../connection/catalog.ts";
import type { PreparedConnection } from "../connection/model.ts";
import type { EnvironmentConnectionPresentation } from "../connection/presentation.ts";
import {
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
  type ConnectionRouteKind,
} from "../connection/routes.ts";
import type { ConnectInstanceView } from "./directory.ts";
import {
  isKodeConnectTunnelTrustError,
  presentKodeConnectTunnelStatus,
  type KodeConnectTunnelTone,
} from "./tunnelStatus.ts";

function activeConnectionRoute(
  entry: ConnectionCatalogEntry,
  prepared: Option.Option<PreparedConnection>,
): ConnectionRoute | null {
  const connection = Option.getOrNull(prepared);
  if (connection === null || connection.environmentId !== entry.target.environmentId) return null;
  const routeId = connectionRouteId(connection.target);
  return (
    connectionRoutes(entry).find((route) => connectionRouteId(route.target) === routeId) ?? {
      target: connection.target,
      profile: Option.none(),
    }
  );
}

export type KodeConnectHostAccessTone = KodeConnectTunnelTone;

export type KodeConnectHostRouteChannel =
  | "none"
  | "ssh"
  | "local"
  | "lan"
  | "tailscale"
  | "vpn"
  | "direct"
  | "kode-connect"
  | "t3-connect";

export type KodeConnectHostBindingChannel =
  | "unknown"
  | "unshared"
  | "relay-tunnel"
  | "local"
  | "tailscale"
  | "direct";

export interface KodeConnectHostChannelPresentation {
  readonly channel: string;
  readonly label: string;
  readonly status: string;
  readonly summary: string;
  readonly guidance: string | null;
  readonly errorCode: string | null;
  readonly tone: KodeConnectHostAccessTone;
  readonly checkedAt: number | null;
}

export interface KodeConnectHostAccessPresentation {
  readonly headline: string;
  readonly route: KodeConnectHostChannelPresentation & {
    readonly channel: KodeConnectHostRouteChannel;
    readonly kind: ConnectionRouteKind | null;
  };
  readonly connect: KodeConnectHostChannelPresentation & {
    readonly channel: KodeConnectHostBindingChannel;
    readonly shared: boolean;
  };
}

export interface KodeConnectTunnelCaRecovery {
  readonly action: "available" | "ssh" | "cli";
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly bindingId: string;
  readonly hostKeyId: string;
}

export function kodeConnectHostRouteIsIndependent(
  entry: ConnectionCatalogEntry | null,
  prepared: Option.Option<PreparedConnection>,
): boolean {
  if (entry === null) return false;
  const route = activeConnectionRoute(entry, prepared);
  return route !== null && route.target._tag !== "KodeConnectConnectionTarget";
}

export function presentKodeConnectTunnelCaRecovery(input: {
  readonly hostState: KodeConnectHostState | null;
  readonly entry: ConnectionCatalogEntry | null;
  readonly prepared: Option.Option<PreparedConnection>;
  readonly connection: EnvironmentConnectionPresentation | null;
  readonly instances: ReadonlyArray<
    Pick<
      ConnectInstanceView,
      | "id"
      | "providerId"
      | "enabled"
      | "generation"
      | "scopes"
      | "serviceId"
      | "signingKeyId"
      | "account"
    >
  >;
  readonly canConfigure: boolean;
  readonly canWrite: boolean;
  readonly canElevate: boolean;
}): KodeConnectTunnelCaRecovery | null {
  const hostState = input.hostState;
  const link = hostState?.link;
  if (
    !hostState ||
    !link ||
    link.state !== "active" ||
    link.binding.hostTunnelUrl === undefined ||
    !isKodeConnectTunnelTrustError(hostState.tunnelStatus?.errorCode)
  )
    return null;
  const base = {
    bindingId: link.binding.bindingId,
    hostKeyId: hostState.hostIdentity.keyId,
  };
  const instance = input.instances.find(
    (candidate) =>
      candidate.providerId === "kode-connect" &&
      candidate.enabled &&
      typeof candidate.generation === "string" &&
      candidate.scopes?.includes("host-links:write") === true &&
      matchesKodeConnectServiceBinding(candidate, link.binding),
  );
  if (
    instance === undefined ||
    input.connection?.phase !== "connected" ||
    !kodeConnectHostRouteIsIndependent(input.entry, input.prepared)
  ) {
    return { ...base, action: "cli", instanceId: null, generation: null };
  }
  const generation = instance.generation as string;
  if (input.canConfigure && input.canWrite) {
    return { ...base, action: "available", instanceId: instance.id, generation };
  }
  if (input.canElevate) {
    return { ...base, action: "ssh", instanceId: instance.id, generation };
  }
  return { ...base, action: "cli", instanceId: null, generation: null };
}

/** All three pieces identify the bound service; a shared service id alone is not enough. */
export function matchesKodeConnectServiceBinding(
  instance: Pick<ConnectInstanceView, "serviceId" | "signingKeyId" | "account">,
  binding: Pick<KodeConnectBinding, "serviceId" | "serviceIdentity" | "owner">,
): boolean {
  return (
    instance.serviceId === binding.serviceId &&
    instance.signingKeyId === binding.serviceIdentity.keyId &&
    instance.account?.issuer === binding.owner.issuer &&
    instance.account.subject === binding.owner.subject
  );
}

function routeStatus(
  connection: EnvironmentConnectionPresentation | null,
  resolve: M,
): { status: string; tone: KodeConnectHostAccessTone } {
  if (connection === null) {
    return { status: resolve(msg("Checking")), tone: "secondary" };
  }
  switch (connection.phase) {
    case "connected":
      return { status: resolve(msg({ context: "connection status" })`Connected`), tone: "success" };
    case "connecting":
      return { status: resolve(msg("Connecting")), tone: "warning" };
    case "reconnecting":
      return { status: resolve(msg("Reconnecting")), tone: "warning" };
    case "offline":
      return { status: resolve(msg({ context: "connection status" })`Offline`), tone: "secondary" };
    case "available":
      return { status: resolve(msg("Not connected")), tone: "secondary" };
    case "error":
      return { status: resolve(msg("Connection failed")), tone: "error" };
    case "unsupported":
      return { status: resolve(msg("Client not supported")), tone: "error" };
  }
}

function routeChannel(
  kind: ConnectionRouteKind,
  resolve: M,
): {
  channel: KodeConnectHostRouteChannel;
  label: string;
  summary: string;
} {
  switch (kind) {
    case "ssh":
      return {
        channel: "ssh",
        label: resolve(msg("SSH")),
        summary: resolve(msg("Currently connected to this host via SSH.")),
      };
    case "loopback":
      return {
        channel: "local",
        label: resolve(msg("Local")),
        summary: resolve(msg("Currently connected to this host locally.")),
      };
    case "lan":
      return {
        channel: "lan",
        label: "LAN",
        summary: resolve(msg("Currently connected to this host over LAN.")),
      };
    case "tailnet":
      return {
        channel: "tailscale",
        label: resolve(msg("Tailscale")),
        summary: resolve(msg("Currently connected to this host via Tailscale.")),
      };
    case "vpn":
      return {
        channel: "vpn",
        label: "VPN",
        summary: resolve(msg("Currently connected to this host over VPN.")),
      };
    case "public":
      return {
        channel: "direct",
        label: resolve(msg("Direct")),
        summary: resolve(msg("Currently connected to this host directly.")),
      };
    case "relay":
      return {
        channel: "t3-connect",
        label: resolve(msg("T3 Connect")),
        summary: resolve(msg("Currently connected to this host via T3 Connect.")),
      };
  }
}

function bindingChannel(
  binding: KodeConnectBinding,
  resolve: M,
): {
  channel: Exclude<KodeConnectHostBindingChannel, "unknown" | "unshared">;
  label: string;
  summary: string;
} {
  if (binding.hostTunnelUrl !== undefined) {
    return {
      channel: "relay-tunnel",
      label: resolve(msg("Relay tunnel")),
      summary: resolve(
        msg("Other devices can access this host through Kode Connect over the relay tunnel."),
      ),
    };
  }
  let hostname: string | null = null;
  try {
    hostname = new URL(binding.endpoint.httpBaseUrl).hostname;
  } catch {
    hostname = null;
  }
  if (hostname !== null && isLocalLoopbackHost(hostname)) {
    return {
      channel: "local",
      label: resolve(msg("Local")),
      summary: resolve(msg("This host is shared through Kode Connect only on this device.")),
    };
  }
  if (hostname !== null && isTailnetHost(hostname)) {
    return {
      channel: "tailscale",
      label: resolve(msg("Tailscale")),
      summary: resolve(
        msg(
          "Other devices on your tailnet can access this host through Kode Connect over Tailscale.",
        ),
      ),
    };
  }
  return {
    channel: "direct",
    label: resolve(msg("Direct")),
    summary: resolve(msg("Other devices can access this host through Kode Connect directly.")),
  };
}

function checkedTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function presentKodeConnectHostAccess(
  input: {
    readonly entry: ConnectionCatalogEntry | null;
    readonly prepared: Option.Option<PreparedConnection>;
    readonly connection: EnvironmentConnectionPresentation | null;
    readonly hostState: KodeConnectHostState | null;
    readonly checkedAt: number | null;
  },
  resolve: M = mSource,
): KodeConnectHostAccessPresentation {
  const status = routeStatus(input.connection, resolve);
  const active = input.entry === null ? null : activeConnectionRoute(input.entry, input.prepared);
  const connect = presentConnectChannel(input.hostState, input.checkedAt, resolve);
  if (input.connection?.phase === "connected" && active !== null) {
    const kodeConnectRelay =
      active.target._tag === "KodeConnectConnectionTarget" && active.target.transport === "relay";
    const kind = kodeConnectRelay ? "relay" : connectionRouteKind(active);
    const route = kodeConnectRelay
      ? {
          channel: "kode-connect" as const,
          label: resolve(msg("Kode Connect relay")),
          summary: resolve(msg("Currently connected to this host via the Kode Connect relay.")),
        }
      : routeChannel(kind, resolve);
    const routeSummary: KodeConnectHostAccessPresentation["route"] = {
      channel: route.channel,
      kind,
      label: route.label,
      status: status.status,
      summary: route.summary,
      guidance: null,
      errorCode: null,
      tone: status.tone,
      checkedAt: input.checkedAt,
    };
    return {
      headline:
        connect.shared && connect.channel === "local"
          ? resolve(
              msg`Currently connected to this host via ${{ route: route.label }}; this host is shared through Kode Connect only on this device.`,
            )
          : connect.shared && connect.tone === "error"
            ? resolve(
                msg`Currently connected to this host via ${{ route: route.label }}; other devices cannot access it via Kode Connect until the relay tunnel reconnects.`,
              )
            : connect.shared
              ? resolve(
                  msg`Currently connected to this host via ${{ route: route.label }}; other devices can access it via the configured Kode Connect.`,
                )
              : resolve(
                  msg`Currently connected to this host via ${{ route: route.label }}; other devices cannot access it via Kode Connect yet.`,
                ),
      route: routeSummary,
      connect,
    };
  }

  const routeFallback: KodeConnectHostAccessPresentation["route"] = {
    channel: "none",
    kind: null,
    label: resolve(msg("No active route")),
    status: status.status,
    summary:
      input.connection === null
        ? resolve(msg("Checking the current connection to this host."))
        : resolve(msg("Not currently connected to this host.")),
    guidance: null,
    errorCode: null,
    tone: status.tone,
    checkedAt: input.checkedAt,
  };
  return {
    headline:
      connect.shared && connect.channel === "local"
        ? resolve(
            msg(
              "Not currently connected to this host; this host is shared through Kode Connect only on this device.",
            ),
          )
        : connect.shared && input.connection?.phase !== "connected"
          ? resolve(
              msg(
                "Not currently connected to this host; other devices can still access it via the configured Kode Connect.",
              ),
            )
          : routeFallback.summary,
    route: routeFallback,
    connect,
  };
}

function presentConnectChannel(
  hostState: KodeConnectHostState | null,
  hostCheckedAt: number | null,
  resolve: M,
): KodeConnectHostAccessPresentation["connect"] {
  if (hostState === null) {
    return {
      channel: "unknown",
      label: resolve(msg("Kode Connect")),
      status: resolve(msg("Checking")),
      summary: resolve(msg("Checking whether this host is shared through Kode Connect.")),
      guidance: null,
      errorCode: null,
      tone: "secondary",
      checkedAt: null,
      shared: false,
    };
  }

  const link = hostState.link;
  if (link === null || link.state === "revoked") {
    return {
      channel: "unshared",
      label: resolve(msg("Not shared")),
      status: link?.state === "revoked" ? resolve(msg("Revoked")) : resolve(msg("Not shared")),
      summary:
        link?.state === "revoked"
          ? resolve(msg("The Kode Connect binding for this host is revoked."))
          : resolve(msg("Other devices cannot access this host through Kode Connect yet.")),
      guidance: null,
      errorCode: null,
      tone: link?.state === "revoked" ? "warning" : "secondary",
      checkedAt: hostCheckedAt,
      shared: false,
    };
  }

  const binding = bindingChannel(link.binding, resolve);
  if (link.state === "pending") {
    return {
      channel: binding.channel,
      label: binding.label,
      status: resolve(msg("Pending")),
      summary: resolve(msg("This host is waiting to finish binding to Kode Connect.")),
      guidance: null,
      errorCode: null,
      tone: "warning",
      checkedAt: hostCheckedAt,
      shared: false,
    };
  }

  if (binding.channel === "relay-tunnel") {
    const tunnel = presentKodeConnectTunnelStatus(link, hostState.tunnelStatus, resolve);
    return {
      channel: binding.channel,
      label: binding.label,
      status: tunnel?.label ?? resolve(msg("Unknown")),
      summary: binding.summary,
      guidance: tunnel?.guidance ?? null,
      errorCode: tunnel?.errorCode ?? null,
      tone: tunnel?.tone ?? "secondary",
      checkedAt: checkedTimestamp(tunnel?.checkedAt) ?? hostCheckedAt,
      shared: true,
    };
  }

  return {
    channel: binding.channel,
    label: binding.label,
    status: resolve(msg("Linked")),
    summary: binding.summary,
    guidance: null,
    errorCode: null,
    tone: "success",
    checkedAt: hostCheckedAt,
    shared: true,
  };
}
