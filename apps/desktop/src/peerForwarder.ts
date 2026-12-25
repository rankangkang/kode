// oxlint-disable effecttsgo/global-fetch -- Native socket adapter propagates AbortSignal directly to the managed loopback backend.
import {
  REVERSE_PEER_CHUNK_BYTES,
  REVERSE_PEER_MAX_BUFFER_BYTES,
  REVERSE_PEER_MAX_STREAMS,
  type ReversePeerRequest,
  type ReversePeerResponse,
} from "@t3tools/contracts/reversePeer";

const methods: Readonly<Record<string, readonly string[]>> = {
  "/.well-known/t3/environment": ["GET"],
  "/oauth/mcp/register": ["POST"],
  "/oauth/mcp/decision": ["POST"],
  "/oauth/mcp/token": ["POST"],
  "/oauth/mcp/revoke": ["POST"],
  "/mcp": ["GET", "POST", "DELETE"],
  "/api/links/thread/stream": ["GET"],
  "/api/links/thread/history": ["GET"],
  "/api/links/thread/item": ["GET"],
};
const forbiddenHeaders = new Set([
  "host",
  "origin",
  "cookie",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
]);
export function peerForwardTarget(localOrigin: string, pathAndQuery: string, method: string) {
  const origin = new URL(localOrigin);
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname))
    throw new Error("Local backend required");
  const rawPath = pathAndQuery.split("?", 1)[0]!;
  // URL normalizes dot segments, so reject them before parsing the route.
  if (
    !rawPath.startsWith("/") ||
    rawPath.startsWith("//") ||
    /[%\\#]/.test(rawPath) ||
    rawPath.split("/").some((segment) => segment === "." || segment === "..")
  )
    throw new Error("Peer route refused");
  const url = new URL(pathAndQuery, origin);
  if (
    url.origin !== origin.origin ||
    url.username ||
    url.password ||
    url.hash ||
    !methods[url.pathname]?.includes(method)
  )
    throw new Error("Peer route refused");
  return url;
}
export function peerForwardHeaders(input: Readonly<Record<string, string>>) {
  const connection = new Set(
    (Object.entries(input).find(([name]) => name.toLowerCase() === "connection")?.[1] ?? "")
      .toLowerCase()
      .split(",")
      .map((part) => part.trim()),
  );
  return Object.fromEntries(
    Object.entries(input).filter(([name]) => {
      const lower = name.toLowerCase();
      return (
        !forbiddenHeaders.has(lower) &&
        !connection.has(lower) &&
        !lower.startsWith("x-forwarded-") &&
        !lower.startsWith("x-kode-connect-tunnel-") &&
        lower !== "forwarded"
      );
    }),
  );
}

interface RequestState {
  readonly start: Extract<ReversePeerRequest, { type: "req_start" }>;
  readonly controller: AbortController;
  readonly chunks: Uint8Array[];
  bytes: number;
  running: boolean;
}

/** Only the managed backend can receive these requests; its OAuth remains authoritative. */
export class PeerForwarder {
  private readonly requests = new Map<number, RequestState>();
  private readonly rejectedStreams = new Set<number>();
  private bufferedBytes = 0;
  private readonly localOrigin: string;
  private readonly send: (frame: ReversePeerResponse) => void;
  private readonly fail: () => void;
  constructor(localOrigin: string, send: (frame: ReversePeerResponse) => void, fail: () => void) {
    this.localOrigin = localOrigin;
    this.send = send;
    this.fail = fail;
  }

  receive(frame: ReversePeerRequest) {
    if (frame.type === "ping") {
      this.send({ type: "pong" });
      return;
    }
    if (frame.type === "ready" || frame.type === "forgotten") return;
    if (frame.type === "req_cancel") {
      this.rejectedStreams.delete(frame.streamId);
      const request = this.requests.get(frame.streamId);
      if (request) {
        request.controller.abort();
        this.bufferedBytes -= request.bytes;
        this.requests.delete(frame.streamId);
      }
      return;
    }
    try {
      if (frame.type === "req_start") {
        if (this.requests.has(frame.streamId) || this.rejectedStreams.has(frame.streamId))
          throw new Error("Duplicate peer stream");
        peerForwardTarget(this.localOrigin, frame.pathAndQuery, frame.method);
        if (this.requests.size >= REVERSE_PEER_MAX_STREAMS) {
          this.rejectedStreams.add(frame.streamId);
          this.send({ type: "res_error", streamId: frame.streamId, code: "unavailable" });
          return;
        }
        this.requests.set(frame.streamId, {
          start: frame,
          controller: new AbortController(),
          chunks: [],
          bytes: 0,
          running: false,
        });
        return;
      }
      if (this.rejectedStreams.has(frame.streamId)) {
        if (frame.type === "req_end") this.rejectedStreams.delete(frame.streamId);
        return;
      }
      const request = this.requests.get(frame.streamId);
      if (!request || request.running) throw new Error("Invalid peer stream");
      if (frame.type === "req_chunk") {
        if (request.start.method !== "POST") throw new Error("Request body refused");
        const bytes = Uint8Array.fromBase64(frame.data);
        this.bufferedBytes += bytes.byteLength;
        request.bytes += bytes.byteLength;
        if (this.bufferedBytes > REVERSE_PEER_MAX_BUFFER_BYTES)
          throw new Error("Peer buffer exceeded");
        request.chunks.push(bytes);
      } else {
        request.running = true;
        void this.forward(frame.streamId, request);
      }
    } catch {
      this.send({ type: "res_error", streamId: frame.streamId, code: "refused" });
      this.close();
      this.fail();
    }
  }

  private async forward(streamId: number, request: RequestState) {
    try {
      const url = peerForwardTarget(
        this.localOrigin,
        request.start.pathAndQuery,
        request.start.method,
      );
      const body = request.bytes === 0 ? undefined : new Uint8Array(request.bytes);
      let offset = 0;
      for (const chunk of request.chunks) {
        body?.set(chunk, offset);
        offset += chunk.byteLength;
      }
      request.chunks.length = 0;
      this.bufferedBytes -= request.bytes;
      request.bytes = 0;
      const response = await fetch(url, {
        method: request.start.method,
        headers: peerForwardHeaders(request.start.headers),
        ...(body === undefined ? {} : { body }),
        signal: request.controller.signal,
        redirect: "manual",
      });
      this.send({
        type: "res_start",
        streamId,
        status: response.status,
        headers: Object.fromEntries(
          [...response.headers].filter(
            ([name]) =>
              !forbiddenHeaders.has(name) && name !== "set-cookie" && name !== "content-encoding",
          ),
        ),
      });
      if (response.body) {
        const reader = response.body.getReader();
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            for (let offset = 0; offset < next.value.length; offset += REVERSE_PEER_CHUNK_BYTES) {
              this.send({
                type: "res_chunk",
                streamId,
                data: next.value.subarray(offset, offset + REVERSE_PEER_CHUNK_BYTES).toBase64(),
              });
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      }
      if (!request.controller.signal.aborted) this.send({ type: "res_end", streamId });
    } catch {
      if (!request.controller.signal.aborted)
        this.send({ type: "res_error", streamId, code: "unavailable" });
    } finally {
      if (this.requests.get(streamId) === request) this.requests.delete(streamId);
    }
  }

  close() {
    for (const request of this.requests.values()) request.controller.abort();
    this.requests.clear();
    this.rejectedStreams.clear();
    this.bufferedBytes = 0;
  }
}
