import { DesktopPeerBridgeInput, DesktopPeerBridgeState } from "@t3tools/contracts/reversePeer";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as PeerBridge from "../../PeerBridge.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

export const list = DesktopIpc.makeIpcMethod({
  channel: Channels.PEER_BRIDGE_LIST_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopPeerBridgeState),
  handler: Effect.fn("desktop.ipc.peerBridge.list")(function* () {
    return yield* (yield* PeerBridge.PeerBridge).list;
  }),
});
export const update = DesktopIpc.makeIpcMethod({
  channel: Channels.PEER_BRIDGE_UPDATE_CHANNEL,
  payload: DesktopPeerBridgeInput,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.peerBridge.update")(function* (input) {
    yield* (yield* PeerBridge.PeerBridge).update(input);
  }),
});
