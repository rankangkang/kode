import { KodeConnectCaPem, KodeConnectLinkState } from "@t3tools/contracts/kode-connect";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const BINDINGS_SECRET = "kode-connect-bindings-v1";
export const KODE_CONNECT_REPLAY_MARKER_PREFIX = "kode-connect-command-";

const StoredBinding = Schema.Struct({
  ...KodeConnectLinkState.fields,
  transactionId: Schema.String,
  challengeId: Schema.String,
  challengeExpiresAt: Schema.Number,
  hostTunnelCaPem: Schema.optionalKey(KodeConnectCaPem),
  hostTunnelCaVersion: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});
export type StoredBinding = typeof StoredBinding.Type;
const BindingsJson = Schema.fromJsonString(Schema.Array(StoredBinding));
const decodeBindings = Schema.decodeEffect(BindingsJson);
const encodeBindings = Schema.encodeEffect(BindingsJson);

export const readKodeConnectBindings = Effect.fn("KodeConnectBindings.read")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const stored = yield* secrets.get(BINDINGS_SECRET);
  if (Option.isNone(stored)) return [] as ReadonlyArray<StoredBinding>;
  return yield* decodeBindings(new TextDecoder().decode(stored.value)).pipe(
    Effect.mapError(
      (cause) => new ServerSecretStore.SecretStoreDecodeError({ resource: BINDINGS_SECRET, cause }),
    ),
  );
});

export const writeKodeConnectBindings = Effect.fn("KodeConnectBindings.write")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
  bindings: ReadonlyArray<StoredBinding>,
) {
  const json = yield* encodeBindings(bindings).pipe(
    Effect.mapError(
      (cause) => new ServerSecretStore.SecretStoreEncodeError({ resource: BINDINGS_SECRET, cause }),
    ),
  );
  yield* secrets.set(BINDINGS_SECRET, new TextEncoder().encode(json));
});

export const hasLiveKodeConnectBinding = (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) =>
  readKodeConnectBindings(secrets).pipe(
    Effect.map((bindings) => bindings.some((record) => record.state !== "revoked")),
  );
