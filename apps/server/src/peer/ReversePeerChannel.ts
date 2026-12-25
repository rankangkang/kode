import {
  REVERSE_PEER_CHUNK_BYTES,
  REVERSE_PEER_MAX_BUFFER_BYTES,
  REVERSE_PEER_MAX_STREAMS,
  type ReversePeerRequest,
  type ReversePeerResponse,
} from "@t3tools/contracts/reversePeer";

interface Pending {
  readonly resolve: (response: Response) => void;
  readonly reject: (error: Error) => void;
  readonly body: ReadableStreamDefaultController<Uint8Array>;
  readonly cleanup: () => void;
  started: boolean;
}

/** Adapts the socket callbacks to fetch without opening a TCP listener. */
export class ReversePeerChannel {
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private closed = false;
  private readonly send: (frame: ReversePeerRequest) => void;
  private readonly disconnect: () => void;
  constructor(send: (frame: ReversePeerRequest) => void, disconnect: () => void) {
    this.send = send;
    this.disconnect = disconnect;
  }

  request(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string>>,
    body: Uint8Array | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      if (this.closed || signal.aborted) {
        reject(new Error("Reverse peer transport unavailable"));
        return;
      }
      if (
        this.pending.size >= REVERSE_PEER_MAX_STREAMS ||
        (body?.byteLength ?? 0) > REVERSE_PEER_MAX_BUFFER_BYTES
      ) {
        reject(new Error("Reverse peer request limit exceeded"));
        return;
      }
      if (method !== "GET" && method !== "POST" && method !== "DELETE") {
        reject(new Error("Reverse peer method refused"));
        return;
      }
      const streamId = (this.nextId = (this.nextId % 2147483647) + 1);
      const cancel = () => {
        const pending = this.pending.get(streamId);
        if (!pending) return;
        this.pending.delete(streamId);
        pending.cleanup();
        pending.reject(new Error("Reverse peer request cancelled"));
        pending.body.error(new Error("Reverse peer request cancelled"));
        try {
          this.send({ type: "req_cancel", streamId });
        } catch {
          this.fail();
        }
      };
      const responseBody = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            this.pending.set(streamId, {
              resolve: (response) =>
                resolve(
                  new Response(
                    response.status === 204 || response.status === 205 || response.status === 304
                      ? null
                      : responseBody,
                    { status: response.status, headers: response.headers },
                  ),
                ),
              reject,
              body: controller,
              started: false,
              cleanup: () => signal.removeEventListener("abort", cancel),
            });
          },
          cancel,
        },
        { highWaterMark: 0, size: (chunk) => chunk.byteLength },
      );
      signal.addEventListener("abort", cancel, { once: true });
      try {
        this.send({
          type: "req_start",
          streamId,
          method,
          pathAndQuery: `${url.pathname}${url.search}`,
          // Effect Headers redacts credentials in toJSON; the wire carries their raw values.
          headers: { ...headers },
        });
        if (body)
          for (let offset = 0; offset < body.length; offset += REVERSE_PEER_CHUNK_BYTES) {
            this.send({
              type: "req_chunk",
              streamId,
              data: body.subarray(offset, offset + REVERSE_PEER_CHUNK_BYTES).toBase64(),
            });
          }
        this.send({ type: "req_end", streamId });
      } catch {
        this.fail();
      }
    });
  }

  receive(frame: ReversePeerResponse) {
    if (frame.type === "pong") return;
    const pending = this.pending.get(frame.streamId);
    if (!pending) return;
    try {
      switch (frame.type) {
        case "res_start":
          if (pending.started) throw new Error("Duplicate response headers");
          pending.started = true;
          pending.resolve(new Response(null, { status: frame.status, headers: frame.headers }));
          break;
        case "res_chunk": {
          if (!pending.started) throw new Error("Missing response headers");
          const bytes = Uint8Array.fromBase64(frame.data);
          const buffered = [...this.pending.values()].reduce(
            (sum, item) => sum + Math.max(0, -(item.body.desiredSize ?? 0)),
            0,
          );
          if (buffered + bytes.byteLength > REVERSE_PEER_MAX_BUFFER_BYTES)
            throw new Error("Reverse peer buffer exceeded");
          pending.body.enqueue(bytes);
          break;
        }
        case "res_end":
          if (!pending.started) throw new Error("Missing response headers");
          this.pending.delete(frame.streamId);
          pending.cleanup();
          pending.body.close();
          break;
        case "res_error":
          this.pending.delete(frame.streamId);
          pending.cleanup();
          pending.reject(new Error("Reverse peer request refused"));
          pending.body.error(new Error("Reverse peer request refused"));
          break;
      }
    } catch {
      this.fail();
    }
  }

  private fail() {
    this.close();
    this.disconnect();
  }

  close() {
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(new Error("Reverse peer disconnected"));
      pending.body.error(new Error("Reverse peer disconnected"));
    }
    this.pending.clear();
  }
}
