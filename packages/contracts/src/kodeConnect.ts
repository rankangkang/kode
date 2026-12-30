import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Experimental Connect v1. This is independent of the official Relay wire. */
export const KODE_CONNECT_DISCOVERY_PATH = "/.well-known/kode-connect";
export const KODE_CONNECT_HOST_PATH = "/api/kode-connect/v1";
export const KODE_CONNECT_AUTH_PROFILE = "oauth2-pkce-dpop-v1";
export const KODE_CONNECT_ENVIRONMENT_PROFILE = "kode-environment-dpop-v1";
export const KODE_CONNECT_CAPABILITIES = {
  hostTunnel: "host-tunnel-v1",
  peerRelay: "peer-relay-v1",
} as const;
export const KODE_CONNECT_TUNNEL_SUBPROTOCOL = "kode-connect-tunnel-v1";
export const KODE_CONNECT_SCOPES = [
  "environments:read",
  "environments:connect",
  "host-links:write",
] as const;
export const KODE_CONNECT_PROOF_TTL_SECONDS = 30;
export const KODE_CONNECT_CLOCK_SKEW_SECONDS = 5;
export const KODE_CONNECT_LINK_TTL_SECONDS = 600;
export const KODE_CONNECT_MAX_GRANT_SECONDS = 3600;

export const KODE_CONNECT_PROOF_TYPES = {
  challenge: "kode-connect-link-challenge+jwt",
  link: "kode-connect-host-link+jwt",
  command: "kode-connect-host-command+jwt",
  receipt: "kode-connect-host-receipt+jwt",
  identity: "kode-connect-host-identity+jwt",
  tunnel: "kode-connect-host-tunnel+jwt",
  peer: "kode-connect-host-peer+jwt",
} as const;

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));
const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u));
const Thumbprint = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const Proof = Schema.String.check(
  Schema.isMaxLength(16384),
  Schema.isPattern(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u),
);
const Timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u),
  Schema.makeFilter(
    (value) => {
      const time = DateTime.make(value);
      return (
        Option.isSome(time) &&
        DateTime.formatIso(time.value) ===
          (value.length === 20 ? value.slice(0, -1) + ".000Z" : value)
      );
    },
    { expected: "a valid UTC RFC 3339 timestamp" },
  ),
);
const NumericDate = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const CERTIFICATE_PEM =
  /^[ \t\n]*-----BEGIN CERTIFICATE-----\n(?:[A-Za-z0-9+/=]+\n)+-----END CERTIFICATE-----(?:[ \t\n]*-----BEGIN CERTIFICATE-----\n(?:[A-Za-z0-9+/=]+\n)+-----END CERTIFICATE-----){0,7}\n$/u;

export const KodeConnectCaPem = Schema.String.check(
  Schema.isMaxLength(8192),
  Schema.isPattern(CERTIFICATE_PEM),
);
export const KodeConnectCaSha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

function isCanonicalUrl(value: string, protocol: "https:" | "wss:", originOnly: boolean): boolean {
  if (value.includes("?") || value.includes("#") || value.includes("\\")) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === protocol &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      !url.pathname.includes("//") &&
      (originOnly ? value === url.origin : value === url.href || value === url.origin)
    );
  } catch {
    return false;
  }
}

function isCanonicalPathScopedUrl(value: string, protocol: "https:" | "wss:"): boolean {
  if (value.includes("?") || value.includes("#") || value.includes("\\")) {
    return false;
  }
  try {
    const url = new URL(value);
    if (
      url.protocol !== protocol ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      return false;
    }
    if (url.pathname === "/") {
      return value === url.origin;
    }
    if (
      url.pathname.endsWith("/") ||
      url.pathname.includes("//") ||
      /%2f|%5c/iu.test(url.pathname)
    ) {
      return false;
    }
    const segments = url.pathname.slice(1).split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return false;
    }
    return value === `${url.origin}${url.pathname}`;
  } catch {
    return false;
  }
}

export const KodeConnectOrigin = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^/?#\s]+$/u),
  Schema.makeFilter((value) => isCanonicalUrl(value, "https:", true), {
    expected: "a canonical HTTPS origin",
  }),
);

export type KodeConnectReference =
  | { readonly kind: "address" | "service"; readonly origin: string }
  | { readonly kind: "host"; readonly origin: string; readonly environmentId: string };

const isConnectOrigin = Schema.is(KodeConnectOrigin);

