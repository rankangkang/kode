import { ConnectProofKeyId } from "@t3tools/client-runtime/platform";
import { DesktopConnectProofPublicJwk } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as SshOnboardingClaims from "../SshOnboardingClaims.ts";

export const getConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.connectionCatalog.get")(function* () {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    return Option.getOrNull(yield* store.get);
  }),
});

export const setConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Union([
    Schema.String,
    Schema.Struct({ catalog: Schema.String, sshTunnelClaim: Schema.String }),
  ]),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.connectionCatalog.set")(function* (input, event) {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    if (typeof input === "string") return yield* store.set(input);
    const renderer = event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
    return renderer === undefined
      ? false
      : yield* SshOnboardingClaims.save(renderer, input.sshTunnelClaim, store.set(input.catalog));
  }),
});

export const connectCatalogV2Mode = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CONNECT_CATALOG_V2_MODE_CHANNEL,
  payload: Schema.Void,
  result: Schema.Literals(["v2", "legacy"]),
  handler: () =>
    Effect.flatMap(
      DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
      (store) => store.storageMode,
    ),
});

export const readConnectCatalogV2 = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_CONNECT_CATALOG_V2_CHANNEL,
  payload: Schema.Void,
  result: Schema.Struct({ raw: Schema.NullOr(Schema.String), migrated: Schema.Boolean }),
  handler: () =>
    Effect.flatMap(
      DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
      (store) => store.readV2,
    ),
});

export const readLegacyConnectCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_LEGACY_CONNECT_CATALOG_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: () =>
    Effect.flatMap(
      DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
      (store) => store.readLegacyForV2,
    ),
});

export const compareAndSetConnectCatalogV2 = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CAS_CONNECT_CATALOG_V2_CHANNEL,
  payload: Schema.Struct({
    expected: Schema.NullOr(Schema.String),
    next: Schema.String,
    sshTunnelClaim: Schema.optionalKey(Schema.String),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.connectionCatalog.compareAndSetV2")(function* (input, event) {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    if (input.sshTunnelClaim === undefined)
      return yield* store.compareAndSetV2(input.expected, input.next);
    const claim = input.sshTunnelClaim;
    const renderer = event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
    return yield* store.compareAndSetV2(input.expected, input.next, (write) =>
      renderer === undefined
        ? Effect.succeed(false)
        : SshOnboardingClaims.save(renderer, claim, write),
    );
  }),
});

export const markConnectCatalogMigrated = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.MARK_CONNECT_CATALOG_V2_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () =>
    Effect.flatMap(
      DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
      (store) => store.markMigratedV2,
    ),
});

export const createConnectProofKey = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CREATE_CONNECT_PROOF_KEY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Struct({ keyId: ConnectProofKeyId, publicJwk: DesktopConnectProofPublicJwk }),
  handler: () =>
    Effect.flatMap(
      DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
      (store) => store.createConnectKey,
    ),
});

export const loadConnectProofKey = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOAD_CONNECT_PROOF_KEY_CHANNEL,
  payload: ConnectProofKeyId,
  result: Schema.NullOr(DesktopConnectProofPublicJwk),
  handler: (keyId) =>
    Effect.flatMap(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, (store) =>
      store.loadConnectKey(keyId),
    ),
});

export const signConnectProof = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SIGN_CONNECT_PROOF_CHANNEL,
  payload: Schema.Struct({ keyId: ConnectProofKeyId, input: Schema.Uint8Array }),
  result: Schema.Uint8Array,
  handler: ({ keyId, input }) =>
    Effect.flatMap(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, (store) =>
      store.signConnectProof(keyId, input),
    ),
});

export const removeConnectProofKey = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REMOVE_CONNECT_PROOF_KEY_CHANNEL,
  payload: ConnectProofKeyId,
  result: Schema.Void,
  handler: (keyId) =>
    Effect.flatMap(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, (store) =>
      store.removeConnectKey(keyId),
    ),
});
