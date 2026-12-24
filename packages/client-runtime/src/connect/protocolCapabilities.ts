export const KODE_CONNECT_PROTOCOL_CAPABILITIES = Object.freeze({
  hostTunnelCaPem: true,
} as const);

export function kodeConnectHostTunnelCaMatches(
  challenge: {
    readonly hostTunnelCaPem?: string;
    readonly binding: { readonly hostTunnelUrl?: string };
  },
  claims: { readonly hostTunnelCaPem?: string },
): boolean {
  return (
    challenge.hostTunnelCaPem === claims.hostTunnelCaPem &&
    (challenge.hostTunnelCaPem === undefined || challenge.binding.hostTunnelUrl !== undefined)
  );
}
