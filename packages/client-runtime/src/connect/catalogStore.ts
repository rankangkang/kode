import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KodeConnectDiscovery,
  KodeConnectEndpoint,
  KodeConnectOwner,
  selectKodeConnectVersion,
} from "@t3tools/contracts/kode-connect";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ConnectionTransientError } from "../connection/model.ts";
import { credentialConnectionId } from "../connection/routes.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  setRoutesInCatalog,
} from "../platform/storageDocument.ts";
import { KodeConnectSource } from "./source.ts";

export const ConnectProofKeyId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u),
);
export const ConnectPlatform = Schema.Literals(["cli", "web", "desktop", "mobile"]);
export type ConnectPlatform = typeof ConnectPlatform.Type;

export const StoredConnectOAuthProfile = Schema.Struct({
  tokenEndpoint: Schema.String,
  revocationEndpoint: Schema.optionalKey(Schema.String),
});
export type StoredConnectOAuthProfile = typeof StoredConnectOAuthProfile.Type;

export const StoredConnectAccount = Schema.Struct({
  ...KodeConnectOwner.fields,
  keyId: ConnectProofKeyId,
  loginId: Schema.optionalKey(ConnectProofKeyId),
  proofKeyThumbprint: Schema.String,
  oauth: StoredConnectOAuthProfile,
  refreshToken: Schema.String.check(Schema.isMinLength(1)),
  refreshClaim: Schema.optionalKey(Schema.Struct({ id: Schema.String, until: Schema.Number })),
});
export type StoredConnectAccount = typeof StoredConnectAccount.Type;

export const StoredConnectReauthAccount = Schema.Struct({
  ...KodeConnectOwner.fields,
  keyId: ConnectProofKeyId,
  proofKeyThumbprint: Schema.String,
});
export type StoredConnectReauthAccount = typeof StoredConnectReauthAccount.Type;

export const StoredConnectInstance = Schema.Struct({
  instanceId: Schema.String.check(Schema.isMinLength(1)),
  name: Schema.String.check(Schema.isMinLength(1)),
  discovery: KodeConnectDiscovery,
  platform: ConnectPlatform,
  enabled: Schema.Boolean,
  account: Schema.optionalKey(StoredConnectAccount),
  reauthAccount: Schema.optionalKey(StoredConnectReauthAccount),
  rememberedKeyId: Schema.optionalKey(ConnectProofKeyId),
});
export type StoredConnectInstance = typeof StoredConnectInstance.Type;

export const StoredConnectSelection = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  source: KodeConnectSource,
  endpoint: KodeConnectEndpoint,
  enabled: Schema.Boolean,
});
export type StoredConnectSelection = typeof StoredConnectSelection.Type;

export const PendingConnectLogin = Schema.Struct({
  instanceId: Schema.String,
  ownerId: Schema.String,
  state: Schema.String,
  keyId: ConnectProofKeyId,
  verifier: Schema.String,
  redirectUri: Schema.String,
  profile: StoredConnectOAuthProfile,
  expiresAt: Schema.Number,
  claim: Schema.optionalKey(Schema.String),
});
export type PendingConnectLogin = typeof PendingConnectLogin.Type;

export const ConnectCatalogDocument = Schema.Struct({
  schemaVersion: Schema.Literal(3),
  connections: ConnectionCatalogDocument,
  official: Schema.Struct({ serviceId: Schema.NullOr(Schema.String), enabled: Schema.Boolean }),
  reconnectT3EnvironmentIds: Schema.Array(EnvironmentId),
  instances: Schema.Array(StoredConnectInstance),
  pendingLogins: Schema.optionalKey(Schema.Array(PendingConnectLogin)),
  selections: Schema.Array(StoredConnectSelection),
  hostPins: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, hostKeyId: Schema.String })),
  isolatedEnvironmentIds: Schema.Array(EnvironmentId),
});
export type ConnectCatalogDocument = typeof ConnectCatalogDocument.Type;

const ConnectCatalogDocumentV2 = Schema.Struct({
  ...ConnectCatalogDocument.fields,
  schemaVersion: Schema.Literal(2),
});

