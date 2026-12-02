// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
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
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpServer } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  KODE_CONNECT_TUNNEL_ENDPOINT_HEADER,
  KODE_CONNECT_TUNNEL_TOKEN_HEADER,
  getKodeConnectTunnelInternalToken,
} from "../requestUrl.ts";
import { EnvironmentSigningKey } from "./environmentKeys.ts";
import * as KodeConnectHost from "./KodeConnectHost.ts";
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

const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_MAX_MISSED = 2;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const STABLE_UPTIME_MS = 30_000;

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

const encodeDataFrame = (streamId: number, flags: number, payload: Uint8Array): Buffer => {
  const frame = Buffer.allocUnsafe(5 + payload.byteLength);
  frame.writeUInt32BE(streamId >>> 0, 0);
  frame.writeUInt8(flags, 4);
  if (payload.byteLength > 0) {
    frame.set(payload, 5);
  }
  return frame;
};

const isSafeRelativePath = (path: string): boolean =>
  path.startsWith("/") && !path.startsWith("//") && !path.includes("\r") && !path.includes("\n");

const buildLoopbackHeaders = (
  incoming: TunnelHeaders,
  binding: KodeConnectBinding,
  forWebSocket: boolean,
): Record<string, string | Array<string>> => {
  const externalHost = new URL(binding.endpoint.httpBaseUrl).host;
  const headers: Record<string, string | Array<string>> = {};
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    const key = rawKey.toLowerCase();
    if (
      key === "host" ||
      key === KODE_CONNECT_TUNNEL_TOKEN_HEADER ||
      key === KODE_CONNECT_TUNNEL_ENDPOINT_HEADER
    ) {
      continue;
    }
    if (!forWebSocket && HOP_BY_HOP_HEADERS.has(key)) continue;
    if (forWebSocket && key.startsWith("sec-websocket-") && key !== "sec-websocket-protocol") {
      continue;
    }
    if (forWebSocket && HOP_BY_HOP_HEADERS.has(key)) continue;
    headers[key] = Array.isArray(rawValue) ? rawValue.map(String) : String(rawValue);
  }
  headers.host = externalHost;
  headers["x-forwarded-proto"] = "https";
  headers[KODE_CONNECT_TUNNEL_TOKEN_HEADER] = getKodeConnectTunnelInternalToken();
  headers[KODE_CONNECT_TUNNEL_ENDPOINT_HEADER] = binding.endpoint.httpBaseUrl;
  return headers;
};

const sanitizeResponseHeaders = (incoming: NodeHttp.IncomingHttpHeaders): TunnelHeaders => {
  const headers: TunnelHeaders = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  return headers;
};

const toBuffer = async (data: unknown): Promise<Buffer | null> => {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  return null;
};

interface TunnelSessionResult {
  readonly stopReconnect: boolean;
  readonly opened: boolean;
}

