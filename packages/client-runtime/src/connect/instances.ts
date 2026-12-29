import { connectDeviceVerificationCode } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KODE_CONNECT_CAPABILITIES,
  matchesKodeConnectBaseUrl,
  type KodeConnectBinding,
  type KodeConnectHostRegistration,
  type KodeConnectLinkChallenge,
  type KodeConnectProofEnvelope,
  type KodeConnectSession,
  type KodeConnectStatus,
} from "@t3tools/contracts/kode-connect";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import type {
  AuthorizedRemoteEnvironment,
  AuthorizedRemoteHttpEnvironment,
} from "../authorization/service.ts";
import * as Connectivity from "../connection/connectivity.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  KodeConnectConnectionTarget,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import { shouldRelistAccountAfterWakeup, ConnectionWakeups } from "../connection/wakeups.ts";
import { ClientPresentation } from "../platform/capabilities.ts";
import { createProof, type DpopProofKey } from "../relay/dpopProof.ts";
import {
  confirmKodeConnectTarget,
  discoverKodeConnect,
  KodeConnectClientError,
  makeKodeConnectClient,
  matchesKodeConnectService,
  type KodeConnectDirectoryEntry,
  type KodeConnectService,
} from "./kodeConnect.ts";

export interface KodeConnectLogin {
  readonly instanceId: string;
  readonly name: string;
  /** Discovery selected at the user-confirmed origin, before OAuth starts. */
  readonly service: KodeConnectService;
  readonly platform: keyof KodeConnectService["version"]["authentication"]["clientIds"];
  readonly key: DpopProofKey;
  /** Platform login/refresh transaction for this instance, not the official Clerk session. */
  readonly readAccessToken: Effect.Effect<string, ConnectionAttemptError>;
  readonly invalidateAccessToken?: (token: string) => Effect.Effect<void>;
  readonly endSession: Effect.Effect<void, ConnectionAttemptError>;
  readonly onAuthenticationExpired?: Effect.Effect<void>;
  readonly persistedLoginId?: string;
  readonly expectedAccount?: {
    readonly issuer: string;
    readonly subject: string;
    readonly proofKeyThumbprint: string;
  };
  readonly checkCurrent?: (
    target?: KodeConnectConnectionTarget,
  ) => Effect.Effect<boolean, ConnectionAttemptError>;
}

export interface ConnectDirectoryRecord {
  readonly target: KodeConnectConnectionTarget;
  readonly availability: "checking" | "online" | "offline" | "error";
  readonly error?: ConnectionAttemptError;
  readonly status?: typeof KodeConnectStatus.Type;
}

export interface KodeConnectInstanceState {
  readonly instanceId: string;
  readonly name: string;
  readonly serviceId: string;
  readonly enabled: boolean;
  readonly peerRelaySupported?: boolean;
  readonly account?: { readonly issuer: string; readonly subject: string };
  readonly scopes?: ReadonlyArray<string>;
  readonly generation?: string;
  readonly environments: ReadonlyMap<EnvironmentId, ConnectDirectoryRecord>;
  readonly listed: boolean;
  readonly refreshing: boolean;
  readonly error?: ConnectionAttemptError;
}

type Client = Effect.Success<ReturnType<typeof makeKodeConnectClient>>;
type Grant = Effect.Success<ReturnType<Client["grant"]>>;
type Exchange = Effect.Success<ReturnType<Grant["exchange"]>>;
interface Issued {
  readonly grant: Grant;
  readonly exchange: Exchange;
  readonly expiresAtEpochMs: number;
}
interface Instance {
  readonly login: KodeConnectLogin;
  readonly generation: string;
  readonly scope: Scope.Closeable;
  readonly refreshLock: Semaphore.Semaphore;
  readonly tokenLock: Semaphore.Semaphore;
  readonly deniedBindings: Set<string>;
  readonly grants: Map<EnvironmentId, { readonly grant: Grant; readonly issued?: Issued }>;
  readonly grantLocks: KeyedLock.KeyedLock<EnvironmentId>;
  account?: typeof KodeConnectSession.Type;
  accountInvalid?: boolean;
  starting: boolean;
  serviceConfirmed?: boolean;
  lastRefreshAt?: number;
  client?: { readonly accessToken: string; readonly value: Client };
  directory: ReadonlyMap<EnvironmentId, KodeConnectDirectoryEntry>;
}

const notCurrent = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "The Kode Connect authorization is no longer current.",
  });
const identityConflict = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The Kode Connect identity does not match the confirmed authorization.",
  });
const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);
const isClientError = Schema.is(KodeConnectClientError);
const same = (a: unknown, b: unknown) => Equal.equals(a, b);