const codec = Schema.fromJsonString(ConnectCatalogDocument);
const storedCodec = Schema.fromJsonString(
  Schema.Union([ConnectCatalogDocument, ConnectCatalogDocumentV2]),
);
const legacyCodec = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeStoredCatalog = Schema.decodeEffect(storedCodec);
const encodeCatalog = Schema.encodeEffect(codec);
const decodeLegacy = Schema.decodeEffect(legacyCodec);

const unique = <A>(values: ReadonlyArray<A>) => new Set(values).size === values.length;

export function catalogStorageError(detail: string) {
  return new ConnectionTransientError({ reason: "remote-unavailable", detail });
}

export function ownsConnectSource(instance: StoredConnectInstance, source: KodeConnectSource) {
  const owner = instance.account ?? instance.reauthAccount;
  return (
    instance.instanceId === source.instanceId &&
    instance.enabled &&
    instance.discovery.serviceId === source.serviceId &&
    instance.discovery.signingIdentity.keyId === source.serviceKeyId &&
    owner?.issuer === source.issuer &&
    owner.subject === source.subject &&
    owner.proofKeyThumbprint === source.proofKeyThumbprint
  );
}

const ownedKeyIds = (instance: StoredConnectInstance) => [
  ...(instance.account ? [instance.account.keyId] : []),
  ...(instance.reauthAccount ? [instance.reauthAccount.keyId] : []),
  ...(instance.rememberedKeyId ? [instance.rememberedKeyId] : []),
];

function validDocument(document: ConnectCatalogDocument): boolean {
  const { instances, selections, hostPins, connections } = document;
  const pending = document.pendingLogins ?? [];
  return (
    unique(instances.map((value) => value.instanceId)) &&
    unique(pending.map((value) => value.instanceId)) &&
    unique(pending.map((value) => value.state)) &&
    unique(instances.flatMap(ownedKeyIds)) &&
    unique(pending.map((value) => value.keyId)) &&
    pending.every((login) =>
      instances.every((instance) =>
        instance.instanceId === login.instanceId
          ? instance.account?.keyId !== login.keyId
          : !ownedKeyIds(instance).includes(login.keyId),
      ),
    ) &&
    pending.every((login) =>
      instances.some((instance) => instance.instanceId === login.instanceId && instance.enabled),
    ) &&
    unique(
      instances.flatMap((value) => {
        const owner = value.account ?? value.reauthAccount;
        return owner ? [owner.proofKeyThumbprint] : [];
      }),
    ) &&
    instances.every((instance) => {
      const version = selectKodeConnectVersion(
        instance.discovery,
        instance.discovery.serviceId,
        instance.platform,
      );
      const owners =
        (instance.account ? 1 : 0) +
        (instance.reauthAccount ? 1 : 0) +
        (instance.rememberedKeyId ? 1 : 0);
      return (
        instance.instanceId !== "t3" &&
        version !== undefined &&
        owners <= 1 &&
        (!instance.account ||
          (instance.enabled && instance.account.issuer === version.authentication.issuer)) &&
        (!instance.reauthAccount ||
          (instance.enabled && instance.reauthAccount.issuer === version.authentication.issuer)) &&
        (!instance.rememberedKeyId || instance.enabled)
      );
    }) &&
    unique(hostPins.map((value) => value.environmentId)) &&
    unique(selections.map((value) => value.environmentId)) &&
    selections.every(
      (selection) =>
        instances.some((instance) => ownsConnectSource(instance, selection.source)) &&
        hostPins.some(
          (pin) =>
            pin.environmentId === selection.environmentId &&
            pin.hostKeyId === selection.source.hostKeyId,
        ) &&
        !connections.targets.some((target) => target.environmentId === selection.environmentId),
    )
  );
}

export const decodeConnectCatalog = (raw: string) =>
  decodeStoredCatalog(raw).pipe(
    Effect.map((document): ConnectCatalogDocument =>
      document.schemaVersion === 2 ? { ...document, schemaVersion: 3 } : document,
    ),
    Effect.mapError(() =>
      catalogStorageError(
        "The saved Connect catalog is invalid or from an unsupported version. It has not been changed.",
      ),
    ),
    Effect.filterOrFail(validDocument, () =>
      catalogStorageError(
        "The saved Connect catalog has invalid source ownership. It has not been changed.",
      ),
    ),
  );

