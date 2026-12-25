import { expect, it } from "@effect/vitest";
import {
  REVERSE_PEER_MAX_BUFFER_BYTES,
  REVERSE_PEER_MAX_STREAMS,
  type ReversePeerRequest,
} from "@t3tools/contracts/reversePeer";
import { ReversePeerChannel } from "./ReversePeerChannel.ts";

it("bounds concurrent streams without dropping healthy ones, fails all on disconnect, and forwards aborts", async () => {
  const frames: ReversePeerRequest[] = [];
  let disconnected = 0;
  const channel = new ReversePeerChannel(
    (frame) => frames.push(frame),
    () => disconnected++,
  );
  const url = new URL("https://reverse-peer.invalid/mcp");
  const abort = new AbortController();
  const cancelled = channel
    .request("GET", url, {}, undefined, abort.signal)
    .catch(() => "cancelled");
  abort.abort();
  expect(await cancelled).toBe("cancelled");
  expect(frames.at(-1)?.type).toBe("req_cancel");
  const pending = Array.from({ length: REVERSE_PEER_MAX_STREAMS }, () =>
    channel
      .request("GET", url, {}, undefined, new AbortController().signal)
      .catch(() => "disconnected"),
  );
  // Overflowing concurrent streams or single-request size rejects only the excess request.
  await expect(
    channel.request("GET", url, {}, undefined, new AbortController().signal),
  ).rejects.toThrow(/limit exceeded/);
  expect(disconnected).toBe(0);
  channel.close();
  expect(await Promise.all(pending)).toEqual(Array(REVERSE_PEER_MAX_STREAMS).fill("disconnected"));
});

it("bounds response queues even when a consumer never reads the body", async () => {
  let disconnected = false;
  const channel = new ReversePeerChannel(
    () => undefined,
    () => {
      disconnected = true;
    },
  );
  const response = channel.request(
    "GET",
    new URL("https://reverse-peer.invalid/mcp"),
    {},
    undefined,
    new AbortController().signal,
  );
  channel.receive({ type: "res_start", streamId: 1, status: 200, headers: {} });
  await response;
  const data = new Uint8Array(64 * 1024).toBase64();
  for (let bytes = 0; bytes <= REVERSE_PEER_MAX_BUFFER_BYTES; bytes += 64 * 1024)
    channel.receive({ type: "res_chunk", streamId: 1, data });
  expect(disconnected).toBe(true);
});
