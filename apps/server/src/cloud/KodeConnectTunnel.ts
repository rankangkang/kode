// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-timers-in-effect -- The Connect tunnel owns native HTTP sockets and their timers.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeTls from "node:tls";
import type * as Undici from "undici";
import {
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KODE_CONNECT_PROOF_TYPES,
  KODE_CONNECT_TUNNEL_SUBPROTOCOL,
  type KodeConnectBinding,
  kodeConnectHostAudience,
} from "@t3tools/contracts/kode-connect";
import { kodeConnectSigningIdentity } from "@t3tools/shared/kodeConnectProof";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpServer from "effect/http/HttpServer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  KODE_CONNECT_TUNNEL_ENDPOINT_HEADER,
  KODE_CONNECT_TUNNEL_TOKEN_HEADER,
  getKodeConnectTunnelInternalToken,
} from "../requestUrl.ts";
import { loopbackUrlHostForAddress } from "../startupAccess.ts";
import { EnvironmentSigningKey } from "./environmentKeys.ts";
import * as KodeConnectHost from "./KodeConnectHost.ts";
import * as KodeConnectTunnelStatusStore from "./KodeConnectTunnelStatus.ts";
import { readKodeConnectBindings } from "./kodeConnectBindingState.ts";

// The single-executable CLI loads its staged Undici dependency through require.
const requireUndici = NodeModule.createRequire(import.meta.url);

export const KODE_CONNECT_TUNNEL_FLAGS = {
  HTTP_DATA: 0x01,
  HTTP_DATA_END: 0x02,
  WS_TEXT: 0x11,
  WS_BINARY: 0x12,
} as const;

const FLAG_HTTP_DATA = KODE_CONNECT_TUNNEL_FLAGS.HTTP_DATA;
const FLAG_HTTP_DATA_END = KODE_CONNECT_TUNNEL_FLAGS.HTTP_DATA_END;
const FLAG_WS_TEXT = KODE_CONNECT_TUNNEL_FLAGS.WS_TEXT;
const FLAG_WS_BINARY = KODE_CONNECT_TUNNEL_FLAGS.WS_BINARY;

const HANDSHAKE_TIMEOUT_MS = 15_000;
const ERROR_CLOSE_GRACE_MS = 1_000;
const HEARTBEAT_CLOSE_GRACE_MS = 5_000;
const DRAIN_GRACE_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_MAX_MISSED = 2;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const STABLE_UPTIME_MS = 30_000;
const MAX_CONCURRENT_HTTP_STREAMS = 128;
const MAX_CONCURRENT_WS_STREAMS = 64;
const MAX_INBOUND_CONTROL_BYTES = 1_024 * 1_024;
const MAX_INBOUND_BINARY_BYTES = 16 * 1_024 * 1_024;
const MAX_HTTP_REQ_BUFFER_BYTES = 4 * 1_024 * 1_024;
const MAX_WS_PREOPEN_FRAMES = 64;
const MAX_WS_PREOPEN_BYTES = 256 * 1_024;
const BACKPRESSURE_HIGH_WATER_BYTES = 1_024 * 1_024;
const BACKPRESSURE_LOW_WATER_BYTES = 256 * 1_024;
const BACKPRESSURE_POLL_MS = 10;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu;
const CONNECT_ERROR_CODE = /^[A-Za-z0-9_]{1,64}$/u;

const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

const sha256Hex = (value: string) =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const sanitizeMessage = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const message = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
  if (message.length === 0) return undefined;
  return message.length > 240 ? `${message.slice(0, 237)}...` : message;
};

const extractConnectErrorCode = (error: unknown, depth = 0): string | undefined => {
  if (depth > 4 || error === null || typeof error !== "object") return undefined;
  const record = error as {
    readonly code?: unknown;
    readonly cause?: unknown;
    readonly errors?: unknown;
    readonly name?: unknown;
  };
  if (typeof record.code === "string" && CONNECT_ERROR_CODE.test(record.code.trim())) {
    return record.code.trim();
  }
  if (Array.isArray(record.errors)) {
    for (const nested of record.errors) {
      const code = extractConnectErrorCode(nested, depth + 1);
      if (code) return code;
    }
  }
  if (record.cause !== undefined) {
    const code = extractConnectErrorCode(record.cause, depth + 1);
    if (code) return code;
  }
  return typeof record.name === "string" && CONNECT_ERROR_CODE.test(record.name.trim())
    ? record.name.trim()
    : undefined;
};

const extractConnectErrorMessage = (error: unknown, depth = 0): string | undefined => {
  if (depth > 4 || error === null || typeof error !== "object") return undefined;
  const record = error as {
    readonly message?: unknown;
    readonly cause?: unknown;
    readonly errors?: unknown;
  };
  const message = sanitizeMessage(record.message);
  if (message) return message;
  if (Array.isArray(record.errors)) {
    for (const nested of record.errors) {
      const nestedMessage = extractConnectErrorMessage(nested, depth + 1);
      if (nestedMessage) return nestedMessage;
    }
  }
  return record.cause === undefined
    ? undefined
    : extractConnectErrorMessage(record.cause, depth + 1);
};

const tunnelCaCertificates = (hostTunnelCaPem: string) => {
  const certificates = [...hostTunnelCaPem.matchAll(CERTIFICATE_BLOCK)].map(([block]) =>
    new NodeCrypto.X509Certificate(block).toString(),
  );
  const tls = NodeTls as typeof NodeTls & {
    readonly getCACertificates?: (type: "default" | "extra") => ReadonlyArray<string>;
  };
  const base =
    typeof tls.getCACertificates === "function"
      ? [...tls.getCACertificates("default"), ...tls.getCACertificates("extra")]
      : [...NodeTls.rootCertificates];
  return [...new Set([...base, ...certificates])];
};

