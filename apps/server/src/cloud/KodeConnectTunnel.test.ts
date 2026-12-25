// oxlint-disable effecttsgo/node-builtin-import -- The Connect tunnel owns native HTTP sockets and their timers.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodeHttps from "node:https";
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import {
  KODE_CONNECT_TUNNEL_SUBPROTOCOL,
  type KodeConnectBinding,
} from "@t3tools/contracts/kode-connect";

import {
  KODE_CONNECT_TUNNEL_ENDPOINT_HEADER,
  KODE_CONNECT_TUNNEL_TOKEN_HEADER,
  getKodeConnectTunnelInternalToken,
  requestEndpointBase,
  requestUrl,
} from "../requestUrl.ts";
import { KODE_CONNECT_TUNNEL_FLAGS, runTunnelSession } from "./KodeConnectTunnel.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Non-secret, self-signed 127.0.0.1 CA certificate, valid until 2126.
const TEST_TUNNEL_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg3EwCztQysKTvzdcR
g0LWq+axzUd4tHi9PyMdqh7PlGShRANCAARfQpoLgv/tOsHWCLriDza7Ruaey2b7
mR/nS6mLu6W7+agkEqDm0mE3F/ngpPjL4Jj0IGadeMcKNKFRSBgiLdfn
-----END PRIVATE KEY-----
`;
const TEST_TUNNEL_CA = `-----BEGIN CERTIFICATE-----
MIIBsDCCAVagAwIBAgIUWbn2Wt5kTxii1UU57NJMt/wTaUgwCgYIKoZIzj0EAwIw
JDEiMCAGA1UEAwwZdDNjb2RlIG91dGJvdW5kIGh0dHAgdGVzdDAgFw0yNjEwMTEy
MjQyMzZaGA8yMTI2MDkxNzIyNDIzNlowJDEiMCAGA1UEAwwZdDNjb2RlIG91dGJv
dW5kIGh0dHAgdGVzdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABF9CmguC/+06
wdYIuuIPNrtG5p7LZvuZH+dLqYu7pbv5qCQSoObSYTcX+eCk+MvgmPQgZp14xwo0
oVFIGCIt1+ejZDBiMB0GA1UdDgQWBBSsekAc30Q/zdIE/tvVDQKJL5oiCDAfBgNV
HSMEGDAWgBSsekAc30Q/zdIE/tvVDQKJL5oiCDAPBgNVHRMBAf8EBTADAQH/MA8G
A1UdEQQIMAaHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIgebUrkyP56242EJB7nCV7
A+Ke/q0rNPya3fjQa9O5B+kCIQC1SfmdNaFcNJ4JINlus4FfrRnfKiADS2MIJR9f
99BN0A==
-----END CERTIFICATE-----
`;

interface MinimalWsFrame {
  readonly opcode: number;
  readonly payload: Buffer;
}

class MinimalServerWebSocket {
  private buffer = Buffer.alloc(0);
  private readonly messageListeners: Array<(frame: MinimalWsFrame) => void> = [];
  private readonly socket: NodeStream.Duplex;

  constructor(socket: NodeStream.Duplex) {
    this.socket = socket;
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
  }

  onMessage(listener: (frame: MinimalWsFrame) => void) {
    this.messageListeners.push(listener);
  }

  private drain() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskSize = masked ? 4 : 0;
      if (this.buffer.length < offset + maskSize + length) return;
      const mask = masked ? this.buffer.subarray(offset, offset + 4) : null;
      const raw = Buffer.from(this.buffer.subarray(offset + maskSize, offset + maskSize + length));
      this.buffer = this.buffer.subarray(offset + maskSize + length);
      if (mask) {
        for (let i = 0; i < raw.length; i += 1) {
          raw[i] = raw[i]! ^ mask[i % 4]!;
        }
      }
      if (opcode === 0x08) {
        this.socket.end();
        return;
      }
      for (const listener of this.messageListeners) {
        listener({ opcode, payload: raw });
      }
    }
  }

  sendFrame(opcode: number, payload: Buffer) {
    const header: Array<number> = [0x80 | opcode];
    if (payload.length < 126) {
      header.push(payload.length);
    } else if (payload.length < 65536) {
      header.push(126, (payload.length >> 8) & 0xff, payload.length & 0xff);
    } else {
      const lenBuf = Buffer.alloc(8);
      lenBuf.writeBigUInt64BE(BigInt(payload.length), 0);
      header.push(127, ...lenBuf);
    }
    this.socket.write(Buffer.concat([Buffer.from(header), payload]));
  }

  sendText(text: string) {
    this.sendFrame(0x01, Buffer.from(text, "utf8"));
  }

  sendBinary(data: Buffer) {
    this.sendFrame(0x02, data);
  }

  close(code = 1000, reason = "") {
    const reasonBuf = Buffer.from(reason, "utf8");
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this.sendFrame(0x08, payload);
    this.socket.end();
  }
}

const acceptWsUpgrade = (
  req: NodeHttp.IncomingMessage,
  socket: NodeStream.Duplex,
  protocol?: string,
): MinimalServerWebSocket => {
  const key = req.headers["sec-websocket-key"];
  const accept = NodeCrypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
    "",
    "",
  ];
  socket.write(lines.join("\r\n"));
  return new MinimalServerWebSocket(socket);
};

const sampleBinding: KodeConnectBinding = {
  environmentId: "env_test",
  label: "Work Mac",
  hostIdentity: {
    keyId: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/bnd_123",
    wsBaseUrl: "wss://connect.example.test/e/bnd_123",
  },
  bindingId: "bnd_123",
  serviceId: "https://connect.example.test",
  owner: {
    issuer: "https://auth.example.test",
    subject: "alice",
  },
  serviceIdentity: {
    keyId: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    publicKey: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
  },
  hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
};

const listenServer = (server: NodeHttp.Server | NodeHttp2.Http2SecureServer) =>
  Effect.callback<number>((resume) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(Effect.succeed(typeof address === "object" && address ? address.port : 0));
    });
  });

const closeServer = (server: NodeHttp.Server | NodeHttp2.Http2SecureServer) =>
  Effect.callback<void>((resume) => {
    if ("closeAllConnections" in server) server.closeAllConnections();
    server.close(() => resume(Effect.void));
  });

describe("KodeConnectTunnel", () => {
  it("reconstructs path-scoped external URLs only for verified in-process tunnel requests", () => {
    const verified = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1:3773/oauth/token?grant=1", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3773",
          [KODE_CONNECT_TUNNEL_TOKEN_HEADER]: getKodeConnectTunnelInternalToken(),
          [KODE_CONNECT_TUNNEL_ENDPOINT_HEADER]: "https://connect.example.test/e/bnd_123",
        },
      }),
    );
    expect(Option.getOrUndefined(requestUrl(verified))?.href).toBe(
      "https://connect.example.test/e/bnd_123/oauth/token?grant=1",
    );
    expect(Option.getOrUndefined(requestEndpointBase(verified))).toBe(
      "https://connect.example.test/e/bnd_123",
    );

    const forged = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1:3773/oauth/token", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3773",
          [KODE_CONNECT_TUNNEL_TOKEN_HEADER]: "wrong-token",
          [KODE_CONNECT_TUNNEL_ENDPOINT_HEADER]: "https://evil.example.test/e/bnd_123",
        },
      }),
    );
    expect(Option.getOrUndefined(requestUrl(forged))?.href).toBe(
      "http://127.0.0.1:3773/oauth/token",
    );
    expect(Option.getOrUndefined(requestEndpointBase(forged))).toBe("http://127.0.0.1:3773");
  });

  it.live("multiplexes HTTP requests, WebSockets, heartbeats, and stops reconnect on 4403", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let seenTunnelHeaders: NodeHttp.IncomingHttpHeaders | null = null;
        const openSockets = new Set<NodeStream.Duplex>();
        const localServer = NodeHttp.createServer((req, res) => {
          seenTunnelHeaders = req.headers;
          const chunks: Array<Buffer> = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          req.on("end", () => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                method: req.method,
                url: req.url,
                body: Buffer.concat(chunks).toString("utf8"),
                endpoint: req.headers[KODE_CONNECT_TUNNEL_ENDPOINT_HEADER],
              }),
            );
          });
        });
        localServer.on("upgrade", (req, socket) => {
          openSockets.add(socket);
          socket.on("close", () => openSockets.delete(socket));
          const ws = acceptWsUpgrade(req, socket);
          ws.onMessage((frame) => {
            if (frame.opcode === 0x01) {
              ws.sendText(`echo:${frame.payload.toString("utf8")}`);
            } else if (frame.opcode === 0x02) {
              ws.sendBinary(Buffer.concat([Buffer.from("bin:"), frame.payload]));
            }
          });
        });
        const localPort = yield* listenServer(localServer);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const socket of openSockets) socket.destroy();
          }).pipe(Effect.andThen(closeServer(localServer))),
        );

        let seenAuthHeader: string | undefined;
        let seenSubprotocol: string | undefined;
        const relayWsDeferred = yield* Deferred.make<MinimalServerWebSocket>();
        const frameQueue = yield* Queue.unbounded<MinimalWsFrame>();

        const relayServer = NodeHttp.createServer();
        relayServer.on("upgrade", (req, socket) => {
          openSockets.add(socket);
          socket.on("close", () => openSockets.delete(socket));
          seenAuthHeader = req.headers.authorization;
          seenSubprotocol = req.headers["sec-websocket-protocol"];
          const ws = acceptWsUpgrade(req, socket, KODE_CONNECT_TUNNEL_SUBPROTOCOL);
          ws.onMessage((frame) => {
            Queue.offerUnsafe(frameQueue, frame);
          });
          Deferred.doneUnsafe(relayWsDeferred, Exit.succeed(ws));
        });
        const relayPort = yield* listenServer(relayServer);
        yield* Effect.addFinalizer(() => closeServer(relayServer));

        const sessionFiber = yield* Effect.forkScoped(
          runTunnelSession({
            binding: sampleBinding,
            tunnelUrl: `ws://127.0.0.1:${relayPort}/v1/host-tunnel`,
            authProof: "test-tunnel-jwt",
            localPort,
          }),
        );

        const relayWs = yield* Deferred.await(relayWsDeferred);
        expect(seenAuthHeader).toBe("Bearer test-tunnel-jwt");
        expect(seenSubprotocol).toBe(KODE_CONNECT_TUNNEL_SUBPROTOCOL);

        // 1. Heartbeat ping -> pong
        relayWs.sendText(JSON.stringify({ type: "ping", ts: 12345 }));
        const pongFrame = yield* Queue.take(frameQueue);
        expect(pongFrame.opcode).toBe(0x01);
        expect(JSON.parse(pongFrame.payload.toString("utf8"))).toEqual({
          type: "pong",
          ts: 12345,
        });

        // 2. HTTP POST with body and spoofed internal header stripped
        relayWs.sendText(
          JSON.stringify({
            type: "http_req",
            id: 1,
            method: "POST",
            path: "/api/kode-connect/v1/identity",
            headers: {
              "content-type": "application/json",
              [KODE_CONNECT_TUNNEL_TOKEN_HEADER]: "spoofed",
            },
            hasBody: true,
          }),
        );
        const reqBody = Buffer.from(JSON.stringify({ bindingId: "bnd_123", nonce: "n1" }), "utf8");
        const reqChunk = Buffer.alloc(5 + reqBody.length);
        reqChunk.writeUInt32BE(1, 0);
        reqChunk.writeUInt8(KODE_CONNECT_TUNNEL_FLAGS.HTTP_DATA_END, 4);
        reqBody.copy(reqChunk, 5);
        relayWs.sendBinary(reqChunk);

        const httpResFrame = yield* Queue.take(frameQueue);
        expect(httpResFrame.opcode).toBe(0x01);
        expect(JSON.parse(httpResFrame.payload.toString("utf8")).status).toBe(200);

        const httpDataFrame = yield* Queue.take(frameQueue);
        expect(httpDataFrame.opcode).toBe(0x02);
        expect(httpDataFrame.payload.readUInt32BE(0)).toBe(1);
        expect(httpDataFrame.payload.readUInt8(4)).toBe(KODE_CONNECT_TUNNEL_FLAGS.HTTP_DATA);

        const httpEndFrame = yield* Queue.take(frameQueue);
        expect(JSON.parse(httpEndFrame.payload.toString("utf8"))).toEqual({
          type: "stream_end",
          id: 1,
        });
        expect(JSON.parse(httpDataFrame.payload.subarray(5).toString("utf8"))).toEqual({
          method: "POST",
          url: "/api/kode-connect/v1/identity",
          body: JSON.stringify({ bindingId: "bnd_123", nonce: "n1" }),
          endpoint: "https://connect.example.test/e/bnd_123",
        });
        expect(seenTunnelHeaders?.[KODE_CONNECT_TUNNEL_TOKEN_HEADER]).toBe(
          getKodeConnectTunnelInternalToken(),
        );

        // 3. WebSocket bidirectional text + binary multiplexing
        relayWs.sendText(
          JSON.stringify({
            type: "ws_open",
            id: 2,
            path: "/ws?wsTicket=abc",
            headers: {},
          }),
        );
        const wsOpened = yield* Queue.take(frameQueue);
        expect(JSON.parse(wsOpened.payload.toString("utf8"))).toMatchObject({
          type: "ws_opened",
          id: 2,
          status: 101,
        });

        const wsTextPayload = Buffer.from("hello-kode", "utf8");
        const wsTextFrame = Buffer.alloc(5 + wsTextPayload.length);
        wsTextFrame.writeUInt32BE(2, 0);
        wsTextFrame.writeUInt8(KODE_CONNECT_TUNNEL_FLAGS.WS_TEXT, 4);
        wsTextPayload.copy(wsTextFrame, 5);
        relayWs.sendBinary(wsTextFrame);

        const wsTextReply = yield* Queue.take(frameQueue);
        expect(wsTextReply.opcode).toBe(0x02);
        expect(wsTextReply.payload.readUInt32BE(0)).toBe(2);
        expect(wsTextReply.payload.readUInt8(4)).toBe(KODE_CONNECT_TUNNEL_FLAGS.WS_TEXT);
        expect(wsTextReply.payload.subarray(5).toString("utf8")).toBe("echo:hello-kode");

        const wsBinPayload = Buffer.from([1, 2, 3]);
        const wsBinFrame = Buffer.alloc(5 + wsBinPayload.length);
        wsBinFrame.writeUInt32BE(2, 0);
        wsBinFrame.writeUInt8(KODE_CONNECT_TUNNEL_FLAGS.WS_BINARY, 4);
        wsBinPayload.copy(wsBinFrame, 5);
        relayWs.sendBinary(wsBinFrame);

        const wsBinReply = yield* Queue.take(frameQueue);
        expect(wsBinReply.opcode).toBe(0x02);
        expect(wsBinReply.payload.readUInt32BE(0)).toBe(2);
        expect(wsBinReply.payload.readUInt8(4)).toBe(KODE_CONNECT_TUNNEL_FLAGS.WS_BINARY);
        expect(
          wsBinReply.payload.subarray(5).equals(Buffer.from([98, 105, 110, 58, 1, 2, 3])),
        ).toBe(true);

        // 4. Close with 4403 -> stopReconnect = true
        relayWs.close(4403, "binding_revoked");
        const result = yield* Fiber.join(sessionFiber);
        expect(result).toEqual({
          stopReconnect: true,
          opened: true,
          rejected: true,
          errorCode: "auth_rejected",
          errorMessage: "Tunnel rejected by service (4403: binding_revoked).",
        });
      }),
    ),
  );

  it.live("trusts a per-session host tunnel CA and rejects missing or mismatched CAs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const openSockets = new Set<NodeStream.Duplex>();
        const relayWsDeferred = yield* Deferred.make<MinimalServerWebSocket>();
        const relayServer = NodeHttps.createServer({ key: TEST_TUNNEL_KEY, cert: TEST_TUNNEL_CA });
        relayServer.on("tlsClientError", () => undefined);
        relayServer.on("upgrade", (req, socket) => {
          openSockets.add(socket);
          socket.on("close", () => openSockets.delete(socket));
          const ws = acceptWsUpgrade(req, socket, KODE_CONNECT_TUNNEL_SUBPROTOCOL);
          Deferred.doneUnsafe(relayWsDeferred, Exit.succeed(ws));
        });
        const relayPort = yield* listenServer(relayServer);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const socket of openSockets) socket.destroy();
          }).pipe(Effect.andThen(closeServer(relayServer))),
        );
        const tunnelUrl = `wss://127.0.0.1:${relayPort}/v1/host-tunnel`;

        let openCount = 0;
        const trusted = yield* Effect.forkScoped(
          runTunnelSession({
            binding: sampleBinding,
            tunnelUrl,
            authProof: "test-tunnel-jwt",
            localPort: 1,
            hostTunnelCaPem: TEST_TUNNEL_CA,
            onOpen: () => {
              openCount += 1;
            },
          }),
        );
        const relayWs = yield* Deferred.await(relayWsDeferred);
        relayWs.close(1000, "done");
        expect(yield* Fiber.join(trusted)).toEqual({
          stopReconnect: false,
          opened: true,
          rejected: false,
        });
        expect(openCount).toBe(1);

        const missing = yield* runTunnelSession({
          binding: sampleBinding,
          tunnelUrl,
          authProof: "test-tunnel-jwt",
          localPort: 1,
        });
        expect(missing).toMatchObject({
          stopReconnect: false,
          opened: false,
          rejected: false,
        });
        expect(missing.errorCode).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");

        const mismatched = yield* runTunnelSession({
          binding: sampleBinding,
          tunnelUrl,
          authProof: "test-tunnel-jwt",
          localPort: 1,
          hostTunnelCaPem: NodeTls.rootCertificates[0]!,
        });
        expect(mismatched).toMatchObject({
          stopReconnect: false,
          opened: false,
          rejected: false,
        });
        expect(mismatched.errorCode).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
      }),
    ),
  );

  it.live(
    "negotiates HTTP/1.1 when the tunnel gateway prefers HTTP/2 without Extended CONNECT",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const openSockets = new Set<NodeStream.Duplex>();
          let upgraded = false;
          const relayServer = NodeHttp2.createSecureServer({
            key: TEST_TUNNEL_KEY,
            cert: TEST_TUNNEL_CA,
            allowHTTP1: true,
          });
          relayServer.on("tlsClientError", () => undefined);
          relayServer.on("upgrade", (req, socket) => {
            upgraded = true;
            openSockets.add(socket);
            socket.on("close", () => openSockets.delete(socket));
            const ws = acceptWsUpgrade(req, socket, KODE_CONNECT_TUNNEL_SUBPROTOCOL);
            ws.close(1000, "done");
          });
          const relayPort = yield* listenServer(relayServer);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              for (const socket of openSockets) socket.destroy();
            }).pipe(Effect.andThen(closeServer(relayServer))),
          );

          const result = yield* runTunnelSession({
            binding: sampleBinding,
            tunnelUrl: `wss://127.0.0.1:${relayPort}/v1/host-tunnel`,
            authProof: "test-tunnel-jwt",
            localPort: 1,
            hostTunnelCaPem: TEST_TUNNEL_CA,
          });
          expect(result).toEqual({
            stopReconnect: false,
            opened: true,
            rejected: false,
          });
          expect(upgraded).toBe(true);
        }),
      ),
  );

  it.live("classifies HTTP upgrade rejections as auth_rejected", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const statusCode of [401, 403] as const) {
          const relayServer = NodeHttp.createServer((_request, response) => {
            response.writeHead(statusCode, { "content-type": "text/plain" });
            response.end("rejected");
          });
          const relayPort = yield* listenServer(relayServer);
          yield* Effect.addFinalizer(() => closeServer(relayServer));
          const result = yield* runTunnelSession({
            binding: sampleBinding,
            tunnelUrl: `ws://127.0.0.1:${relayPort}/v1/host-tunnel`,
            authProof: "test-tunnel-jwt",
            localPort: 1,
          });
          expect(result).toEqual({
            stopReconnect: true,
            opened: false,
            rejected: true,
            errorCode: "auth_rejected",
            errorMessage: `Tunnel upgrade rejected with HTTP ${statusCode}.`,
          });
        }
      }),
    ),
  );
});
