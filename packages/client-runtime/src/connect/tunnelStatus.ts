import type {
  KodeConnectLinkState,
  KodeConnectTunnelStatus,
} from "@t3tools/contracts/kode-connect";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type KodeConnectTunnelPresentationState =
  | "connected"
  | "connecting"
  | "disconnected"
  | "rejected"
  | "unknown";

export type KodeConnectTunnelTone = "success" | "warning" | "error" | "secondary";

export interface KodeConnectTunnelPresentation {
  readonly state: KodeConnectTunnelPresentationState;
  readonly label: string;
  readonly tone: KodeConnectTunnelTone;
  readonly guidance: string | null;
  readonly cliCommand: string | null;
  readonly errorCode: string | null;
  readonly checkedAt: string | null;
}

const REFRESH_TUNNEL_CA_COMMAND = "kode connect refresh-tunnel-ca-v1";

const TLS_UNTRUSTED_CODES = new Set([
  "tls_untrusted",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

export function isKodeConnectTunnelTrustError(errorCode: string | undefined): boolean {
  return errorCode !== undefined && TLS_UNTRUSTED_CODES.has(errorCode);
}

const refreshTunnelCaGuidance = (resolve: M) =>
  resolve(
    msg("Run kode connect refresh-tunnel-ca-v1 on the host to refresh its tunnel certificate."),
  );

export function presentKodeConnectTunnelStatus(
  link: KodeConnectLinkState | null | undefined,
  status: KodeConnectTunnelStatus | undefined,
  resolve: M = mSource,
): KodeConnectTunnelPresentation | null {
  if (!link || link.state !== "active" || link.binding.hostTunnelUrl === undefined) return null;
  if (!status) {
    return {
      state: "unknown",
      label: resolve(msg({ context: "host tunnel status" })`Unknown`),
      tone: "secondary",
      guidance: resolve(msg`Update Kode on this host to report the tunnel status.`),
      cliCommand: null,
      errorCode: null,
      checkedAt: null,
    };
  }
  const errorCode = status.errorCode ?? null;
  const checkedAt = status.checkedAt;
  switch (status.state) {
    case "connected":
      return {
        state: "connected",
        label: resolve(msg({ context: "host tunnel status" })`Connected`),
        tone: "success",
        guidance: null,
        cliCommand: null,
        errorCode,
        checkedAt,
      };
    case "connecting":
      return {
        state: "connecting",
        label: resolve(msg({ context: "host tunnel status" })`Connecting`),
        tone: "warning",
        guidance: null,
        cliCommand: null,
        errorCode,
        checkedAt,
      };
    case "rejected": {
      const trustError = isKodeConnectTunnelTrustError(status.errorCode);
      return {
        state: "rejected",
        label: resolve(msg({ context: "host tunnel status" })`Rejected`),
        tone: "error",
        guidance: trustError
          ? refreshTunnelCaGuidance(resolve)
          : status.errorCode === "auth_rejected"
            ? resolve(
                msg`The Connect service rejected this host's tunnel credentials. Confirm the binding is active or link the host again.`,
              )
            : resolve(
                msg`The Connect service rejected this host's tunnel. Confirm the binding is active or link the host again.`,
              ),
        cliCommand: trustError ? REFRESH_TUNNEL_CA_COMMAND : null,
        errorCode,
        checkedAt,
      };
    }
    case "disconnected": {
      const trustError = isKodeConnectTunnelTrustError(status.errorCode);
      return {
        state: "disconnected",
        label: resolve(msg({ context: "host tunnel status" })`Disconnected`),
        tone: "error",
        guidance: trustError
          ? refreshTunnelCaGuidance(resolve)
          : resolve(
              msg`The host will retry automatically. Check its network connection to the Connect service.`,
            ),
        cliCommand: trustError ? REFRESH_TUNNEL_CA_COMMAND : null,
        errorCode,
        checkedAt,
      };
    }
  }
}
