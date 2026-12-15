import * as Effect from "effect/Effect";
import {
  type KodeSessionDocument,
  type ConnectCatalogStore,
  setOfficialConnectEnabled,
} from "./catalogStore.ts";

// One atomic document prevents competing registrations for the same environment. Each
// provider only receives its own fields, including on retries after a concurrent write.
export function officialSettings(store: ConnectCatalogStore["Service"]) {
  return {
    enabled: store.read.pipe(Effect.map((document) => document.official.enabled)),
    reconnect: store.read.pipe(Effect.map((document) => document.reconnectT3EnvironmentIds)),
    setEnabled: (enabled: boolean) =>
      store.update((document) => setOfficialConnectEnabled(document, enabled)).pipe(Effect.asVoid),
    externalChanges: store.externalChanges,
  };
}

function sessionFields({
  instances,
  selections,
  pendingLogins,
}: KodeSessionDocument): KodeSessionDocument {
  return { instances, selections, ...(pendingLogins === undefined ? {} : { pendingLogins }) };
}

export function kodeSessionStore(store: ConnectCatalogStore["Service"]) {
  return {
    read: store.read.pipe(Effect.map(sessionFields)),
    externalChanges: store.externalChanges,
    update: (transform: (sessions: KodeSessionDocument) => KodeSessionDocument) =>
      store
        .update((document) => {
          const current = sessionFields(document);
          const next = transform(current);
          if (next === current) return document;
          const { pendingLogins: _previous, ...rest } = document;
          return { ...rest, ...sessionFields(next) };
        })
        .pipe(Effect.map(sessionFields)),
  };
}
