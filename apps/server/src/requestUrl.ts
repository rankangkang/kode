// oxlint-disable effecttsgo/node-builtin-import -- Use Node crypto for request identifiers.
import * as NodeCrypto from "node:crypto";
import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

export const KODE_CONNECT_TUNNEL_TOKEN_HEADER = "x-kode-connect-tunnel-token";
export const KODE_CONNECT_TUNNEL_ENDPOINT_HEADER = "x-kode-connect-tunnel-endpoint";

const TUNNEL_INTERNAL_TOKEN = NodeCrypto.randomBytes(32).toString("base64url");
const TUNNEL_INTERNAL_TOKEN_BUFFER = Buffer.from(TUNNEL_INTERNAL_TOKEN, "utf8");

export const getKodeConnectTunnelInternalToken = (): string => TUNNEL_INTERNAL_TOKEN;

const matchesInternalToken = (header: unknown): boolean => {
  if (typeof header !== "string") return false;
  const candidate = Buffer.from(header, "utf8");
  return (
    candidate.byteLength === TUNNEL_INTERNAL_TOKEN_BUFFER.byteLength &&
    NodeCrypto.timingSafeEqual(candidate, TUNNEL_INTERNAL_TOKEN_BUFFER)
  );
};

const readVerifiedTunnelEndpoint = (
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<string> => {
  if (!matchesInternalToken(request.headers[KODE_CONNECT_TUNNEL_TOKEN_HEADER])) {
    return Option.none();
  }
  const raw = request.headers[KODE_CONNECT_TUNNEL_ENDPOINT_HEADER];
  if (typeof raw !== "string" || raw.length === 0) {
    return Option.none();
  }
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return Option.none();
    }
    const normalizedPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "");
    return Option.some(`${parsed.origin}${normalizedPath}`);
  } catch {
    return Option.none();
  }
};

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https` while
 * preserving the server-local pathname for route handlers behind path-scoped tunnels.
 */
export const localRequestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https` and verified
 * in-process Kode Connect tunnel endpoints so DPoP `htu` and identity checks
 * see the exact external URL.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> => {
  const base = localRequestUrl(request);
  if (Option.isNone(base)) return base;
  const tunnelEndpoint = readVerifiedTunnelEndpoint(request);
  if (Option.isNone(tunnelEndpoint)) return base;
  const external = new URL(tunnelEndpoint.value);
  const prefix = external.pathname === "/" ? "" : external.pathname.replace(/\/+$/u, "");
  external.pathname = `${prefix}${base.value.pathname}`;
  external.search = base.value.search;
  external.hash = base.value.hash;
  return Option.some(external);
};

export const requestEndpointBase = (
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<string> => {
  const tunnelEndpoint = readVerifiedTunnelEndpoint(request);
  if (Option.isSome(tunnelEndpoint)) return tunnelEndpoint;
  return Option.map(requestUrl(request), (url) => url.origin);
};