export const runTunnelSession = Effect.fn("KodeConnectTunnel.runSession")(function* (input: {
  readonly binding: KodeConnectBinding;
  readonly tunnelUrl: string;
  readonly authProof: string;
  readonly localPort: number;
}) {
  const { WebSocket: UndiciWebSocket } = requireUndici("undici") as typeof Undici;
  const ws = new UndiciWebSocket(input.tunnelUrl, {
    protocols: [KODE_CONNECT_TUNNEL_SUBPROTOCOL],
    headers: { authorization: `Bearer ${input.authProof}` },
  });
  ws.binaryType = "arraybuffer";

  const httpStreams = new Map<number, NodeHttp.ClientRequest>();
  const wsStreams = new Map<number, Undici.WebSocket>();
  let opened = false;
  let missedPongs = 0;

  const sendControl = (frame: ControlFrame) => {
    if (ws.readyState === UndiciWebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  };

  const sendData = (streamId: number, flags: number, payload: Uint8Array) => {
    if (ws.readyState === UndiciWebSocket.OPEN) {
      ws.send(encodeDataFrame(streamId, flags, payload));
    }
  };

  const cleanupStreams = () => {
    for (const req of httpStreams.values()) {
      req.destroy();
    }
    httpStreams.clear();
    for (const child of wsStreams.values()) {
      try {
        child.close(1001, "tunnel closed");
      } catch {
        // Ignore close errors on already-closing sockets.
      }
    }
    wsStreams.clear();
  };

  const heartbeatFiber = yield* Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(Duration.millis(HEARTBEAT_INTERVAL_MS));
      if (!opened || ws.readyState !== UndiciWebSocket.OPEN) continue;
      if (missedPongs >= HEARTBEAT_MAX_MISSED) {
        ws.close(4000, "heartbeat timeout");
        return;
      }
      missedPongs += 1;
      sendControl({ type: "ping", ts: yield* Clock.currentTimeMillis });
    }
  }).pipe(Effect.forkChild);

  return yield* Effect.callback<TunnelSessionResult>((resume) => {
    let settled = false;

    const finish = (result: TunnelSessionResult) => {
      if (settled) return;
      settled = true;
      cleanupStreams();
      resume(Effect.succeed(result));
    };

    const handleHttpRequest = (frame: Extract<ControlFrame, { readonly type: "http_req" }>) => {
      if (!isSafeRelativePath(frame.path)) {
        sendControl({ type: "stream_reset", id: frame.id, code: 400, reason: "invalid_path" });
        return;
      }
      const headers = buildLoopbackHeaders(frame.headers, input.binding, false);
      const req = NodeHttp.request(
        {
          hostname: "127.0.0.1",
          port: input.localPort,
          method: frame.method,
          path: frame.path,
          headers,
        },
        (res) => {
          sendControl({
            type: "http_res",
            id: frame.id,
            status: res.statusCode ?? 502,
            headers: sanitizeResponseHeaders(res.headers),
            hasBody: true,
          });
          res.on("data", (chunk: Buffer) => {
            sendData(frame.id, FLAG_HTTP_DATA, chunk);
          });
          res.on("end", () => {
            httpStreams.delete(frame.id);
            sendControl({ type: "stream_end", id: frame.id });
          });
          res.on("error", () => {
            httpStreams.delete(frame.id);
            sendControl({
              type: "stream_reset",
              id: frame.id,
              code: 502,
              reason: "upstream_error",
            });
          });
        },
      );
      req.on("error", () => {
        httpStreams.delete(frame.id);
        sendControl({ type: "stream_reset", id: frame.id, code: 502, reason: "connect_failed" });
      });
      if (frame.hasBody) {
        httpStreams.set(frame.id, req);
      } else {
        req.end();
      }
    };

    const handleWsOpen = (frame: Extract<ControlFrame, { readonly type: "ws_open" }>) => {
      if (!isSafeRelativePath(frame.path)) {
        sendControl({ type: "stream_reset", id: frame.id, code: 1008, reason: "invalid_path" });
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
      const flatHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        flatHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
      }
      const localWs = new UndiciWebSocket(`ws://127.0.0.1:${input.localPort}${frame.path}`, {
        ...(protocols && protocols.length > 0 ? { protocols } : {}),
        headers: flatHeaders,
      });
      localWs.binaryType = "arraybuffer";
      wsStreams.set(frame.id, localWs);

      localWs.addEventListener("open", () => {
        sendControl({
          type: "ws_opened",
          id: frame.id,
          status: 101,
          headers: localWs.protocol ? { "sec-websocket-protocol": localWs.protocol } : {},
        });
      });

      localWs.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          sendData(frame.id, FLAG_WS_TEXT, Buffer.from(event.data, "utf8"));
          return;
        }
        void toBuffer(event.data).then((buf) => {
          if (buf) sendData(frame.id, FLAG_WS_BINARY, buf);
        });
      });

      localWs.addEventListener("close", (event) => {
        wsStreams.delete(frame.id);
        sendControl({
          type: "stream_reset",
          id: frame.id,
          code: event.code || 1000,
          ...(event.reason ? { reason: event.reason } : {}),
        });
      });

      localWs.addEventListener("error", () => {
        if (!wsStreams.has(frame.id)) return;
        wsStreams.delete(frame.id);
        sendControl({
          type: "stream_reset",
          id: frame.id,
          code: 1011,
          reason: "upstream_ws_error",
        });
      });
    };

    const handleControl = (raw: string) => {
      let frame: ControlFrame;
      try {
        frame = JSON.parse(raw) as ControlFrame;
      } catch {
        return;
      }
      switch (frame.type) {
        case "ping":
          sendControl({ type: "pong", ts: frame.ts });
          break;
        case "pong":
          missedPongs = 0;
          break;
        case "http_req":
          handleHttpRequest(frame);
          break;
        case "ws_open":
          handleWsOpen(frame);
          break;
        case "stream_end": {
          const req = httpStreams.get(frame.id);
          if (req) {
            httpStreams.delete(frame.id);
            req.end();
          }
          const childWs = wsStreams.get(frame.id);
          if (childWs) {
            wsStreams.delete(frame.id);
            childWs.close(1000);
          }
          break;
        }
        case "stream_reset": {
          const req = httpStreams.get(frame.id);
          if (req) {
            httpStreams.delete(frame.id);
            req.destroy();
          }
          const childWs = wsStreams.get(frame.id);
          if (childWs) {
            wsStreams.delete(frame.id);
            const code =
              typeof frame.code === "number" &&
              (frame.code === 1000 || (frame.code >= 3000 && frame.code <= 4999))
                ? frame.code
                : 1000;
            childWs.close(code, frame.reason ?? "");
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
      const payload = buf.subarray(5);
      if (flags === FLAG_HTTP_DATA || flags === FLAG_HTTP_DATA_END) {
        const req = httpStreams.get(streamId);
        if (!req) return;
        if (payload.byteLength > 0) req.write(payload);
        if (flags === FLAG_HTTP_DATA_END) {
          httpStreams.delete(streamId);
          req.end();
        }
        return;
      }
      if (flags === FLAG_WS_TEXT || flags === FLAG_WS_BINARY) {
        const childWs = wsStreams.get(streamId);
        if (!childWs || childWs.readyState !== UndiciWebSocket.OPEN) return;
        if (flags === FLAG_WS_TEXT) {
          childWs.send(payload.toString("utf8"));
        } else {
          childWs.send(payload);
        }
      }
    };

    ws.addEventListener("open", () => {
      opened = true;
      missedPongs = 0;
    });

    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        handleControl(event.data);
        return;
      }
      void toBuffer(event.data).then((buf) => {
        if (buf) handleBinary(buf);
      });
    });

    ws.addEventListener("close", (event) => {
      const stopReconnect = event.code === 4401 || event.code === 4403;
      finish({ stopReconnect, opened });
    });

    ws.addEventListener("error", () => {
      finish({ stopReconnect: false, opened });
    });

    return Effect.sync(() => {
      settled = true;
      cleanupStreams();
      try {
        ws.close(1000, "host shutdown");
      } catch {
        // Ignore close errors during cancellation.
      }
    });
  }).pipe(Effect.ensuring(Fiber.interrupt(heartbeatFiber)));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const httpServer = yield* HttpServer.HttpServer;
    const address = httpServer.address;
    if (typeof address === "string" || !("port" in address)) {
      return;
    }
    const localPort = address.port;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const signingKey = yield* EnvironmentSigningKey;
    const policy = yield* ManagedPolicy.ManagedPolicy;
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const host = yield* KodeConnectHost.KodeConnectHost;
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

    const maintainTunnel = Effect.fn("KodeConnectTunnel.maintain")(function* (
      binding: KodeConnectBinding,
      tunnelUrl: string,
    ) {
      let attempt = 0;
      while (true) {
        const proof = yield* signTunnelProof(binding).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to sign Kode Connect tunnel proof", { cause }).pipe(
              Effect.as(null),
            ),
          ),
        );
        if (proof === null) {
          yield* Effect.sleep(Duration.millis(RECONNECT_MAX_MS));
          continue;
        }
        const startedAt = yield* Clock.currentTimeMillis;
        const result = yield* runTunnelSession({
          binding,
          tunnelUrl,
          authProof: proof,
          localPort,
        });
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
    });

    let activeFiber: Fiber.Fiber<void, never> | null = null;
    let activeKey: string | null = null;

    const reconcile = Effect.fn("KodeConnectTunnel.reconcile")(function* () {
      const target = ManagedLimits.allowsConnect(policy)
        ? (yield* readKodeConnectBindings(secrets).pipe(Effect.orElseSucceed(() => [])))
            .filter((record) => record.state !== "revoked" && record.binding.hostTunnelUrl)
            .at(-1)
        : undefined;
      const nextKey =
        target && target.binding.hostTunnelUrl
          ? `${target.binding.bindingId}:${target.binding.hostTunnelUrl}`
          : null;
      if (nextKey === activeKey) return;
      if (activeFiber !== null) {
        yield* Fiber.interrupt(activeFiber);
        activeFiber = null;
      }
      activeKey = nextKey;
      if (target && target.binding.hostTunnelUrl) {
        activeFiber = yield* Effect.forkScoped(
          maintainTunnel(target.binding, target.binding.hostTunnelUrl),
        );
      }
    });

    yield* reconcile();
    yield* SubscriptionRef.changes(host.bindingVersion).pipe(
      Stream.runForEach(() => reconcile()),
      Effect.forkScoped,
    );
  }),
);