const encodeConnectCatalog = (document: ConnectCatalogDocument) =>
  Effect.suspend(() =>
    validDocument(document)
      ? encodeCatalog(document).pipe(
          Effect.mapError(() => catalogStorageError("Could not encode the Connect catalog.")),
        )
      : Effect.fail(
          catalogStorageError("Could not save the Connect catalog: invalid source ownership."),
        ),
  );

const decodeLegacyConnectCatalog = (raw: string | null) =>
  raw === null
    ? Effect.succeed(EMPTY_CONNECTION_CATALOG_DOCUMENT)
    : decodeLegacy(raw).pipe(
        Effect.mapError(() =>
          catalogStorageError(
            "The old connection catalog could not be read. It has not been changed.",
          ),
        ),
      );

function authorizationKey(
  target: ConnectionCatalogDocument["targets"][number],
  catalog: ConnectionCatalogDocument,
) {
  if (target._tag === "RelayConnectionTarget") return "t3";
  const profile = catalog.profiles.find((value) => value.connectionId === target.connectionId);
  return profile?._tag === "BearerConnectionProfile" && profile.authorization === "t3-connect"
    ? "t3"
    : credentialConnectionId(target.connectionId);
}

function selectedSources(catalog: ConnectionCatalogDocument) {
  const selected = new Map<EnvironmentId, string>();
  for (const target of catalog.targets)
    if (!selected.has(target.environmentId))
      selected.set(target.environmentId, authorizationKey(target, catalog));
  return selected;
}

// A legacy relay route has no service id. Only a token carrying a confirmed relay origin
// supplies that missing provenance; the old installation key/account is checked again on use.
function confirmedOfficialConnections(
  catalog: ConnectionCatalogDocument,
  relayUrl: string | null,
  retainProven: boolean,
) {
  const proven = catalog.remoteDpopTokens.filter(
    (token) =>
      retainProven &&
      relayUrl !== null &&
      token.relayUrl === relayUrl &&
      !!token.accountId &&
      !!token.dpopThumbprint &&
      catalog.targets.some(
        (target) =>
          target.environmentId === token.environmentId && target._tag === "RelayConnectionTarget",
      ),
  );
  const ids = new Set(proven.map((token) => token.environmentId));
  const t3Ids = new Set(
    catalog.targets
      .filter((target) => authorizationKey(target, catalog) === "t3")
      .map((target) => target.environmentId),
  );
  const reconnect = [...t3Ids].filter((id) => !ids.has(id));
  const selected = selectedSources(catalog);
  let connections = { ...catalog, remoteDpopTokens: proven } as ConnectionCatalogDocument;
  for (const id of reconnect) {
    connections = setRoutesInCatalog(
      connections,
      id,
      connections.targets.filter(
        (target) => target.environmentId === id && authorizationKey(target, catalog) !== "t3",
      ),
    );
    if (
      selected.get(id) === "t3" &&
      connections.targets.some((target) => target.environmentId === id)
    ) {
      connections = {
        ...connections,
        disabledEnvironmentIds: [...new Set([...connections.disabledEnvironmentIds, id])],
      };
    }
  }
  return {
    connections: {
      ...connections,
      disabledEnvironmentIds: connections.disabledEnvironmentIds.filter((id) =>
        connections.targets.some((target) => target.environmentId === id),
      ),
      // Routing trust and the previous projection only belong to the old authorization.
      ...(connections.githubRoutingPermissions === undefined
        ? {}
        : {
            githubRoutingPermissions: connections.githubRoutingPermissions.filter(
              (permission) => !t3Ids.has(permission.environmentId),
            ),
          }),
    },
    reconnect,
    t3Ids: [...t3Ids],
  };
}

function migrateConnectCatalog(
  legacy: ConnectionCatalogDocument,
  relayUrl: string | null,
): ConnectCatalogDocument {
  const { connections, reconnect, t3Ids } = confirmedOfficialConnections(legacy, relayUrl, true);
  return {
    schemaVersion: 3,
    connections,
    official: { serviceId: relayUrl, enabled: true },
    reconnectT3EnvironmentIds: reconnect,
    instances: [],
    selections: [],
    hostPins: [],
    isolatedEnvironmentIds: t3Ids,
  };
}