function mapError(error: unknown): ConnectionAttemptError {
  if (isBlocked(error) || isTransient(error)) return error;
  if (isClientError(error)) {
    switch (error.code) {
      case "invalid_token":
      case "invalid_dpop_proof":
        return notCurrent();
      case "device_revoked":
      case "environment_access_denied":
      case "insufficient_scope":
      case "not_found":
      case "connect_disabled":
        return new ConnectionBlockedError({
          reason: "permission",
          detail: "Kode Connect access is no longer authorized.",
        });
      case "identity_conflict":
      case "invalid_response":
      case "unsupported_profile":
      case "invalid_request":
        return identityConflict();
      case "binding_conflict":
        return new ConnectionBlockedError({
          reason: "configuration",
          detail: "The Kode Connect binding changed. Refresh the host status and try again.",
        });
      default:
        return new ConnectionTransientError({
          reason: error.stage === "host" ? "endpoint-unavailable" : "relay-unavailable",
          detail:
            error.stage === "host"
              ? "The confirmed Kode host is unavailable."
              : "The Kode Connect service is unavailable.",
          hop: error.stage === "host" ? "server" : "relay",
        });
    }
  }
  return new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: "Could not complete Kode Connect authorization.",
  });
}

const approvalCode = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "EnvironmentConnectApprovalPendingError";
const rejectedCredential = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "EnvironmentAuthInvalidError";

const timestamp = (value: string) => DateTime.makeUnsafe(value).epochMilliseconds;
const sameAccount = (a: typeof KodeConnectSession.Type, b: typeof KodeConnectSession.Type) =>
  a.serviceId === b.serviceId &&
  a.issuer === b.issuer &&
  a.subject === b.subject &&
  a.clientKeyThumbprint === b.clientKeyThumbprint;

