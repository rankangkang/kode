import * as Schema from "effect/Schema";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const REVERSE_PEER_PATH = "/api/peer-link/reverse-tunnel";
export const REVERSE_PEER_ORIGIN = "https://reverse-peer.invalid";
export const REVERSE_PEER_MAX_FRAME_BYTES = 256 * 1024;
export const REVERSE_PEER_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
export const REVERSE_PEER_MAX_STREAMS = 64;
export const REVERSE_PEER_CHUNK_BYTES = 48 * 1024;
export const REVERSE_PEER_HEARTBEAT_INTERVAL_MS = 20_000;
export const REVERSE_PEER_IDLE_TIMEOUT_MS = 60_000;

const stream = {
  streamId: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
};
const headers = Schema.Record(Schema.String, Schema.String);
export const ReversePeerRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("req_start"),
    ...stream,
    method: Schema.Literals(["GET", "POST", "DELETE"]),
    pathAndQuery: Schema.String,
    headers,
  }),
  Schema.Struct({ type: Schema.Literal("req_chunk"), ...stream, data: Schema.String }),
  Schema.Struct({ type: Schema.Literal("req_end"), ...stream }),
  Schema.Struct({ type: Schema.Literal("req_cancel"), ...stream }),
  Schema.Struct({ type: Schema.Literal("ping") }),
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({ type: Schema.Literal("forgotten") }),
]);
export type ReversePeerRequest = typeof ReversePeerRequest.Type;
export const ReversePeerResponse = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("res_start"),
    ...stream,
    status: Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 599 })),
    headers,
  }),
  Schema.Struct({ type: Schema.Literal("res_chunk"), ...stream, data: Schema.String }),
  Schema.Struct({ type: Schema.Literal("res_end"), ...stream }),
  Schema.Struct({
    type: Schema.Literal("res_error"),
    ...stream,
    code: Schema.Literals(["refused", "unavailable"]),
  }),
  Schema.Struct({ type: Schema.Literal("pong") }),
]);
export type ReversePeerResponse = typeof ReversePeerResponse.Type;

export const DesktopPeerBridgeGrant = Schema.Struct({
  remoteEnvironmentId: EnvironmentId,
  localEnvironmentId: EnvironmentId,
  label: Schema.String,
});
export type DesktopPeerBridgeGrant = typeof DesktopPeerBridgeGrant.Type;
export const DesktopPeerBridgeState = Schema.Struct({
  ...DesktopPeerBridgeGrant.fields,
  connected: Schema.Boolean,
  connecting: Schema.optionalKey(Schema.Boolean),
});
export type DesktopPeerBridgeState = typeof DesktopPeerBridgeState.Type;
export const DesktopPeerBridgeInput = Schema.Union([
  Schema.Struct({ type: Schema.Literal("allow"), ...DesktopPeerBridgeGrant.fields }),
  Schema.Struct({
    type: Schema.Literal("disable"),
    remoteEnvironmentId: EnvironmentId,
    localEnvironmentId: Schema.optionalKey(EnvironmentId),
  }),
  Schema.Struct({
    type: Schema.Literal("connect"),
    remoteEnvironmentId: EnvironmentId,
    url: TrimmedNonEmptyString,
  }),
]);
export type DesktopPeerBridgeInput = typeof DesktopPeerBridgeInput.Type;