export function setOfficialConnectEnabled(
  document: ConnectCatalogDocument,
  enabled: boolean,
): ConnectCatalogDocument {
  if (enabled) return { ...document, official: { ...document.official, enabled } };
  const { connections, reconnect, t3Ids } = confirmedOfficialConnections(
    document.connections,
    document.official.serviceId,
    false,
  );
  return {
    ...document,
    connections,
    official: { ...document.official, enabled },
    reconnectT3EnvironmentIds: [...new Set([...document.reconnectT3EnvironmentIds, ...reconnect])],
    isolatedEnvironmentIds: [...new Set([...document.isolatedEnvironmentIds, ...t3Ids])],
  };
}

export function updateLegacyConnections(
  document: ConnectCatalogDocument,
  connections: ConnectionCatalogDocument,
): ConnectCatalogDocument {
  const old = selectedSources(document.connections);
  const next = selectedSources(connections);
  const explicitTargetKey = (
    target: ConnectionCatalogDocument["targets"][number],
    catalog: ConnectionCatalogDocument,
  ) => {
    if (authorizationKey(target, catalog) === "t3") return undefined;
    if (target._tag === "SshConnectionTarget") return `${target._tag}:${target.connectionId}`;
    if (target._tag === "BearerConnectionTarget") {
      const profile = catalog.profiles.find((value) => value.connectionId === target.connectionId);
      if (profile?._tag === "BearerConnectionProfile" && profile.learned === true) return undefined;
      return `${target._tag}:${target.connectionId}`;
    }
    return undefined;
  };
  const explicitTargets = (catalog: ConnectionCatalogDocument) => {
    const byEnvironment = new Map<EnvironmentId, Set<string>>();
    for (const target of catalog.targets) {
      const key = explicitTargetKey(target, catalog);
      if (key === undefined) continue;
      const keys = byEnvironment.get(target.environmentId) ?? new Set<string>();
      keys.add(key);
      byEnvironment.set(target.environmentId, keys);
    }
    return byEnvironment;
  };
  const previousExplicitTargets = explicitTargets(document.connections);
  const explicitEnvironmentIds = new Set<EnvironmentId>(
    connections.targets.flatMap((target) => {
      const key = explicitTargetKey(target, connections);
      return key !== undefined && !previousExplicitTargets.get(target.environmentId)?.has(key)
        ? [target.environmentId]
        : [];
    }),
  );
  const isolated = new Set(document.isolatedEnvironmentIds);
  for (const [id, source] of old) if (source !== next.get(id)) isolated.add(id);
  for (const target of connections.targets)
    if (authorizationKey(target, connections) === "t3") isolated.add(target.environmentId);
  const selections =
    explicitEnvironmentIds.size === 0
      ? document.selections
      : document.selections.filter((selection) => {
          if (!explicitEnvironmentIds.has(selection.environmentId)) return true;
          const instance = document.instances.find(
            (value) => value.instanceId === selection.source.instanceId,
          );
          return (
            instance?.reauthAccount === undefined || !ownsConnectSource(instance, selection.source)
          );
        });
  return {
    ...document,
    connections,
    selections,
    isolatedEnvironmentIds: [...isolated],
    reconnectT3EnvironmentIds: document.reconnectT3EnvironmentIds.filter(
      (id) =>
        !connections.targets.some(
          (target) => target.environmentId === id && target._tag === "RelayConnectionTarget",
        ),
    ),
  };
}

export type KodeSessionDocument = Pick<
  ConnectCatalogDocument,
  "instances" | "selections" | "pendingLogins"
>;