const newTunnelWebSocket = (
  WebSocketClass: typeof Undici.WebSocket,
  url: string,
  authProof: string,
  dispatcher: Undici.Dispatcher | undefined,
  dispose: () => void,
) => {
  try {
    return new WebSocketClass(url, {
      protocols: [KODE_CONNECT_TUNNEL_SUBPROTOCOL],
      headers: { authorization: `Bearer ${authProof}` },
      ...(dispatcher ? { dispatcher } : {}),
    });
  } catch (cause) {
    dispose();
    throw cause;
  }
};

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

type TunnelHeaders = Record<string, string | ReadonlyArray<string>>;

type ControlFrame =
  | { readonly type: "ping"; readonly ts: number }
  | { readonly type: "pong"; readonly ts: number }
  | {
      readonly type: "http_req";
      readonly id: number;
      readonly method: string;
      readonly path: string;
      readonly headers: TunnelHeaders;
      readonly hasBody: boolean;
    }
  | {
      readonly type: "http_res";
      readonly id: number;
      readonly status: number;
      readonly headers: TunnelHeaders;
      readonly hasBody: boolean;
    }
  | {
      readonly type: "ws_open";
      readonly id: number;
      readonly path: string;
      readonly headers: TunnelHeaders;
    }
  | {
      readonly type: "ws_opened";
      readonly id: number;
      readonly status: number;
      readonly headers: TunnelHeaders;
    }
  | { readonly type: "stream_end"; readonly id: number }
  | {
      readonly type: "stream_reset";
      readonly id: number;
      readonly code?: number;
      readonly reason?: string;
    };

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isValidStreamId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

const isValidHttpMethod = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 32 && HTTP_TOKEN_RE.test(value);

const isValidHeaderName = (key: string): boolean =>
  key.length > 0 && key.length <= 256 && HTTP_TOKEN_RE.test(key);

const isSafeHeaderValue = (value: string): boolean => !/[\r\n\u0000]/u.test(value);

const isSafeRelativePath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.startsWith("/") &&
  !path.startsWith("//") &&
  !/[\u0000-\u0020\u007f#]/u.test(path);

const truncateCloseReason = (reason: unknown): string => {
  if (typeof reason !== "string" || reason.length === 0) return "";
  if (Buffer.byteLength(reason, "utf8") <= 123) return reason;
  let out = "";
  for (const ch of reason) {
    if (Buffer.byteLength(out + ch, "utf8") > 123) break;
    out += ch;
  }
  return out;
};

const encodeDataFrame = (streamId: number, flags: number, payload: Uint8Array): Buffer => {
  const frame = Buffer.allocUnsafe(5 + payload.byteLength);
  frame.writeUInt32BE(streamId >>> 0, 0);
  frame.writeUInt8(flags, 4);
  if (payload.byteLength > 0) {
    frame.set(payload, 5);
  }
  return frame;
};

const extractConnectionNominatedHeaders = (incoming: Record<string, unknown>): Set<string> => {
  const nominated = new Set<string>();
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    if (rawKey.toLowerCase() !== "connection") continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const item of values) {
      if (typeof item !== "string") continue;
      for (const token of item.split(",")) {
        const trimmed = token.trim().toLowerCase();
        if (trimmed.length > 0) nominated.add(trimmed);
      }
    }
  }
  return nominated;
};

const buildLoopbackHeaders = (
  incoming: Record<string, unknown>,
  binding: KodeConnectBinding,
  forWebSocket: boolean,
): Record<string, string | Array<string>> => {
  const externalHost = new URL(binding.endpoint.httpBaseUrl).host;
  const nominatedHopByHop = extractConnectionNominatedHeaders(incoming);
  const headers: Record<string, string | Array<string>> = Object.create(null);
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    const key = rawKey.toLowerCase();
    if (!isValidHeaderName(key)) continue;
    if (
      key === "host" ||
      key === KODE_CONNECT_TUNNEL_TOKEN_HEADER ||
      key === KODE_CONNECT_TUNNEL_ENDPOINT_HEADER
    ) {
      continue;
    }
    if (HOP_BY_HOP_HEADERS.has(key) || nominatedHopByHop.has(key)) continue;
    // Let Node frame HTTP bodies via chunked transfer / empty body to prevent smuggling or length mismatch.
    if (!forWebSocket && key === "content-length") continue;
    if (forWebSocket && key.startsWith("sec-websocket-") && key !== "sec-websocket-protocol") {
      continue;
    }
    if (Array.isArray(rawValue)) {
      const normalized = rawValue.map(String).filter(isSafeHeaderValue);
      if (normalized.length > 0) headers[key] = normalized;
    } else if (rawValue !== undefined && rawValue !== null) {
      const normalized = String(rawValue);
      if (isSafeHeaderValue(normalized)) headers[key] = normalized;
    }
  }
  headers.host = externalHost;
  headers["x-forwarded-proto"] = "https";
  headers[KODE_CONNECT_TUNNEL_TOKEN_HEADER] = getKodeConnectTunnelInternalToken();
  headers[KODE_CONNECT_TUNNEL_ENDPOINT_HEADER] = binding.endpoint.httpBaseUrl;
  return headers;
};

const sanitizeResponseHeaders = (incoming: NodeHttp.IncomingHttpHeaders): TunnelHeaders => {
  const headers: TunnelHeaders = Object.create(null);
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  return headers;
};

const toBufferSync = (data: unknown): Buffer | null => {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
};

const toBufferAsync = async (data: unknown): Promise<Buffer | null> => {
  const sync = toBufferSync(data);
  if (sync !== null) return sync;
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  return null;
};

const stripIpv6Brackets = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

interface TrackedHttpStream {
  readonly req: NodeHttp.ClientRequest;
  res: NodeHttp.IncomingMessage | null;
  bodyEnded: boolean;
  resetSent: boolean;
  resumeTimer: ReturnType<typeof setInterval> | null;
}