/** A reference is public discovery metadata, never a pairing credential or a host route. */
export function parseKodeConnectReference(input: string): KodeConnectReference | null {
  const value = input.trim();
  if (
    value.length > 2048 ||
    !/^https:\/\/[^/?#@\\\s]+\/?(?:#(?:kode-connect-service|kode-connect-environment=[A-Za-z0-9_-]{1,128}))?$/u.test(
      value,
    )
  ) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.username || url.password || !isConnectOrigin(url.origin)) return null;
    if (url.hash.startsWith("#kode-connect-environment=")) {
      return {
        kind: "host",
        origin: url.origin,
        environmentId: url.hash.slice("#kode-connect-environment=".length),
      };
    }
    return { kind: url.hash ? "service" : "address", origin: url.origin };
  } catch {
    return null;
  }
}

export function kodeConnectHostReference(origin: string, environmentId: string): string | null {
  const value = `${origin}/#kode-connect-environment=${environmentId}`;
  return isConnectOrigin(origin) && parseKodeConnectReference(value)?.kind === "host"
    ? value
    : null;
}
const HttpsUrl = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^?#\s]+$/u),
  Schema.makeFilter((value) => isCanonicalUrl(value, "https:", false), {
    expected: "a canonical HTTPS URL",
  }),
);
const WssUrl = Schema.String.check(
  Schema.isPattern(/^wss:\/\/[^?#\s]+$/u),
  Schema.makeFilter((value) => isCanonicalUrl(value, "wss:", false), {
    expected: "a canonical WSS URL",
  }),
);
export const KodeConnectEndpoint = Schema.Struct({
  httpBaseUrl: Schema.String.check(
    Schema.isPattern(/^https:\/\/[^?#\s]+$/u),
    Schema.makeFilter((value) => isCanonicalPathScopedUrl(value, "https:"), {
      expected: "a canonical HTTPS origin or path-scoped base URL",
    }),
  ),
  wsBaseUrl: Schema.String.check(
    Schema.isPattern(/^wss:\/\/[^?#\s]+$/u),
    Schema.makeFilter((value) => isCanonicalPathScopedUrl(value, "wss:"), {
      expected: "a canonical WSS origin or path-scoped base URL",
    }),
  ),
}).check(
  Schema.makeFilter(
    ({ httpBaseUrl, wsBaseUrl }) => wsBaseUrl === httpBaseUrl.replace(/^https:/, "wss:"),
    { expected: "HTTPS and WSS base URLs with identical authority and path" },
  ),
);
export type KodeConnectEndpoint = typeof KodeConnectEndpoint.Type;

export const KodeConnectSigningIdentity = Schema.Struct({
  keyId: Thumbprint,
  publicKey: Schema.String.check(
    Schema.isMaxLength(512),
    Schema.isPattern(
      /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/u,
    ),
  ),
});
export type KodeConnectSigningIdentity = typeof KodeConnectSigningIdentity.Type;

export const KodeConnectOwner = Schema.Struct({ issuer: HttpsUrl, subject: Text });
export const KodeConnectDiscovery = Schema.Struct({
  protocol: Schema.Literal("kode-connect"),
  serviceId: KodeConnectOrigin,
  signingIdentity: KodeConnectSigningIdentity,
  versions: Schema.Array(
    Schema.Struct({
      major: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      apiBaseUrl: HttpsUrl,
      authentication: Schema.Struct({
        profile: Text,
        issuer: HttpsUrl,
        resourceMetadataUrl: HttpsUrl,
        clientIds: Schema.Struct({
          cli: Schema.optionalKey(Text),
          web: Schema.optionalKey(Text),
          desktop: Schema.optionalKey(Text),
          mobile: Schema.optionalKey(Text),
        }),
      }),
      environmentAccessProfile: Text,
      capabilities: Schema.Array(Text),
      hostTunnelUrl: Schema.optionalKey(WssUrl),
    }),
  ),
});
export type KodeConnectDiscovery = typeof KodeConnectDiscovery.Type;

/** Returns no compatible version before the caller sends any credentials. */
export function selectKodeConnectVersion(
  discovery: KodeConnectDiscovery,
  confirmedOrigin: string,
  platform: keyof KodeConnectDiscovery["versions"][number]["authentication"]["clientIds"],
) {
  if (discovery.serviceId !== confirmedOrigin) return undefined;
  const versions = discovery.versions.filter(({ major }) => major === 1);
  if (versions.length !== 1) return undefined;
  const version = versions[0]!;
  const api = new URL(version.apiBaseUrl);
  const resource = new URL(version.authentication.resourceMetadataUrl);
  if (version.hostTunnelUrl !== undefined) {
    const tunnel = new URL(version.hostTunnelUrl);
    if (
      !version.capabilities.includes(KODE_CONNECT_CAPABILITIES.hostTunnel) ||
      tunnel.origin.replace(/^wss:/, "https:") !== confirmedOrigin
    ) {
      return undefined;
    }
  }
  return api.origin === confirmedOrigin &&
    api.pathname.endsWith("/v1") &&
    resource.origin === confirmedOrigin &&
    resource.pathname === "/.well-known/oauth-protected-resource" &&
    version.authentication.profile === KODE_CONNECT_AUTH_PROFILE &&
    version.environmentAccessProfile === KODE_CONNECT_ENVIRONMENT_PROFILE &&
    version.authentication.clientIds[platform] !== undefined
    ? version
    : undefined;
}

export const KodeConnectSession = Schema.Struct({
  ...KodeConnectOwner.fields,
  serviceId: KodeConnectOrigin,
  clientKeyThumbprint: Thumbprint,
  scopes: Schema.Array(Text),
  expiresAt: Timestamp,
});

export const KodeConnectHostRegistration = Schema.Struct({
  environmentId: Text,
  label: Text,
  hostIdentity: KodeConnectSigningIdentity,
  endpoint: KodeConnectEndpoint,
});
export type KodeConnectHostRegistration = typeof KodeConnectHostRegistration.Type;

export const KodeConnectPeerRelayTarget = Schema.Struct({
  environmentId: Text,
  bindingId: Id,
  label: Text,
  hostIdentity: KodeConnectSigningIdentity,
  endpoint: KodeConnectEndpoint,
  online: Schema.Boolean,
});
export type KodeConnectPeerRelayTarget = typeof KodeConnectPeerRelayTarget.Type;

export const KodeConnectBinding = Schema.Struct({
  ...KodeConnectHostRegistration.fields,
  bindingId: Id,
  serviceId: KodeConnectOrigin,
  owner: KodeConnectOwner,
  serviceIdentity: KodeConnectSigningIdentity,
  hostTunnelUrl: Schema.optionalKey(WssUrl),
});
export type KodeConnectBinding = typeof KodeConnectBinding.Type;

export const KodeConnectDirectory = Schema.Struct({
  snapshotId: Id,
  environments: Schema.Array(
    Schema.Struct({
      ...KodeConnectHostRegistration.fields,
      bindingId: Id,
      status: Text,
    }),
  ),
  nextCursor: Schema.NullOr(Text),
});
export const KodeConnectStatus = Schema.Struct({
  ...KodeConnectHostRegistration.fields,
  bindingId: Id,
  status: Text,
  checkedAt: Schema.NullOr(Timestamp),
});
export const KodeConnectRequest = Schema.Struct({ bindingId: Id, nonce: Id });
export const KodeConnectMintGrant = Schema.Struct({
  environmentId: Text,
  bindingId: Id,
  hostKeyId: Thumbprint,
  endpoint: KodeConnectEndpoint,
  credential: Text,
  expiresAt: Timestamp,
  grantNotAfter: Timestamp,
});
export const KodeConnectGrant = Schema.Struct({
  ...KodeConnectMintGrant.fields,
  hostProof: Proof,
});

export const KodeConnectLinkChallengeRequest = Schema.Struct({
  environmentId: Text,
  label: Text,
  hostIdentity: KodeConnectSigningIdentity,
  endpoint: Schema.optionalKey(KodeConnectEndpoint),
  transactionId: Id,
});
export const KodeConnectLinkChallenge = Schema.Struct({
  binding: KodeConnectBinding,
  transactionId: Id,
  challenge: Proof,
  hostTunnelCaPem: Schema.optionalKey(KodeConnectCaPem),
});
export const KodeConnectLinkCompletion = Schema.Struct({ bindingId: Id, proof: Proof });
export const KodeConnectTunnelCaUpdate = Schema.Struct({
  proof: Proof,
  hostTunnelCaSha256: KodeConnectCaSha256,
  caVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type KodeConnectTunnelCaUpdate = typeof KodeConnectTunnelCaUpdate.Type;

export const KodeConnectRevocationTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("device"), clientKeyThumbprint: Thumbprint }),
  Schema.Struct({ kind: Schema.Literal("account") }),
  Schema.Struct({ kind: Schema.Literal("binding") }),
]);
export type KodeConnectRevocationTarget = typeof KodeConnectRevocationTarget.Type;
export const KodeConnectRevocationRequest = Schema.Struct({
  revocationId: Id,
  target: KodeConnectRevocationTarget,
});
export const KodeConnectRevocation = Schema.Struct({
  ...KodeConnectRevocationRequest.fields,
  bindingId: Id,
  status: Schema.Literals(["pending", "confirmed"]),
});
export const KodeConnectLinkState = Schema.Struct({
  binding: KodeConnectBinding,
  state: Schema.Literals(["pending", "active", "revoked"]),
  revocations: Schema.Array(KodeConnectRevocation),
  warning: Schema.optionalKey(Text),
});
export type KodeConnectLinkState = typeof KodeConnectLinkState.Type;
export const KodeConnectDevicePolicy = Schema.Literals(["strict", "trusted-devices", "account"]);
export type KodeConnectDevicePolicy = typeof KodeConnectDevicePolicy.Type;
export const KodeConnectDevicePolicyInput = Schema.Struct({
  bindingId: Id,
  policy: KodeConnectDevicePolicy,
});
export const KodeConnectTunnelState = Schema.Literals([
  "connected",
  "connecting",
  "disconnected",
  "rejected",
]);
export type KodeConnectTunnelState = typeof KodeConnectTunnelState.Type;
export const KodeConnectTunnelStatus = Schema.Struct({
  state: KodeConnectTunnelState,
  errorCode: Schema.optionalKey(Text),
  errorMessage: Schema.optionalKey(Text),
  lastConnectedAt: Schema.optionalKey(Timestamp),
  lastAttemptAt: Schema.optionalKey(Timestamp),
  checkedAt: Timestamp,
});
export type KodeConnectTunnelStatus = typeof KodeConnectTunnelStatus.Type;
export const KodeConnectHostState = Schema.Struct({
  devicePolicy: Schema.optionalKey(KodeConnectDevicePolicy),
  environmentId: Text,
  hostIdentity: KodeConnectSigningIdentity,
  link: Schema.NullOr(KodeConnectLinkState),
  officialBound: Schema.optionalKey(Schema.Boolean),
  connectAllowed: Schema.optionalKey(Schema.Boolean),
  tunnelStatus: Schema.optionalKey(KodeConnectTunnelStatus),
});
export type KodeConnectHostState = typeof KodeConnectHostState.Type;
export const KodeConnectProofEnvelope = Schema.Struct({ proof: Proof });

const JoseClaims = {
  iss: Text,
  aud: Text,
  jti: Id,
  iat: NumericDate,
  exp: NumericDate,
};
export const KodeConnectLinkChallengeClaims = Schema.Struct({
  ...JoseClaims,
  binding: KodeConnectBinding,
  transactionId: Id,
  hostTunnelCaPem: Schema.optionalKey(KodeConnectCaPem),
});
export const KodeConnectHostLinkClaims = Schema.Struct({
  ...JoseClaims,
  binding: KodeConnectBinding,
  challengeId: Id,
  hostTunnelCaSha256: Schema.optionalKey(KodeConnectCaSha256),
  supportsHostTunnelCa: Schema.optionalKey(Schema.Boolean),
});
const CommandClaims = {
  ...JoseClaims,
  binding: KodeConnectBinding,
};
export const KodeConnectHostCommand = Schema.Union([
  Schema.Struct({ ...CommandClaims, operation: Schema.Literals(["activate", "health"]) }),
  Schema.Struct({
    ...CommandClaims,
    operation: Schema.Literal("mint"),
    clientKeyThumbprint: Thumbprint,
    nonce: Id,
    grantNotAfter: Timestamp,
  }),
  Schema.Struct({
    ...CommandClaims,
    operation: Schema.Literal("revoke"),
    ...KodeConnectRevocationRequest.fields,
  }),
  Schema.Struct({
    ...CommandClaims,
    operation: Schema.Literal("update-tunnel-ca"),
    hostTunnelCaPem: KodeConnectCaPem,
    previousCaSha256: Schema.optionalKey(KodeConnectCaSha256),
    caVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
]);
export type KodeConnectHostCommand = typeof KodeConnectHostCommand.Type;
const ReceiptClaims = { ...CommandClaims, requestId: Id };
export const KodeConnectHostReceipt = Schema.Union([
  Schema.Struct({
    ...ReceiptClaims,
    operation: Schema.Literals(["activate", "health"]),
    state: Schema.Literals(["active", "pending", "revoked"]),
  }),
  Schema.Struct({
    ...ReceiptClaims,
    operation: Schema.Literal("mint"),
    clientKeyThumbprint: Thumbprint,
    nonce: Id,
    ...KodeConnectMintGrant.fields,
  }),
  Schema.Struct({
    ...ReceiptClaims,
    operation: Schema.Literal("revoke"),
    ...KodeConnectRevocationRequest.fields,
    status: Schema.Literal("confirmed"),
  }),
  Schema.Struct({
    ...ReceiptClaims,
    operation: Schema.Literal("update-tunnel-ca"),
    hostTunnelCaSha256: KodeConnectCaSha256,
    caVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
]);
export type KodeConnectHostReceipt = typeof KodeConnectHostReceipt.Type;

export const KodeConnectHostIdentityClaims = Schema.Struct({
  ...JoseClaims,
  environmentId: Text,
  bindingId: Id,
  hostKeyId: Thumbprint,
  endpoint: KodeConnectEndpoint,
  nonce: Id,
});

export const KodeConnectHostTunnelClaims = Schema.Struct({
  ...JoseClaims,
  environmentId: Text,
  bindingId: Id,
  hostKeyId: Thumbprint,
  endpoint: KodeConnectEndpoint,
});

export const KodeConnectHostPeerClaims = Schema.Struct({
  ...JoseClaims,
  sourceBindingId: Id,
  sourceEnvironmentId: Text,
  sourceHostKeyId: Thumbprint,
  targetEnvironmentId: Text,
  method: Schema.Literals(["GET", "POST", "DELETE"]),
  path: Text,
});
export type KodeConnectHostPeerClaims = typeof KodeConnectHostPeerClaims.Type;

export const KodeConnectProblemCode = Schema.Literals([
  "invalid_request",
  "invalid_token",
  "invalid_dpop_proof",
  "use_dpop_nonce",
  "insufficient_scope",
  "environment_access_denied",
  "not_found",
  "binding_conflict",
  "identity_conflict",
  "snapshot_expired",
  "proof_replayed",
  "device_revoked",
  "connect_disabled",
  "rate_limited",
  "host_unreachable",
  "service_unavailable",
]);
export const KodeConnectProblem = Schema.Struct({
  type: Text,
  title: Text,
  status: Schema.Int.check(Schema.isBetween({ minimum: 400, maximum: 599 })),
  code: Text,
  requestId: Schema.optionalKey(Id),
});

/** Use the binding generation, not the owner name or DPoP key, as the host-side source. */
export const kodeConnectBindingSubject = (bindingId: string) => `kode-connect:${bindingId}`;
export const isKodeConnectBindingSubject = (subject: string) => subject.startsWith("kode-connect:");

export function kodeConnectProofLifetimeIsValid(
  claims: { readonly iat: number; readonly exp: number },
  nowSeconds: number,
  ttl = KODE_CONNECT_PROOF_TTL_SECONDS,
) {
  return (
    Number.isSafeInteger(claims.iat) &&
    Number.isSafeInteger(claims.exp) &&
    claims.iat <= nowSeconds + KODE_CONNECT_CLOCK_SKEW_SECONDS &&
    claims.exp > nowSeconds &&
    claims.exp > claims.iat &&
    claims.exp - claims.iat <= ttl
  );
}

export const kodeConnectHostAudience = (environmentId: string) =>
  `urn:kode-connect:environment:${encodeURIComponent(environmentId)}`;

export function matchesKodeConnectBaseUrl(rawUrl: string, baseUrl: string): boolean {
  if (rawUrl.includes("#") || rawUrl.includes("\\") || /^[a-z]+:\/\/[^/?#]*@/iu.test(rawUrl)) {
    return false;
  }
  const rawWithoutQuery = rawUrl.split("?")[0] ?? "";
  const schemeSeparator = rawWithoutQuery.indexOf("://");
  if (schemeSeparator === -1) return false;
  const pathStart = rawWithoutQuery.indexOf("/", schemeSeparator + 3);
  const rawPath = pathStart === -1 ? "/" : rawWithoutQuery.slice(pathStart);
  if (
    rawPath.includes("//") ||
    /%2f|%5c/iu.test(rawPath) ||
    rawPath.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return false;
  }
  try {
    const target = new URL(rawUrl);
    const base = new URL(baseUrl);
    if (
      target.origin !== base.origin ||
      target.username !== "" ||
      target.password !== "" ||
      base.username !== "" ||
      base.password !== ""
    ) {
      return false;
    }
    const prefix = base.pathname === "/" ? "" : base.pathname.replace(/\/+$/u, "");
    if (prefix === "") return true;
    return target.pathname === prefix || target.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}
