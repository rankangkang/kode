// oxlint-disable effecttsgo/node-builtin-import -- A real HTTP peer verifies raw headers, redirects and socket cancellation.
import { expect, it } from "vite-plus/test";
import * as NodeHttp from "node:http";
import { REVERSE_PEER_MAX_STREAMS, type ReversePeerResponse } from "@t3tools/contracts/reversePeer";
import { PeerForwarder, peerForwardHeaders, peerForwardTarget } from "./peerForwarder.ts";

it("confines peer requests to exact routes on the managed loopback backend", () => {
  for (const path of [
    "https://evil.test/mcp",
    "//evil.test/mcp",
    "/mcp/../oauth/mcp/token",
    "/%2e%2e/mcp",
    "/mcp%2f",
    "/mcp#fragment",
    "/mcp\\x",
    "/ws",
    "/api/auth/session",
    "/api/peer-link/client-pairing",
    "/api/attachments/upload/file",
    "/oauth/mcp/approval",
    "/oauth/mcp/authorize",
    "/.well-known/other",
  ]) {
    expect(() => peerForwardTarget("http://127.0.0.1:1234", path, "GET")).toThrow();
  }
  expect(() => peerForwardTarget("https://evil.test", "/mcp", "POST")).toThrow();
  expect(() => peerForwardTarget("http://127.0.0.1:1234", "/oauth/mcp/token", "GET")).toThrow();
  expect(
    peerForwardTarget("http://127.0.0.1:1234", "/api/links/thread/item?thread=abc&item=123", "GET")
      .pathname,
  ).toBe("/api/links/thread/item");
  expect(
    peerForwardHeaders({
      Origin: "https://evil.test",
      Cookie: "secret",
      Host: "evil.test",
      Connection: "X-Secret",
      "X-Secret": "secret",
      "X-Forwarded-Host": "evil.test",
      "X-Kode-Connect-Tunnel-User": "secret",
      Forwarded: "for=evil",
      authorization: "Bearer peer-token",
      "T3-Mode-Limit": "auto/plan",
    }),
  ).toEqual({ authorization: "Bearer peer-token", "T3-Mode-Limit": "auto/plan" });
});

it("does not follow redirects or forward browser and proxy credentials, and aborts SSE on cancellation", async () => {
  const headers = Promise.withResolvers<import("node:http").IncomingHttpHeaders>();
  const subscribed = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let redirected = false;
  const server = NodeHttp.createServer((req, res) => {
    if (req.url === "/mcp") {
      headers.resolve(req.headers);
      res.writeHead(302, { location: "/stolen", "set-cookie": "private=secret" });
      res.end();
    } else if (req.url?.startsWith("/api/links/thread/stream")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": heartbeat\n\n");
      res.on("close", () => cancelled.resolve());
      subscribed.resolve();
    } else {
      redirected = true;
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("TCP address required");
  const completed = Promise.withResolvers<void>();
  const frames: ReversePeerResponse[] = [];
  const forwarder = new PeerForwarder(
    `http://127.0.0.1:${address.port}`,
    (frame) => {
      frames.push(frame);
      if (frame.type === "res_end") completed.resolve();
    },
    () => {
      throw new Error("Unexpected disconnect");
    },
  );
  try {
    forwarder.receive({
      type: "req_start",
      streamId: 1,
      method: "POST",
      pathAndQuery: "/mcp",
      headers: {
        Origin: "https://evil.test",
        Cookie: "secret",
        "X-Forwarded-Host": "evil.test",
        authorization: "Bearer peer-token",
      },
    });
    forwarder.receive({ type: "req_end", streamId: 1 });
    await completed.promise;
    expect(await headers.promise).toMatchObject({
      host: `127.0.0.1:${address.port}`,
      authorization: "Bearer peer-token",
    });
    expect((await headers.promise).origin).toBeUndefined();
    expect((await headers.promise).cookie).toBeUndefined();
    expect((await headers.promise)["x-forwarded-host"]).toBeUndefined();
    expect(frames[0]).toMatchObject({ type: "res_start", status: 302 });
    expect(frames[0]).not.toHaveProperty("headers.set-cookie");
    expect(redirected).toBe(false);
    forwarder.receive({
      type: "req_start",
      streamId: 2,
      method: "GET",
      pathAndQuery: "/api/links/thread/stream?thread=test",
      headers: {},
    });
    forwarder.receive({ type: "req_end", streamId: 2 });
    await subscribed.promise;
    forwarder.receive({ type: "req_cancel", streamId: 2 });
    await cancelled.promise;
  } finally {
    forwarder.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it("rejects excess concurrent streams without closing the channel", () => {
  const frames: ReversePeerResponse[] = [];
  let failed = 0;
  const forwarder = new PeerForwarder(
    "http://127.0.0.1:1234",
    (frame) => frames.push(frame),
    () => {
      failed++;
    },
  );
  try {
    for (let streamId = 1; streamId <= REVERSE_PEER_MAX_STREAMS; streamId++) {
      forwarder.receive({
        type: "req_start",
        streamId,
        method: "GET",
        pathAndQuery: "/.well-known/t3/environment",
        headers: {},
      });
    }
    const overflowId = REVERSE_PEER_MAX_STREAMS + 1;
    forwarder.receive({
      type: "req_start",
      streamId: overflowId,
      method: "GET",
      pathAndQuery: "/.well-known/t3/environment",
      headers: {},
    });
    forwarder.receive({ type: "req_end", streamId: overflowId });
    expect(failed).toBe(0);
    expect(frames).toEqual([{ type: "res_error", streamId: overflowId, code: "unavailable" }]);
  } finally {
    forwarder.close();
  }
});