interface TrackedWsStream {
  readonly ws: Undici.WebSocket;
  readonly pending: Array<{ readonly flags: number; readonly payload: Buffer }>;
  pendingBytes: number;
}

function normalizeWsCloseCode(code: unknown): number {
  return typeof code === "number" &&
    Number.isInteger(code) &&
    (code === 1000 || (code >= 3000 && code <= 4999))
    ? code
    : 1000;
}

interface TunnelDrainControl {
  drain: (timeoutMs: number) => Promise<void>;
}

interface TunnelSessionResult {
  readonly stopReconnect: boolean;
  readonly opened: boolean;
  readonly rejected: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export const runTunnelSession = Effect.fn("KodeConnectTunnel.runSession")(function* (input: {
  readonly binding: KodeConnectBinding;
  readonly tunnelUrl: string;
  readonly authProof: string;
  readonly localPort: number;
  readonly localHost?: string;
  readonly hostTunnelCaPem?: string | undefined;
  readonly drainRef?: { current: TunnelDrainControl | null };
  readonly onOpen?: () => void;
}) {
  const {
    Agent: UndiciAgent,
    WebSocket: UndiciWebSocket,
    buildConnector,
  } = requireUndici("undici") as typeof Undici;
  let connectFailure: { readonly code?: string; readonly message?: string } | undefined;
  let upgradeStatus: number | undefined;
  const noteConnectError = (error: unknown) => {
    if (connectFailure !== undefined) return;
    const code = extractConnectErrorCode(error);
    const message = extractConnectErrorMessage(error);
    connectFailure = {
      ...(code ? { code } : {}),
      ...(message ? { message } : {}),
    };
  };
  const noteUpgradeStatus = (status: number) => {
    if (status === 401 || status === 403) upgradeStatus = status;
  };
  // Force HTTP/1.1 so WebSocket upgrades do not negotiate h2 against gateways without RFC 8441 Extended CONNECT.
  const baseConnector = buildConnector({
    allowH2: false,
    ...(input.hostTunnelCaPem === undefined
      ? {}
      : { ca: tunnelCaCertificates(input.hostTunnelCaPem) }),
  });
  const connector = (
    options: Parameters<typeof baseConnector>[0],
    callback: Parameters<typeof baseConnector>[1],
  ) => {
    baseConnector(options, (error, socket) => {
      if (error) {
        noteConnectError(error);
        callback(error, null);
      } else if (socket) {
        callback(null, socket);
      } else {
        const failure = new Error("Tunnel connector returned no socket.");
        noteConnectError(failure);
        callback(failure, null);
      }
    });
  };
  const agent = new UndiciAgent({ allowH2: false, connect: connector });
  const dispatcher = {
    isMockActive: false,
    dispatch(options: unknown, handler: unknown) {
      const target = handler as Record<string, unknown>;
      const forward = (name: string, args: ReadonlyArray<unknown>) => {
        const fn = target[name];
        return typeof fn === "function" ? Reflect.apply(fn, handler, args) : undefined;
      };
      const observedHandler = {
        onRequestStart: (...args: unknown[]) => forward("onRequestStart", args),
        onRequestUpgrade: (
          controller: unknown,
          status: number,
          headers: unknown,
          socket: unknown,
        ) => {
          noteUpgradeStatus(status);
          return forward("onRequestUpgrade", [controller, status, headers, socket]);
        },
        onResponseStart: (
          controller: unknown,
          status: number,
          headers: unknown,
          statusText: unknown,
        ) => {
          noteUpgradeStatus(status);
          return forward("onResponseStart", [controller, status, headers, statusText]);
        },
        onResponseData: (...args: unknown[]) => forward("onResponseData", args),
        onResponseEnd: (...args: unknown[]) => forward("onResponseEnd", args),
        onResponseError: (controller: unknown, error: unknown) => {
          noteConnectError(error);
          return forward("onResponseError", [controller, error]);
        },
        onResponseStarted: (...args: unknown[]) => forward("onResponseStarted", args),
        onBodySent: (...args: unknown[]) => forward("onBodySent", args),
        onRequestSent: (...args: unknown[]) => forward("onRequestSent", args),
      };
      return agent.dispatch(options as never, observedHandler as never);
    },
  } as unknown as Undici.Dispatcher;
  const disposeDispatcher = () => {
    try {
      void agent.destroy().catch(() => undefined);
    } catch {
      // Ignore dispatcher cleanup errors.
    }
  };
  const localUrlHost = input.localHost ?? "127.0.0.1";
  const localHostname = stripIpv6Brackets(localUrlHost);

  const ws = newTunnelWebSocket(
    UndiciWebSocket,
    input.tunnelUrl,
    input.authProof,
    dispatcher,
    disposeDispatcher,
  );
  ws.binaryType = "arraybuffer";

  const httpStreams = new Map<number, TrackedHttpStream>();
  const wsStreams = new Map<number, TrackedWsStream>();
  let opened = false;
  let draining = false;
  let missedPongs = 0;
  let drainResolvers: Array<() => void> = [];
  let onHeartbeatTimeout: (() => void) | null = null;

  const notifyDrainIfIdle = () => {
    if (!draining || httpStreams.size > 0) return;
    const pending = drainResolvers;
    drainResolvers = [];
    for (const resolve of pending) resolve();
  };

  const sendControl = (frame: ControlFrame) => {
    if (ws.readyState !== UndiciWebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // Ignore send errors on closing sockets.
    }
  };

  const sendData = (streamId: number, flags: number, payload: Uint8Array) => {
    if (ws.readyState !== UndiciWebSocket.OPEN) return;
    try {
      ws.send(encodeDataFrame(streamId, flags, payload));
    } catch {
      // Ignore send errors on closing sockets.
    }
  };

  const deleteHttpStream = (streamId: number, entry: TrackedHttpStream) => {
    if (entry.resumeTimer !== null) {
      clearInterval(entry.resumeTimer);
      entry.resumeTimer = null;
    }
    if (httpStreams.get(streamId) === entry) {
      httpStreams.delete(streamId);
      notifyDrainIfIdle();
    }
  };

  const cleanupStreams = () => {
    for (const entry of httpStreams.values()) {
      if (entry.resumeTimer !== null) {
        clearInterval(entry.resumeTimer);
        entry.resumeTimer = null;
      }
      entry.resetSent = true;
      try {
        entry.res?.destroy();
      } catch {
        // Ignore response destroy errors.
      }
      try {
        entry.req.destroy();
      } catch {
        // Ignore request destroy errors.
      }
    }
    httpStreams.clear();
    notifyDrainIfIdle();
    for (const child of wsStreams.values()) {
      child.pending.length = 0;
      child.pendingBytes = 0;
      try {
        child.ws.close(1001, "tunnel closed");
      } catch {
        // Ignore close errors on already-closing sockets.
      }
    }
    wsStreams.clear();
  };

  const closeTunnelSocket = (code: number, reason: string) => {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore close errors.
    }
  };

  const heartbeatFiber = yield* Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(Duration.millis(HEARTBEAT_INTERVAL_MS));
      if (!opened || ws.readyState !== UndiciWebSocket.OPEN) continue;
      if (missedPongs >= HEARTBEAT_MAX_MISSED) {
        onHeartbeatTimeout?.();
        return;
      }
      missedPongs += 1;
      sendControl({ type: "ping", ts: yield* Clock.currentTimeMillis });
    }
  }).pipe(Effect.forkChild);

  return yield* Effect.callback<TunnelSessionResult>((resume) => {
    let settled = false;
    let handshakeTimedOut = false;
    let heartbeatTimedOut = false;
    let errorCloseTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatCloseTimer: ReturnType<typeof setTimeout> | null = null;
    const classifyClose = (event: {
      readonly code: number;
      readonly reason: string;
    }): TunnelSessionResult => {
      if (event.code === 4401 || event.code === 4403) {
        const reason = sanitizeMessage(event.reason);
        return {
          stopReconnect: true,
          opened,
          rejected: true,
          errorCode: "auth_rejected",
          errorMessage: reason
            ? `Tunnel rejected by service (${event.code}: ${reason}).`
            : `Tunnel rejected by service (${event.code}).`,
        };
      }
      if (upgradeStatus === 401 || upgradeStatus === 403) {
        return {
          stopReconnect: true,
          opened,
          rejected: true,
          errorCode: "auth_rejected",
          errorMessage: `Tunnel upgrade rejected with HTTP ${upgradeStatus}.`,
        };
      }
      if (heartbeatTimedOut) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "heartbeat_timeout",
          errorMessage: "Tunnel heartbeat timed out.",
        };
      }
      if (handshakeTimedOut) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "handshake_timeout",
          errorMessage: "Tunnel handshake timed out.",
        };
      }
      if (connectFailure !== undefined) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          ...(connectFailure.code ? { errorCode: connectFailure.code } : {}),
          ...(connectFailure.message ? { errorMessage: connectFailure.message } : {}),
        };
      }
      if (!opened) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "handshake_failed",
          errorMessage: "Tunnel handshake failed.",
        };
      }
      if (event.code === 1006) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "connection_lost",
          errorMessage: "Tunnel connection was lost.",
        };
      }
      return { stopReconnect: false, opened, rejected: false };
    };
    const classifyTimeout = (): TunnelSessionResult => {
      if (heartbeatTimedOut) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "heartbeat_timeout",
          errorMessage: "Tunnel heartbeat timed out.",
        };
      }
      if (handshakeTimedOut) {
        return {
          stopReconnect: false,
          opened,
          rejected: false,
          errorCode: "handshake_timeout",
          errorMessage: "Tunnel handshake timed out.",
        };
      }
      return classifyClose({ code: 1006, reason: "" });
    };
    const handshakeTimer = setTimeout(() => {
      if (opened || settled) return;
      handshakeTimedOut = true;
      try {
        ws.close(4000, "handshake timeout");
      } catch {
        // Ignore close errors on connecting socket.
      }
      finish(classifyTimeout());
    }, HANDSHAKE_TIMEOUT_MS);
    handshakeTimer.unref();

    const clearTimers = () => {
      clearTimeout(handshakeTimer);
      if (errorCloseTimer !== null) {
        clearTimeout(errorCloseTimer);
        errorCloseTimer = null;
      }
      if (heartbeatCloseTimer !== null) {
        clearTimeout(heartbeatCloseTimer);
        heartbeatCloseTimer = null;
      }
    };

    onHeartbeatTimeout = () => {
      if (settled) return;
      heartbeatTimedOut = true;
      closeTunnelSocket(4000, "heartbeat timeout");
      // A half-open NAT blackhole never replies with a Close frame; force-finish so maintainTunnel reconnects.
      if (heartbeatCloseTimer === null) {
        heartbeatCloseTimer = setTimeout(() => {
          finish(classifyTimeout());
        }, HEARTBEAT_CLOSE_GRACE_MS);
        heartbeatCloseTimer.unref();
      }
    };

    const finish = (result: TunnelSessionResult) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (input.drainRef && input.drainRef.current === drainControl) {
        input.drainRef.current = null;
      }
      cleanupStreams();
      resume(Effect.succeed(result));
    };

    const drainControl: TunnelDrainControl = {
      drain: (timeoutMs: number) =>
        new Promise<void>((resolve) => {
          draining = true;
          if (settled || httpStreams.size === 0) {
            resolve();
            return;
          }
          let done = false;
          const complete = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(complete, timeoutMs);
          timer.unref();
          drainResolvers.push(complete);
        }),
    };
    if (input.drainRef) {
      input.drainRef.current = drainControl;
    }

    const handleHttpRequest = (frame: Record<string, unknown>) => {
      if (!isValidStreamId(frame.id)) return;
      const streamId = frame.id;
      if (draining) {
        sendControl({ type: "stream_reset", id: streamId, code: 503, reason: "draining" });
        return;
      }
      if (httpStreams.has(streamId) || wsStreams.has(streamId)) {
        sendControl({
          type: "stream_reset",
          id: streamId,
          code: 400,
          reason: "duplicate_stream_id",
        });
        return;
      }
      if (httpStreams.size >= MAX_CONCURRENT_HTTP_STREAMS) {
        sendControl({ type: "stream_reset", id: streamId, code: 503, reason: "too_many_streams" });
        return;
      }
      if (!isValidHttpMethod(frame.method)) {
        sendControl({ type: "stream_reset", id: streamId, code: 400, reason: "invalid_method" });
        return;
      }
      if (!isSafeRelativePath(frame.path)) {
        sendControl({ type: "stream_reset", id: streamId, code: 400, reason: "invalid_path" });
        return;
      }
      if (!isPlainRecord(frame.headers)) {
        sendControl({ type: "stream_reset", id: streamId, code: 400, reason: "invalid_headers" });
        return;
      }

      const headers = buildLoopbackHeaders(frame.headers, input.binding, false);
      const hasBody = frame.hasBody === true;
      let req: NodeHttp.ClientRequest;
      try {
        req = NodeHttp.request({
          hostname: localHostname,
          port: input.localPort,
          method: frame.method,
          path: frame.path,
          headers,
        });
      } catch {
        sendControl({ type: "stream_reset", id: streamId, code: 400, reason: "invalid_request" });
        return;
      }

      const entry: TrackedHttpStream = {
        req,
        res: null,
        bodyEnded: !hasBody,
        resetSent: false,
        resumeTimer: null,
      };
      httpStreams.set(streamId, entry);

      const failStream = (code: number, reason: string) => {
        if (entry.resetSent) return;
        entry.resetSent = true;
        deleteHttpStream(streamId, entry);
        sendControl({ type: "stream_reset", id: streamId, code, reason });
      };

      req.on("response", (res) => {
        entry.res = res;
        sendControl({
          type: "http_res",
          id: streamId,
          status: res.statusCode ?? 502,
          headers: sanitizeResponseHeaders(res.headers),
          hasBody: true,
        });
        res.on("data", (chunk: Buffer) => {
          if (entry.resetSent) return;
          sendData(streamId, FLAG_HTTP_DATA, chunk);
          if (ws.bufferedAmount > BACKPRESSURE_HIGH_WATER_BYTES && entry.resumeTimer === null) {
            res.pause();
            entry.resumeTimer = setInterval(() => {
              if (settled || entry.resetSent || ws.readyState !== UndiciWebSocket.OPEN) {
                if (entry.resumeTimer !== null) {
                  clearInterval(entry.resumeTimer);
                  entry.resumeTimer = null;
                }
                if (!entry.resetSent && ws.readyState !== UndiciWebSocket.OPEN) {
                  entry.resetSent = true;
                  deleteHttpStream(streamId, entry);
                  try {
                    res.destroy();
                    req.destroy();
                  } catch {
                    // Ignore destroy errors.
                  }
                }
                return;
              }
              if (ws.bufferedAmount <= BACKPRESSURE_LOW_WATER_BYTES) {
                if (entry.resumeTimer !== null) {
                  clearInterval(entry.resumeTimer);
                  entry.resumeTimer = null;
                }
                res.resume();
              }
            }, BACKPRESSURE_POLL_MS);
            entry.resumeTimer.unref();
          }
        });
        res.on("end", () => {
          if (entry.resetSent) return;
          entry.resetSent = true;
          deleteHttpStream(streamId, entry);
          sendControl({ type: "stream_end", id: streamId });
        });
        res.on("close", () => {
          if (!res.complete && !entry.resetSent) {
            failStream(502, "upstream_closed");
          } else {
            deleteHttpStream(streamId, entry);
          }
        });
        res.on("error", () => {
          failStream(502, "upstream_error");
        });
      });

      req.on("error", () => {
        failStream(502, "connect_failed");
      });

      if (!hasBody) {
        try {
          req.end();
        } catch {
          failStream(502, "connect_failed");
        }
      }
    };

    const handleWsOpen = (frame: Record<string, unknown>) => {
      if (!isValidStreamId(frame.id)) return;
      const streamId = frame.id;
      if (draining) {
        sendControl({ type: "stream_reset", id: streamId, code: 1001, reason: "draining" });
        return;
      }
      if (httpStreams.has(streamId) || wsStreams.has(streamId)) {
        sendControl({
          type: "stream_reset",
          id: streamId,
          code: 1008,
          reason: "duplicate_stream_id",
        });
        return;
      }
      if (wsStreams.size >= MAX_CONCURRENT_WS_STREAMS) {
        sendControl({ type: "stream_reset", id: streamId, code: 1013, reason: "too_many_streams" });
        return;
      }
      if (!isSafeRelativePath(frame.path)) {
        sendControl({ type: "stream_reset", id: streamId, code: 1008, reason: "invalid_path" });
        return;
      }
      if (!isPlainRecord(frame.headers)) {
        sendControl({ type: "stream_reset", id: streamId, code: 1008, reason: "invalid_headers" });
        return;
      }

      const headers = buildLoopbackHeaders(frame.headers, input.binding, true);
      const rawProtocol = headers["sec-websocket-protocol"];
      delete headers["sec-websocket-protocol"];
      const protocols =
        typeof rawProtocol === "string"
          ? rawProtocol
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean)
          : Array.isArray(rawProtocol)
            ? rawProtocol
            : undefined;
      const flatHeaders: Record<string, string> = Object.create(null);
      for (const [k, v] of Object.entries(headers)) {
        flatHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
      }
      let localWs: Undici.WebSocket;
      try {
        localWs = new UndiciWebSocket(`ws://${localUrlHost}:${input.localPort}${frame.path}`, {
          ...(protocols && protocols.length > 0 ? { protocols } : {}),
          headers: flatHeaders,
        });
      } catch {
        sendControl({ type: "stream_reset", id: streamId, code: 1008, reason: "invalid_request" });
        return;
      }
      localWs.binaryType = "arraybuffer";
      const wsEntry: TrackedWsStream = { ws: localWs, pending: [], pendingBytes: 0 };
      wsStreams.set(streamId, wsEntry);

      let childQueue: Promise<void> = Promise.resolve();
      const deliverChildMessage = (data: unknown) => {
        if (wsStreams.get(streamId) !== wsEntry) return;
        if (typeof data === "string") {
          sendData(streamId, FLAG_WS_TEXT, Buffer.from(data, "utf8"));
          return;
        }
        const sync = toBufferSync(data);
        if (sync !== null) {
          sendData(streamId, FLAG_WS_BINARY, sync);
          return;
        }
        childQueue = childQueue
          .then(() => toBufferAsync(data))
          .then((buf) => {
            if (buf && wsStreams.get(streamId) === wsEntry) {
              sendData(streamId, FLAG_WS_BINARY, buf);
            }
          })
          .catch(() => undefined);
      };

      localWs.addEventListener("open", () => {
        if (wsStreams.get(streamId) !== wsEntry) return;
        sendControl({
          type: "ws_opened",
          id: streamId,
          status: 101,
          headers: localWs.protocol ? { "sec-websocket-protocol": localWs.protocol } : {},
        });
        while (wsEntry.pending.length > 0 && localWs.readyState === UndiciWebSocket.OPEN) {
          const item = wsEntry.pending.shift()!;
          wsEntry.pendingBytes -= item.payload.byteLength;
          try {
            if (item.flags === FLAG_WS_TEXT) {
              localWs.send(item.payload.toString("utf8"));
            } else {
              localWs.send(item.payload);
            }
          } catch {
            wsEntry.pending.length = 0;
            wsEntry.pendingBytes = 0;
            break;
          }
        }
      });

      localWs.addEventListener("message", (event) => {
        deliverChildMessage(event.data);
      });

      localWs.addEventListener("close", (event) => {
        if (wsStreams.get(streamId) !== wsEntry) return;
        wsStreams.delete(streamId);
        wsEntry.pending.length = 0;
        wsEntry.pendingBytes = 0;
        sendControl({
          type: "stream_reset",
          id: streamId,
          code: normalizeWsCloseCode(event.code),
          ...(event.reason ? { reason: truncateCloseReason(event.reason) } : {}),
        });
      });

      localWs.addEventListener("error", () => {
        if (wsStreams.get(streamId) !== wsEntry) return;
        wsStreams.delete(streamId);
        wsEntry.pending.length = 0;
        wsEntry.pendingBytes = 0;
        sendControl({
          type: "stream_reset",
          id: streamId,
          code: 1011,
          reason: "upstream_ws_error",
        });
      });
    };

    const handleControl = (raw: string) => {
      if (Buffer.byteLength(raw, "utf8") > MAX_INBOUND_CONTROL_BYTES) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      if (!isPlainRecord(parsed) || typeof parsed.type !== "string") return;

      switch (parsed.type) {
        case "ping":
          if (typeof parsed.ts === "number" && Number.isFinite(parsed.ts)) {
            sendControl({ type: "pong", ts: parsed.ts });
          }
          break;
        case "pong":
          missedPongs = 0;
          break;
        case "http_req":
          handleHttpRequest(parsed);
          break;
        case "ws_open":
          handleWsOpen(parsed);
          break;
        case "stream_end": {
          if (!isValidStreamId(parsed.id)) break;
          const httpEntry = httpStreams.get(parsed.id);
          if (httpEntry && !httpEntry.bodyEnded) {
            httpEntry.bodyEnded = true;
            try {
              if (!httpEntry.req.destroyed && !httpEntry.req.writableEnded) {
                httpEntry.req.end();
              }
            } catch {
              httpEntry.resetSent = true;
              deleteHttpStream(parsed.id, httpEntry);
            }
          }
          const childEntry = wsStreams.get(parsed.id);
          if (childEntry) {
            wsStreams.delete(parsed.id);
            childEntry.pending.length = 0;
            childEntry.pendingBytes = 0;
            try {
              childEntry.ws.close(1000);
            } catch {
              // Ignore close errors.
            }
          }
          break;
        }
        case "stream_reset": {
          if (!isValidStreamId(parsed.id)) break;
          const httpEntry = httpStreams.get(parsed.id);
          if (httpEntry) {
            httpEntry.resetSent = true;
            deleteHttpStream(parsed.id, httpEntry);
            try {
              httpEntry.res?.destroy();
            } catch {
              // Ignore destroy errors.
            }
            try {
              httpEntry.req.destroy();
            } catch {
              // Ignore destroy errors.
            }
          }
          const childEntry = wsStreams.get(parsed.id);
          if (childEntry) {
            wsStreams.delete(parsed.id);
            childEntry.pending.length = 0;
            childEntry.pendingBytes = 0;
            const code = normalizeWsCloseCode(parsed.code);
            try {
              childEntry.ws.close(code, truncateCloseReason(parsed.reason));
            } catch {
              // Ignore close errors.
            }
          }
          break;
        }
        default:
          break;
      }
    };

    const handleBinary = (buf: Buffer) => {
      if (buf.byteLength < 5) return;
      const streamId = buf.readUInt32BE(0);
      const flags = buf.readUInt8(4);
      if (buf.byteLength > MAX_INBOUND_BINARY_BYTES) {
        const httpEntry = httpStreams.get(streamId);
        if (httpEntry) {
          httpEntry.resetSent = true;
          deleteHttpStream(streamId, httpEntry);
          try {
            httpEntry.res?.destroy();
            httpEntry.req.destroy();
          } catch {
            // Ignore destroy errors.
          }
          sendControl({ type: "stream_reset", id: streamId, code: 413, reason: "frame_too_large" });
        }
        const childEntry = wsStreams.get(streamId);
        if (childEntry) {
          wsStreams.delete(streamId);
          childEntry.pending.length = 0;
          childEntry.pendingBytes = 0;
          try {
            childEntry.ws.close(1009, "frame_too_large");
          } catch {
            // Ignore close errors.
          }
          sendControl({
            type: "stream_reset",
            id: streamId,
            code: 1009,
            reason: "frame_too_large",
          });
        }
        return;
      }
      const payload = buf.subarray(5);
      if (flags === FLAG_HTTP_DATA || flags === FLAG_HTTP_DATA_END) {
        const httpEntry = httpStreams.get(streamId);
        if (!httpEntry || httpEntry.bodyEnded || httpEntry.req.destroyed) return;
        try {
          if (payload.byteLength > 0 && !httpEntry.req.writableEnded) {
            if (httpEntry.req.writableLength + payload.byteLength > MAX_HTTP_REQ_BUFFER_BYTES) {
              httpEntry.resetSent = true;
              deleteHttpStream(streamId, httpEntry);
              httpEntry.res?.destroy();
              httpEntry.req.destroy();
              sendControl({
                type: "stream_reset",
                id: streamId,
                code: 413,
                reason: "request_buffer_exceeded",
              });
              return;
            }
            httpEntry.req.write(payload);
          }
          if (flags === FLAG_HTTP_DATA_END) {
            httpEntry.bodyEnded = true;
            if (!httpEntry.req.writableEnded) {
              httpEntry.req.end();
            }
          }
        } catch {
          httpEntry.resetSent = true;
          deleteHttpStream(streamId, httpEntry);
          sendControl({ type: "stream_reset", id: streamId, code: 502, reason: "write_failed" });
        }
        return;
      }
      if (flags === FLAG_WS_TEXT || flags === FLAG_WS_BINARY) {
        const childEntry = wsStreams.get(streamId);
        if (!childEntry) return;
        const childWs = childEntry.ws;
        if (childWs.readyState === UndiciWebSocket.CONNECTING) {
          if (
            childEntry.pending.length >= MAX_WS_PREOPEN_FRAMES ||
            childEntry.pendingBytes + payload.byteLength > MAX_WS_PREOPEN_BYTES
          ) {
            wsStreams.delete(streamId);
            childEntry.pending.length = 0;
            childEntry.pendingBytes = 0;
            try {
              childWs.close(1009, "preopen_buffer_exceeded");
            } catch {
              // Ignore close errors.
            }
            sendControl({
              type: "stream_reset",
              id: streamId,
              code: 1009,
              reason: "preopen_buffer_exceeded",
            });
            return;
          }
          // Copy payload slice so the backing tunnel frame buffer is not retained while queued.
          childEntry.pending.push({ flags, payload: Buffer.from(payload) });
          childEntry.pendingBytes += payload.byteLength;
          return;
        }
        if (childWs.readyState !== UndiciWebSocket.OPEN) return;
        try {
          if (flags === FLAG_WS_TEXT) {
            childWs.send(payload.toString("utf8"));
          } else {
            childWs.send(payload);
          }
        } catch {
          // Ignore send errors on closing child socket.
        }
      }
    };

    let pendingAsyncInbound = 0;
    let inboundQueue: Promise<void> = Promise.resolve();

    ws.addEventListener("open", () => {
      opened = true;
      missedPongs = 0;
      clearTimeout(handshakeTimer);
      input.onOpen?.();
    });

    ws.addEventListener("message", (event) => {
      const data = event.data;
      if (typeof data === "string") {
        if (pendingAsyncInbound === 0) {
          handleControl(data);
        } else {
          inboundQueue = inboundQueue.then(() => handleControl(data)).catch(() => undefined);
        }
        return;
      }
      const syncBuf = toBufferSync(data);
      if (syncBuf !== null) {
        if (pendingAsyncInbound === 0) {
          handleBinary(syncBuf);
        } else {
          inboundQueue = inboundQueue.then(() => handleBinary(syncBuf)).catch(() => undefined);
        }
        return;
      }
      pendingAsyncInbound += 1;
      inboundQueue = inboundQueue
        .then(() => toBufferAsync(data))
        .then((buf) => {
          if (buf) handleBinary(buf);
        })
        .catch(() => undefined)
        .finally(() => {
          pendingAsyncInbound -= 1;
        });
    });

    ws.addEventListener("close", (event) => {
      finish(classifyClose({ code: event.code, reason: event.reason }));
    });

    ws.addEventListener("error", () => {
      // Wait briefly for the accompanying `close` event so 4401/4403 stopReconnect codes are not lost.
      if (settled || errorCloseTimer !== null) return;
      errorCloseTimer = setTimeout(() => {
        finish(classifyTimeout());
      }, ERROR_CLOSE_GRACE_MS);
      errorCloseTimer.unref();
    });

    return Effect.sync(() => {
      settled = true;
      clearTimers();
      if (input.drainRef && input.drainRef.current === drainControl) {
        input.drainRef.current = null;
      }
      cleanupStreams();
      try {
        ws.close(1000, "host shutdown");
      } catch {
        // Ignore close errors during cancellation.
      }
    });
  }).pipe(
    Effect.ensuring(Fiber.interrupt(heartbeatFiber)),
    Effect.ensuring(Effect.sync(disposeDispatcher)),
  );
});