/** Owns control-plane sessions and grants. RPC sockets belong exclusively to EnvironmentRegistry. */
export const make = Effect.gen(function* () {
  const scope = yield* Scope.Scope;
  const ctx = yield* Effect.context<
    HttpClient.HttpClient | Digest.Digest | SecureRandom.SecureRandom
  >();
  const signature = yield* Effect.serviceOption(Signature.Signature);
  const random = yield* SecureRandom.SecureRandom;
  const presentation = yield* ClientPresentation;
  const connectivity = yield* Connectivity.Connectivity;
  const wakeups = yield* ConnectionWakeups;
  const instances = new Map<string, Instance>();
  const selections = new Map<EnvironmentId, KodeConnectConnectionTarget>();
  const authorities = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, string>>(new Map());
  const state = yield* SubscriptionRef.make<ReadonlyMap<string, KodeConnectInstanceState>>(
    new Map(),
  );
  const lifecycle = yield* KeyedLock.make<string>();
  // A single budget across all instances, not one per directory.
  const healthChecks = yield* Semaphore.make(4);

  const withCrypto = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      HttpClient.HttpClient | Digest.Digest | SecureRandom.SecureRandom | Signature.Signature
    >,
  ) =>
    Option.match(signature, {
      onNone: () =>
        Effect.fail(
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "Host identity verification is unavailable on this platform.",
          }),
        ),
      onSome: (service) =>
        effect.pipe(
          Effect.provideService(Signature.Signature, service),
          Effect.provideContext(ctx),
        ),
    }).pipe(Effect.mapError(mapError));

  const current = (instance: Instance) => instances.get(instance.login.instanceId) === instance;
  const assertCurrent = (instance: Instance) =>
    Effect.suspend(() => (current(instance) ? Effect.void : Effect.fail(notCurrent())));
  const update = (
    instance: Instance,
    f: (previous: KodeConnectInstanceState) => KodeConnectInstanceState,
  ) =>
    SubscriptionRef.update(state, (previous) => {
      const item = previous.get(instance.login.instanceId);
      return current(instance) && item !== undefined
        ? new Map(previous).set(instance.login.instanceId, f(item))
        : previous;
    });

  const clientFor = Effect.fn("KodeConnectInstances.clientFor")(function* (instance: Instance) {
    return yield* instance.tokenLock.withPermit(
      Effect.gen(function* () {
        yield* assertCurrent(instance);
        if (instance.accountInvalid) return yield* notCurrent();
        return yield* Effect.gen(function* () {
          if (instance.login.checkCurrent && !(yield* instance.login.checkCurrent()))
            return yield* notCurrent();
          const readToken = instance.login.readAccessToken.pipe(
            Effect.timeoutOrElse({
              duration: "30 seconds",
              orElse: () =>
                Effect.fail(
                  new ConnectionTransientError({
                    reason: "timeout",
                    detail: "Kode Connect sign-in did not respond.",
                  }),
                ),
            }),
          );
          let accessToken = yield* readToken;
          yield* assertCurrent(instance);
          if (
            instance.client?.accessToken === accessToken &&
            timestamp(instance.client.value.session.expiresAt) > (yield* Clock.currentTimeMillis)
          ) {
            return instance.client.value;
          }
          const openClient = (token: string) =>
            withCrypto(
              makeKodeConnectClient({
                service: instance.login.service,
                accessToken: token,
                key: instance.login.key,
                clientMetadata: presentation.metadata,
              }),
            );
          const firstAttempt = yield* openClient(accessToken).pipe(Effect.result);
          let value: Client;
          if (firstAttempt._tag === "Success") {
            value = firstAttempt.success;
          } else if (
            instance.login.invalidateAccessToken &&
            firstAttempt.failure._tag === "ConnectionBlockedError" &&
            firstAttempt.failure.reason === "authentication"
          ) {
            yield* instance.login.invalidateAccessToken(accessToken);
            accessToken = yield* readToken;
            yield* assertCurrent(instance);
            value = yield* openClient(accessToken);
          } else {
            return yield* firstAttempt.failure;
          }
          yield* assertCurrent(instance);
          const expected = instance.login.expectedAccount;
          if (
            (expected &&
              (expected.issuer !== value.session.issuer ||
                expected.subject !== value.session.subject ||
                expected.proofKeyThumbprint !== value.session.clientKeyThumbprint)) ||
            (instance.account !== undefined && !sameAccount(instance.account, value.session))
          ) {
            const error = identityConflict();
            yield* invalidateSession(instance, error, false);
            return yield* error;
          }
          if (
            [...instances.values()].some(
              (other) =>
                other !== instance &&
                other.account?.clientKeyThumbprint === value.session.clientKeyThumbprint,
            )
          )
            return yield* identityConflict();
          if (timestamp(value.session.expiresAt) <= (yield* Clock.currentTimeMillis))
            return yield* notCurrent();
          instance.account = value.session;
          instance.client = { accessToken, value };
          return value;
        }).pipe(
          Effect.catchIf(
            (error) => error._tag === "ConnectionBlockedError" && error.reason === "authentication",
            (error) =>
              expireAuthentication(instance, error).pipe(Effect.andThen(Effect.fail(error))),
          ),
        );
      }),
    );
  });

  const targetFor = (instance: Instance, entry: KodeConnectDirectoryEntry) =>
    new KodeConnectConnectionTarget({
      environmentId: EnvironmentId.make(entry.environmentId),
      label: entry.label,
      endpoint: entry.endpoint,
      generation: instance.generation,
      source: {
        instanceId: instance.login.instanceId,
        serviceId: instance.account!.serviceId,
        serviceKeyId: instance.login.service.discovery.signingIdentity.keyId,
        issuer: instance.account!.issuer,
        subject: instance.account!.subject,
        proofKeyThumbprint: instance.account!.clientKeyThumbprint,
        bindingId: entry.bindingId,
        hostKeyId: entry.hostIdentity.keyId,
      },
    });
  const lookup = (target: KodeConnectConnectionTarget) => {
    const instance = instances.get(target.source.instanceId);
    const entry = instance?.directory.get(target.environmentId);
    if (
      instance?.account === undefined ||
      instance.accountInvalid ||
      entry === undefined ||
      instance.deniedBindings.has(entry.bindingId) ||
      instance.generation !== target.generation
    )
      return undefined;
    const known = targetFor(instance, entry);
    if (
      target.selectionId !== undefined &&
      selections.get(target.environmentId)?.selectionId !== target.selectionId
    )
      return undefined;
    return same(known.source, target.source) && same(known.endpoint, target.endpoint)
      ? { instance, entry }
      : undefined;
  };
  const isCurrent = Effect.fn("KodeConnectInstances.isCurrent")(function* (
    target: KodeConnectConnectionTarget,
  ) {
    const found = lookup(target);
    if (!found) return false;
    // A transient storage failure cannot establish that an existing selection was removed.
    return found.instance.login.checkCurrent
      ? yield* found.instance.login.checkCurrent(target).pipe(Effect.orElseSucceed(() => true))
      : true;
  });
  const requireTarget = Effect.fn("KodeConnectInstances.requireTarget")(function* (
    target: KodeConnectConnectionTarget,
  ) {
    const found = lookup(target);
    if (!found) return yield* notCurrent();
    if (found.instance.login.checkCurrent && !(yield* found.instance.login.checkCurrent(target)))
      return yield* notCurrent();
    if (!current(found.instance) || lookup(target) === undefined) return yield* notCurrent();
    return found;
  });

  const retireInvalidSelections = Effect.fn("KodeConnectInstances.retireInvalidSelections")(
    function* (instance: Instance) {
      const retired: KodeConnectConnectionTarget[] = [];
      for (const [id, target] of selections) {
        if (
          target.source.instanceId === instance.login.instanceId &&
          target.generation === instance.generation &&
          lookup(target) === undefined
        ) {
          selections.delete(id);
          instance.grants.delete(id);
          retired.push(target);
        }
      }
      if (retired.length)
        yield* SubscriptionRef.update(authorities, (current) => {
          const next = new Map(current);
          for (const target of retired)
            next.set(target.environmentId, `retired:${target.selectionId}`);
          return next;
        });
    },
  );

  const invalidateSession = Effect.fn("KodeConnectInstances.invalidateSession")(function* (
    instance: Instance,
    error: ConnectionAttemptError,
    expireAuthentication: boolean,
  ) {
    const alreadyInvalid = instance.accountInvalid === true;
    instance.accountInvalid = true;
    delete instance.account;
    instance.directory = new Map();
    instance.grants.clear();
    delete instance.client;
    if (!alreadyInvalid) yield* retireInvalidSelections(instance);
    yield* update(instance, (previous) => {
      const { account: _account, scopes: _scopes, ...rest } = previous;
      return { ...rest, environments: new Map(), listed: false, error };
    });
    if (expireAuthentication && !alreadyInvalid && instance.login.onAuthenticationExpired)
      yield* instance.login.onAuthenticationExpired;
  });

  const expireAuthentication = (instance: Instance, error: ConnectionAttemptError) =>
    !instance.accountInvalid && current(instance)
      ? invalidateSession(instance, error, true)
      : Effect.void;

  const withAuthenticationExpiry = <A>(
    instance: Instance,
    effect: Effect.Effect<A, ConnectionAttemptError>,
  ): Effect.Effect<A, ConnectionAttemptError> =>
    effect.pipe(
      Effect.catchIf(
        (error) => error._tag === "ConnectionBlockedError" && error.reason === "authentication",
        (error) => expireAuthentication(instance, error).pipe(Effect.andThen(Effect.fail(error))),
      ),
    );

  const authenticate = Effect.fn("KodeConnectInstances.authenticate")(function* (
    instance: Instance,
  ) {
    if (!instance.serviceConfirmed) {
      const { login } = instance;
      const verified = yield* withCrypto(
        discoverKodeConnect(login.service.discovery.serviceId, login.platform),
      );
      if (!matchesKodeConnectService(login.service, verified, login.platform))
        return yield* identityConflict();
      yield* assertCurrent(instance);
      instance.serviceConfirmed = true;
      const peerRelaySupported = verified.version.capabilities.includes(
        KODE_CONNECT_CAPABILITIES.peerRelay,
      );
      yield* update(instance, (previous) =>
        previous.peerRelaySupported === peerRelaySupported
          ? previous
          : { ...previous, peerRelaySupported },
      );
    }
    const client = yield* clientFor(instance);
    yield* update(instance, (previous) =>
      previous.account?.issuer === client.session.issuer &&
      previous.account.subject === client.session.subject &&
      same(previous.scopes, client.session.scopes)
        ? previous
        : {
            ...previous,
            account: { issuer: client.session.issuer, subject: client.session.subject },
            scopes: client.session.scopes,
          },
    );
    return client;
  });

  const refreshError = Effect.fn("KodeConnectInstances.refreshError")(function* (
    instance: Instance,
    error: ConnectionAttemptError,
  ) {
    if (
      error._tag === "ConnectionBlockedError" &&
      (error.reason === "authentication" || error.reason === "configuration")
    ) {
      yield* invalidateSession(instance, error, error.reason === "authentication");
    } else {
      yield* update(instance, (previous) => ({ ...previous, error }));
    }
  });

  const refreshInstance = Effect.fn("KodeConnectInstances.refresh")(function* (instance: Instance) {
    yield* instance.refreshLock.withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        yield* assertCurrent(instance);
        if ((yield* connectivity.status) === "offline") return;
        instance.lastRefreshAt = yield* Clock.currentTimeMillis;
        yield* update(instance, (previous) => ({ ...previous, refreshing: true }));
        const client = yield* authenticate(instance);
        const listed = yield* withCrypto(client.list());
        const directory = new Map<EnvironmentId, KodeConnectDirectoryEntry>();
        const bindings = new Set<string>();
        for (const item of listed) {
          const id = EnvironmentId.make(item.environmentId);
          if (directory.has(id) || bindings.has(item.bindingId)) return yield* identityConflict();
          directory.set(id, item);
          bindings.add(item.bindingId);
        }
        yield* assertCurrent(instance);
        for (const id of instance.grants.keys()) {
          const before = instance.directory.get(id);
          const after = directory.get(id);
          if (
            !before ||
            !after ||
            before.bindingId !== after.bindingId ||
            !same(before.hostIdentity, after.hostIdentity) ||
            !same(before.endpoint, after.endpoint)
          )
            instance.grants.delete(id);
        }
        instance.directory = directory;
        yield* retireInvalidSelections(instance);
        yield* update(instance, (previous) => {
          const environments = new Map<EnvironmentId, ConnectDirectoryRecord>();
          for (const [id, item] of directory) {
            const target = targetFor(instance, item);
            const old = previous.environments.get(id);
            environments.set(
              id,
              old &&
                same(old.target.source, target.source) &&
                same(old.target.endpoint, target.endpoint)
                ? { ...old, target }
                : { target, availability: "checking" },
            );
          }
          const { error: _oldError, ...rest } = previous;
          return { ...rest, environments, listed: true };
        });
        yield* Effect.forEach(
          directory,
          ([id, item]) =>
            healthChecks.withPermit(
              Effect.gen(function* () {
                const result = yield* withCrypto(client.status(item)).pipe(Effect.result);
                yield* assertCurrent(instance);
                if (
                  Result.isFailure(result) &&
                  result.failure._tag === "ConnectionBlockedError" &&
                  result.failure.reason === "authentication"
                ) {
                  yield* expireAuthentication(instance, result.failure);
                  return yield* result.failure;
                }
                if (
                  Result.isFailure(result) &&
                  result.failure._tag === "ConnectionBlockedError" &&
                  result.failure.reason === "permission"
                ) {
                  const next = new Map(instance.directory);
                  next.delete(id);
                  instance.directory = next;
                  instance.deniedBindings.add(item.bindingId);
                  instance.grants.delete(id);
                  yield* retireInvalidSelections(instance);
                }
                yield* update(instance, (previous) => {
                  const record = previous.environments.get(id);
                  if (!record) return previous;
                  const next: ConnectDirectoryRecord = Result.isSuccess(result)
                    ? {
                        target: record.target,
                        availability: result.success.status === "online" ? "online" : "offline",
                        status: result.success,
                      }
                    : { ...record, availability: "error", error: result.failure };
                  return {
                    ...previous,
                    environments: new Map(previous.environments).set(id, next),
                  };
                });
              }),
            ),
          { concurrency: 4, discard: true },
        );
      }).pipe(
        Effect.catch((error) => refreshError(instance, error)),
        Effect.ensuring(update(instance, (previous) => ({ ...previous, refreshing: false }))),
      ),
    );
  });

  const refresh = (instanceId: string) =>
    Effect.suspend(() => {
      const instance = instances.get(instanceId);
      return instance && !instance.starting
        ? refreshInstance(instance).pipe(Effect.forkIn(instance.scope), Effect.flatMap(Fiber.join))
        : Effect.void;
    });
  const refreshAll = Effect.fn("KodeConnectInstances.refreshAll")(function* (force: boolean) {
    const now = yield* Clock.currentTimeMillis;
    const eligible = [...instances.values()].filter(
      (instance) =>
        force || instance.lastRefreshAt === undefined || now - instance.lastRefreshAt >= 15_000,
    );
    yield* Effect.forEach(eligible, (instance) => refresh(instance.login.instanceId), {
      concurrency: 4,
      discard: true,
    });
  });

  // Invalidate the generation synchronously before waiting for fibers or a token revocation.
  const end = Effect.fn("KodeConnectInstances.end")(function* (
    instanceId: string,
    action: "sign-out" | "disable" | "remove",
    revoke = true,
  ) {
    const previous = yield* Effect.gen(function* () {
      const previous = instances.get(instanceId);
      instances.delete(instanceId);
      if (previous) yield* retireInvalidSelections(previous);
      yield* SubscriptionRef.update(state, (entries) => {
        const next = new Map(entries);
        const item = next.get(instanceId);
        if (action === "remove") next.delete(instanceId);
        else if (item) {
          const { account: _a, generation: _g, scopes: _s, error: _e, ...rest } = item;
          next.set(instanceId, {
            ...rest,
            enabled: action === "disable" ? false : item.enabled,
            environments: new Map(),
            listed: false,
            refreshing: false,
          });
        }
        return next;
      });
      if (previous) {
        yield* Scope.close(previous.scope, Exit.void);
        previous.grants.clear();
        previous.directory = new Map();
        delete previous.client;
      }
      return previous;
    }).pipe(Effect.uninterruptible);
    if (previous && revoke) {
      yield* previous.login.endSession.pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () =>
            Effect.fail(
              new ConnectionTransientError({
                reason: "timeout",
                detail: "Kode Connect logout timed out; local access was removed.",
              }),
            ),
        }),
      );
    }
  });

  const signIn = Effect.fn("KodeConnectInstances.signIn")(function* (
    login: KodeConnectLogin,
    options?: { readonly revokePrevious?: boolean },
  ) {
    if (!login.instanceId.trim() || login.instanceId === "t3" || !login.name.trim())
      return yield* identityConflict();
    const instance = yield* lifecycle.withLock(
      login.instanceId,
      Effect.gen(function* () {
        yield* end(login.instanceId, "sign-out", options?.revokePrevious ?? true);
        const instance: Instance = {
          login,
          starting: true,
          generation: yield* random.uuidV4(),
          scope: yield* Scope.fork(scope),
          refreshLock: yield* Semaphore.make(1),
          tokenLock: yield* Semaphore.make(1),
          grants: new Map(),
          deniedBindings: new Set(),
          grantLocks: yield* KeyedLock.make<EnvironmentId>(),
          directory: new Map(),
        };
        instances.set(login.instanceId, instance);
        yield* SubscriptionRef.update(state, (entries) =>
          new Map(entries).set(login.instanceId, {
            instanceId: login.instanceId,
            name: login.name,
            serviceId: login.service.discovery.serviceId,
            enabled: true,
            peerRelaySupported: login.service.version.capabilities.includes(
              KODE_CONNECT_CAPABILITIES.peerRelay,
            ),
            generation: instance.generation,
            environments: new Map(),
            listed: false,
            refreshing: false,
          }),
        );
        return instance;
      }),
    );
    yield* Effect.gen(function* () {
      yield* authenticate(instance);
      yield* refreshInstance(instance);
    }).pipe(
      Effect.tapError((error) => refreshError(instance, error)),
      Effect.ensuring(
        Effect.sync(() => {
          instance.starting = false;
        }),
      ),
      Effect.forkIn(instance.scope),
      Effect.flatMap(Fiber.join),
    );
  });
  const signOut = (id: string) => lifecycle.withLock(id, end(id, "sign-out"));
  const remove = (id: string) => lifecycle.withLock(id, end(id, "remove"));
  const setEnabled = (id: string, enabled: boolean) =>
    lifecycle.withLock(
      id,
      enabled
        ? SubscriptionRef.update(state, (entries) => {
            const item = entries.get(id);
            return item ? new Map(entries).set(id, { ...item, enabled: true }) : entries;
          })
        : end(id, "disable"),
    );

  const invalidatePersisted = Effect.fn("KodeConnectInstances.invalidatePersisted")(function* () {
    const previous = [...instances.values()];
    for (const instance of previous) {
      const check = instance.login.checkCurrent;
      if (!check) continue;
      yield* lifecycle.withLock(
        instance.login.instanceId,
        Effect.gen(function* () {
          if (current(instance) && !(yield* check()))
            yield* end(instance.login.instanceId, "sign-out", false);
        }),
      );
    }
  });

  const restoreConfiguration = (
    input: {
      readonly instanceId: string;
      readonly name: string;
      readonly serviceId: string;
      readonly enabled: boolean;
    },
    error?: ConnectionAttemptError,
  ) =>
    SubscriptionRef.update(state, (entries) => {
      const active = entries.get(input.instanceId);
      if (instances.has(input.instanceId))
        return active && active.name !== input.name
          ? new Map(entries).set(input.instanceId, { ...active, name: input.name })
          : entries;
      return new Map(entries).set(input.instanceId, {
        ...input,
        environments: new Map(),
        listed: false,
        refreshing: false,
        ...(error ? { error } : {}),
      });
    });

  const verifiedTarget = Effect.fn("KodeConnectInstances.verifiedTarget")(function* (
    instanceId: string,
    environmentId: EnvironmentId,
  ) {
    const instance = instances.get(instanceId);
    const entry = instance?.directory.get(environmentId);
    if (!instance?.account || !entry) return yield* notCurrent();
    const target = targetFor(instance, entry);
    return yield* Effect.gen(function* () {
      yield* withAuthenticationExpiry(
        instance,
        withCrypto(confirmKodeConnectTarget(instance.login.service, entry)),
      );
      // A host identity proof establishes the machine; the signed mint receipt additionally
      // establishes this account/key's authority before the registry accepts a route.
      return yield* instance.grantLocks.withLock(
        environmentId,
        Effect.gen(function* () {
          yield* requireTarget(target);
          const grant = yield* withAuthenticationExpiry(
            instance,
            clientFor(instance).pipe(Effect.flatMap((client) => withCrypto(client.grant(entry)))),
          );
          yield* requireTarget(target);
          instance.grants.set(environmentId, { grant });
          return new KodeConnectConnectionTarget({ ...target, transport: grant.transport });
        }),
      );
    }).pipe(Effect.forkIn(instance.scope), Effect.flatMap(Fiber.join));
  });

  const activate = Effect.fn("KodeConnectInstances.activate")(function* (
    target: KodeConnectConnectionTarget,
  ) {
    const selectionId = yield* random.uuidV4();
    yield* requireTarget(target);
    const selected = new KodeConnectConnectionTarget({ ...target, selectionId });
    const previous = selections.get(target.environmentId);
    if (previous && previous.source.instanceId !== target.source.instanceId)
      instances.get(previous.source.instanceId)?.grants.delete(target.environmentId);
    selections.set(target.environmentId, selected);
    yield* SubscriptionRef.update(authorities, (current) =>
      new Map(current).set(target.environmentId, selectionId),
    );
    return selected;
  });
  const deactivate = Effect.fn("KodeConnectInstances.deactivate")(function* (
    target: KodeConnectConnectionTarget,
  ) {
    if (selections.get(target.environmentId)?.selectionId !== target.selectionId) return;
    selections.delete(target.environmentId);
    instances.get(target.source.instanceId)?.grants.delete(target.environmentId);
    yield* SubscriptionRef.update(authorities, (current) =>
      new Map(current).set(target.environmentId, `retired:${target.selectionId}`),
    );
  });

  const issue = Effect.fn("KodeConnectInstances.issue")(function* (
    target: KodeConnectConnectionTarget,
    rejectedAccessToken?: string,
  ) {
    if (target.selectionId === undefined) return yield* notCurrent();
    const { instance, entry } = yield* requireTarget(target);
    return yield* instance.grantLocks
      .withLock(
        target.environmentId,
        Effect.gen(function* () {
          yield* requireTarget(target);
          const now = yield* Clock.currentTimeMillis;
          const saved = instance.grants.get(target.environmentId);
          if (
            saved?.issued &&
            saved.issued.exchange.token.access_token !== rejectedAccessToken &&
            saved.issued.expiresAtEpochMs > now + 5000
          )
            return saved.issued;
          const grant =
            saved && !saved.issued && timestamp(saved.grant.result.expiresAt) > now
              ? saved.grant
              : yield* withAuthenticationExpiry(
                  instance,
                  clientFor(instance).pipe(
                    Effect.flatMap((client) => withCrypto(client.grant(entry))),
                  ),
                );
          yield* requireTarget(target);
          instance.grants.set(target.environmentId, { grant });
          const exchange = yield* withAuthenticationExpiry(
            instance,
            withCrypto(
              grant.exchange().pipe(
                Effect.mapError((error) =>
                  approvalCode(error)
                    ? new ConnectionTransientError({
                        reason: "approval-pending",
                        detail: "Approve this device on the Kode host.",
                        verificationCode: connectDeviceVerificationCode(
                          target.source.proofKeyThumbprint,
                        ),
                        hop: "server",
                        failureCause: "approval_pending",
                      })
                    : rejectedCredential(error)
                      ? notCurrent()
                      : mapError(error),
                ),
              ),
            ),
          ).pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (
                  error._tag === "ConnectionBlockedError" &&
                  instance.grants.get(target.environmentId)?.grant === grant
                )
                  instance.grants.delete(target.environmentId);
              }),
            ),
          );
          yield* requireTarget(target);
          const issued: Issued = {
            grant,
            exchange,
            expiresAtEpochMs: Math.min(
              timestamp(grant.result.grantNotAfter),
              (yield* Clock.currentTimeMillis) + exchange.token.expires_in * 1000,
            ),
          };
          instance.grants.set(target.environmentId, { grant, issued });
          return issued;
        }),
      )
      .pipe(Effect.forkIn(instance.scope), Effect.flatMap(Fiber.join));
  });

  const asHttp = (
    target: KodeConnectConnectionTarget,
    issued: Issued,
  ): AuthorizedRemoteHttpEnvironment => ({
    environmentId: target.environmentId,
    label: issued.exchange.descriptor.label,
    httpBaseUrl: target.endpoint.httpBaseUrl,
    httpAuthorization: {
      _tag: "Dpop",
      accessToken: issued.exchange.token.access_token,
      expiresAtEpochMs: issued.expiresAtEpochMs,
    },
  });
  const authorize = Effect.fn("KodeConnectInstances.authorize")(function* (
    target: KodeConnectConnectionTarget,
  ): Effect.fn.Return<AuthorizedRemoteEnvironment, ConnectionAttemptError> {
    const { instance } = yield* requireTarget(target);
    let issued = yield* issue(target);
    const open = (value: Issued) =>
      withCrypto(
        value.grant
          .socketUrl(value.exchange.token.access_token)
          .pipe(
            Effect.mapError((error) =>
              rejectedCredential(error) ? notCurrent() : mapError(error),
            ),
          ),
      );
    let socket = yield* open(issued).pipe(Effect.result);
    if (
      Result.isFailure(socket) &&
      socket.failure._tag === "ConnectionBlockedError" &&
      socket.failure.reason === "authentication"
    ) {
      issued = yield* issue(target, issued.exchange.token.access_token);
      socket = yield* open(issued).pipe(Effect.result);
    }
    if (Result.isFailure(socket)) {
      if (
        socket.failure._tag === "ConnectionBlockedError" &&
        socket.failure.reason === "authentication"
      )
        yield* expireAuthentication(instance, socket.failure);
      return yield* socket.failure;
    }
    yield* requireTarget(target);
    return {
      ...asHttp(target, issued),
      descriptor: issued.exchange.descriptor,
      socketUrl: socket.success,
    };
  });
  const authorizeHttp = Effect.fn("KodeConnectInstances.authorizeHttp")(function* (
    target: KodeConnectConnectionTarget,
    rejectedAccessToken?: string,
  ) {
    const issued = yield* issue(target, rejectedAccessToken);
    const { instance, entry } = yield* requireTarget(target);
    yield* withAuthenticationExpiry(
      instance,
      withCrypto(confirmKodeConnectTarget(instance.login.service, entry)),
    );
    yield* requireTarget(target);
    return asHttp(target, issued);
  });
  const signProof = Effect.fn("KodeConnectInstances.signProof")(function* (
    target: KodeConnectConnectionTarget,
    input: { readonly method: string; readonly url: string; readonly accessToken: string },
  ) {
    if (target.selectionId === undefined) return yield* notCurrent();
    const { instance } = yield* requireTarget(target);
    const issued = instance.grants.get(target.environmentId)?.issued;
    if (
      issued?.exchange.token.access_token !== input.accessToken ||
      issued.expiresAtEpochMs <= (yield* Clock.currentTimeMillis)
    )
      return yield* notCurrent();
    if (!matchesKodeConnectBaseUrl(input.url, target.endpoint.httpBaseUrl))
      return yield* identityConflict();
    const proof = yield* withCrypto(createProof({ ...input, key: instance.login.key }));
    yield* requireTarget(target);
    return proof;
  });

  const linkHost = Effect.fn("KodeConnectInstances.linkHost")(function* <E, R>(
    input: {
      readonly instanceId: string;
      readonly generation: string;
      readonly registration: Omit<KodeConnectHostRegistration, "endpoint"> & {
        readonly endpoint?: KodeConnectHostRegistration["endpoint"];
      };
    },
    prepare: (
      challenge: typeof KodeConnectLinkChallenge.Type,
    ) => Effect.Effect<typeof KodeConnectProofEnvelope.Type, E, R>,
  ) {
    const instance = instances.get(input.instanceId);
    if (!instance || instance.generation !== input.generation) return yield* notCurrent();
    const check = Effect.gen(function* () {
      yield* assertCurrent(instance);
      if (instance.login.checkCurrent && !(yield* instance.login.checkCurrent()))
        return yield* notCurrent();
    });
    const client = yield* clientFor(instance);
    const challenge = yield* withAuthenticationExpiry(
      instance,
      withCrypto(client.challengeLink(input.registration)),
    );
    yield* check;
    const proof = yield* prepare(challenge).pipe(
      Effect.tapError(() =>
        withAuthenticationExpiry(instance, withCrypto(client.unlinkHost(challenge.binding))).pipe(
          Effect.ignore,
        ),
      ),
    );
    yield* check;
    const result = yield* withAuthenticationExpiry(
      instance,
      withCrypto(client.completeLink(challenge, proof)),
    );
    yield* check;
    yield* refreshInstance(instance).pipe(Effect.ignore);
    return result;
  });

  const unlinkHost = Effect.fn("KodeConnectInstances.unlinkHost")(function* (
    binding: KodeConnectBinding,
  ) {
    // A local unlink is independent of availability of the remote account or service.
    for (const instance of instances.values()) {
      if (
        instance.login.service.discovery.serviceId !== binding.serviceId ||
        instance.account?.issuer !== binding.owner.issuer ||
        instance.account.subject !== binding.owner.subject ||
        instance.login.service.discovery.signingIdentity.keyId !== binding.serviceIdentity.keyId
      )
        continue;
      const result = yield* Effect.gen(function* () {
        const client = yield* clientFor(instance);
        const result = yield* withAuthenticationExpiry(
          instance,
          withCrypto(client.unlinkHost(binding)),
        );
        yield* refreshInstance(instance).pipe(Effect.ignore);
        return result.revocations.some(
          (revocation) => revocation.target.kind === "binding" && revocation.status === "confirmed",
        );
      }).pipe(Effect.orElseSucceed(() => false));
      if (result) return true;
    }
    return false;
  });

  const issueTunnelCa = Effect.fn("KodeConnectInstances.issueTunnelCa")(function* (input: {
    readonly instanceId: string;
    readonly generation: string;
    readonly binding: KodeConnectBinding;
  }) {
    const instance = instances.get(input.instanceId);
    if (!instance || instance.generation !== input.generation) return yield* notCurrent();
    yield* assertCurrent(instance);
    if (instance.login.checkCurrent && !(yield* instance.login.checkCurrent()))
      return yield* notCurrent();
    const client = yield* clientFor(instance);
    if (!client.ownsBinding(input.binding)) return yield* identityConflict();
    const result = yield* withAuthenticationExpiry(
      instance,
      withCrypto(client.issueTunnelCa(input.binding)),
    );
    yield* assertCurrent(instance);
    return result;
  });

  yield* connectivity.changes.pipe(
    Stream.changes,
    Stream.filter((status) => status !== "offline"),
    Stream.runForEach(() => refreshAll(true).pipe(Effect.forkScoped)),
    Effect.forkScoped,
  );
  yield* wakeups.changes.pipe(
    Stream.filter(shouldRelistAccountAfterWakeup),
    Stream.runForEach(() => refreshAll(false).pipe(Effect.forkScoped)),
    Effect.forkScoped,
  );
  return {
    state,
    linkHost,
    unlinkHost,
    issueTunnelCa,
    authorities,
    persistedLoginId: (id: string) =>
      Effect.sync(() => {
        const instance = instances.get(id);
        return instance && !instance.accountInvalid ? instance.login.persistedLoginId : undefined;
      }),
    signIn,
    signOut,
    setEnabled,
    restoreConfiguration,
    invalidatePersisted,
    remove,
    refresh,
    isCurrent,
    verifiedTarget,
    activate,
    deactivate,
    authorize,
    authorizeHttp,
    signProof,
  };
});

export class KodeConnectInstances extends Context.Service<
  KodeConnectInstances,
  Effect.Success<typeof make>
>()("@t3tools/client-runtime/connect/instances/KodeConnectInstances") {}
export const layer = Layer.effect(KodeConnectInstances, make);