/** Retiring one account also retires its selected routes, but not their remembered host pins. */
export function replaceConnectInstance<T extends KodeSessionDocument>(
  document: T,
  instanceId: string,
  next: StoredConnectInstance | undefined,
): T {
  return {
    ...document,
    instances: [
      ...document.instances.filter((value) => value.instanceId !== instanceId),
      ...(next === undefined ? [] : [next]),
    ],
    ...(document.pendingLogins === undefined
      ? {}
      : {
          pendingLogins: document.pendingLogins.filter(
            (login) => login.instanceId !== instanceId || next?.enabled === true,
          ),
        }),
    selections: document.selections.filter(
      (value) =>
        value.source.instanceId !== instanceId ||
        (next !== undefined && ownsConnectSource(next, value.source)),
    ),
  };
}

export interface ConnectCatalogBackend {
  readonly read: Effect.Effect<
    { readonly raw: string | null; readonly migrated: boolean },
    ConnectionTransientError
  >;
  readonly compareAndSet: (
    expected: string | null,
    next: string,
    sshTunnelClaim?: string,
  ) => Effect.Effect<boolean, ConnectionTransientError>;
  readonly markMigrated: Effect.Effect<void, ConnectionTransientError>;
  readonly readLegacy: Effect.Effect<string | null, ConnectionTransientError>;
  readonly externalChanges?: Stream.Stream<void>;
}

export class ConnectCatalogStore extends Context.Service<
  ConnectCatalogStore,
  {
    readonly read: Effect.Effect<ConnectCatalogDocument, ConnectionTransientError>;
    readonly externalChanges: Stream.Stream<void>;
    readonly update: (
      transform: (document: ConnectCatalogDocument) => ConnectCatalogDocument,
      sshTunnelClaim?: string,
    ) => Effect.Effect<ConnectCatalogDocument, ConnectionTransientError>;
  }
>()("@t3tools/client-runtime/connect/catalogStore/ConnectCatalogStore") {}

export function makeConnectCatalogStore(
  backend: ConnectCatalogBackend,
  configuredRelayUrl: string | null,
) {
  const relayUrl = normalizeSecureRelayUrl(configuredRelayUrl ?? "");
  const contention = () =>
    catalogStorageError("The Connect catalog changed concurrently; retry the operation.");
  const load = Effect.fn("ConnectCatalogStore.load")(function* () {
    for (let attempt = 0; attempt < 16; attempt++) {
      const { raw, migrated } = yield* backend.read;
      if (raw === null) {
        if (migrated)
          return yield* catalogStorageError(
            "The migrated Connect catalog is missing. The old catalog will not be imported again.",
          );
        const legacy = yield* backend.readLegacy.pipe(Effect.flatMap(decodeLegacyConnectCatalog));
        const encoded = yield* encodeConnectCatalog(migrateConnectCatalog(legacy, relayUrl));
        yield* backend.compareAndSet(null, encoded);
        // Always read back the committed winner before marking migration complete.
        continue;
      }
      const document = yield* decodeConnectCatalog(raw);
      if (!migrated) yield* backend.markMigrated;
      if (document.official.serviceId !== relayUrl) {
        const { connections, reconnect, t3Ids } = confirmedOfficialConnections(
          document.connections,
          relayUrl,
          false,
        );
        const next = {
          ...document,
          connections,
          official: { ...document.official, serviceId: relayUrl },
          reconnectT3EnvironmentIds: [
            ...new Set([...document.reconnectT3EnvironmentIds, ...reconnect]),
          ],
          isolatedEnvironmentIds: [...new Set([...document.isolatedEnvironmentIds, ...t3Ids])],
        };
        yield* backend.compareAndSet(raw, yield* encodeConnectCatalog(next));
        continue;
      }
      return { raw, document };
    }
    return yield* contention();
  });
  const update = Effect.fn("ConnectCatalogStore.update")(function* (
    transform: (document: ConnectCatalogDocument) => ConnectCatalogDocument,
    sshTunnelClaim?: string,
  ) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const { raw, document } = yield* load();
      const next = transform(document);
      if (next === document) return document;
      const encoded = yield* encodeConnectCatalog(next);
      if (encoded === raw || (yield* backend.compareAndSet(raw, encoded, sshTunnelClaim)))
        return next;
    }
    return yield* contention();
  });
  return ConnectCatalogStore.of({
    read: load().pipe(Effect.map(({ document }) => document)),
    update,
    externalChanges: backend.externalChanges ?? Stream.never,
  });
}