export const start = Effect.gen(function* () {
  const httpServer = yield* HttpServer.HttpServer;
  const address = httpServer.address;
  if (typeof address === "string" || !("port" in address)) {
    return;
  }
  const localPort = address.port;
  const localHost = loopbackUrlHostForAddress(address);
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const signingKey = yield* EnvironmentSigningKey;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const host = yield* KodeConnectHost.KodeConnectHost;
  const tunnelStatus = yield* KodeConnectTunnelStatusStore.KodeConnectTunnelStatusStore;
  const environmentId = yield* environment.getEnvironmentId;
  const hostAudience = kodeConnectHostAudience(environmentId);

  const signTunnelProof = Effect.fn("KodeConnectTunnel.signProof")(function* (
    binding: KodeConnectBinding,
  ) {
    const hostIdentity = yield* kodeConnectSigningIdentity(signingKey.publicKey).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    return yield* signingKey.sign({
      typ: KODE_CONNECT_PROOF_TYPES.tunnel,
      payload: {
        iss: hostAudience,
        aud: binding.serviceId,
        jti: yield* random.uuidV4(),
        iat: now,
        exp: now + KODE_CONNECT_PROOF_TTL_SECONDS,
        environmentId,
        bindingId: binding.bindingId,
        hostKeyId: hostIdentity.keyId,
        endpoint: binding.endpoint,
      },
    });
  });

  const activeDrainRef: { current: TunnelDrainControl | null } = { current: null };
  let activeFiber: Fiber.Fiber<void, never> | null = null;
  let activeKey: string | null = null;
  let activeBindingId: string | null = null;

  const maintainTunnel = Effect.fn("KodeConnectTunnel.maintain")(function* (
    myKey: string,
    binding: KodeConnectBinding,
    tunnelUrl: string,
    hostTunnelCaPem: string | undefined,
  ) {
    let attempt = 0;
    let activeAttemptId: number | null = null;
    return yield* Effect.gen(function* () {
      while (true) {
        if (activeKey !== myKey) return;
        const attemptId = tunnelStatus.beginAttempt(binding.bindingId);
        activeAttemptId = attemptId;
        const proof = yield* signTunnelProof(binding).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to sign Kode Connect tunnel proof", { cause }).pipe(
              Effect.as(null),
            ),
          ),
        );
        if (proof === null) {
          activeAttemptId = null;
          tunnelStatus.markDisconnected(binding.bindingId, attemptId, {
            code: "proof_signing_failed",
            message: "Failed to sign the tunnel proof.",
          });
          yield* Effect.sleep(Duration.millis(RECONNECT_MAX_MS));
          continue;
        }
        const startedAt = yield* Clock.currentTimeMillis;
        const result = yield* runTunnelSession({
          binding,
          tunnelUrl,
          authProof: proof,
          localPort,
          localHost,
          hostTunnelCaPem,
          drainRef: activeDrainRef,
          onOpen: () => tunnelStatus.markConnected(binding.bindingId, attemptId),
        });
        activeAttemptId = null;
        if (result.rejected) {
          tunnelStatus.markRejected(binding.bindingId, attemptId, {
            code: result.errorCode ?? "auth_rejected",
            ...(result.errorMessage ? { message: result.errorMessage } : {}),
          });
        } else {
          tunnelStatus.markDisconnected(binding.bindingId, attemptId, {
            ...(result.errorCode ? { code: result.errorCode } : {}),
            ...(result.errorMessage ? { message: result.errorMessage } : {}),
          });
        }
        const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
        if (result.stopReconnect) {
          yield* Effect.logWarning("Kode Connect tunnel rejected by service; stopping reconnect", {
            bindingId: binding.bindingId,
            serviceId: binding.serviceId,
          });
          return;
        }
        attempt = result.opened && elapsed >= STABLE_UPTIME_MS ? 0 : attempt + 1;
        const baseDelay = Math.min(RECONNECT_BASE_MS * 2 ** Math.min(attempt, 5), RECONNECT_MAX_MS);
        const jitter = Math.floor((yield* Random.next) * baseDelay * 0.25);
        yield* Effect.sleep(Duration.millis(baseDelay + jitter));
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (activeAttemptId !== null) {
            tunnelStatus.markDisconnected(binding.bindingId, activeAttemptId);
            activeAttemptId = null;
          }
          if (activeKey === myKey) {
            activeKey = null;
            activeFiber = null;
          }
        }),
      ),
    );
  });

  const reconcile = Effect.fn("KodeConnectTunnel.reconcile")(function* () {
    const target = ManagedLimits.allowsConnect(policy)
      ? (yield* readKodeConnectBindings(secrets).pipe(Effect.orElseSucceed(() => [])))
          .filter((record) => record.state !== "revoked" && record.binding.hostTunnelUrl)
          .at(-1)
      : undefined;
    const nextKey =
      target && target.binding.hostTunnelUrl
        ? `${target.binding.bindingId}:${target.binding.hostTunnelUrl}:${
            target.hostTunnelCaPem === undefined ? "none" : sha256Hex(target.hostTunnelCaPem)
          }`
        : null;
    if (nextKey === activeKey) return;
    const previousBindingId = activeBindingId;
    if (activeFiber !== null) {
      const drain = activeDrainRef.current;
      if (drain !== null) {
        yield* Effect.promise(() => drain.drain(DRAIN_GRACE_MS));
      }
      const previousFiber = activeFiber;
      activeFiber = null;
      activeKey = null;
      yield* Fiber.interrupt(previousFiber);
    }
    const nextBindingId = target?.binding.bindingId ?? null;
    if (previousBindingId !== null && previousBindingId !== nextBindingId) {
      tunnelStatus.clearBinding(previousBindingId);
    }
    activeKey = nextKey;
    activeBindingId = nextBindingId;
    if (target && target.binding.hostTunnelUrl && nextKey !== null) {
      activeFiber = yield* Effect.forkScoped(
        maintainTunnel(
          nextKey,
          target.binding,
          target.binding.hostTunnelUrl,
          target.hostTunnelCaPem,
        ),
      );
    }
  });

  yield* reconcile();
  yield* SubscriptionRef.changes(host.bindingVersion).pipe(
    Stream.runForEach(() => reconcile()),
    Effect.forkScoped,
  );
});
