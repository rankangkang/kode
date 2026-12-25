import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { selectKodeConnectVersion } from "@t3tools/contracts/kode-connect";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import { stableStringify } from "@t3tools/shared/relaySigning";

import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type KodeConnectConnectionTarget,
} from "../connection/model.ts";
import { thumbprint } from "../relay/dpopProof.ts";
import {
  type ConnectPlatform,
  type StoredConnectAccount,
  type StoredConnectInstance,
  type PendingConnectLogin,
  replaceConnectInstance,
} from "./catalogStore.ts";
import type { kodeSessionStore } from "./providerCatalog.ts";
import { type ConnectProofKeyStore } from "./proofKeys.ts";
import type { KodeConnectSource } from "./source.ts";
import {
  connectSignInRequired,
  discoverConnectOAuthProfile,
  exchangeConnectAuthorization,
  prepareConnectAuthorization,
  readConnectAuthorizationResponse,
  refreshConnectOAuth,
  revokeConnectOAuth,
} from "./oauth.ts";
import {
  discoverKodeConnect,
  makeKodeConnectClient,
  matchesKodeConnectService,
  type KodeConnectService,
} from "./kodeConnect.ts";
import type { KodeConnectLogin } from "./instances.ts";

export interface PersistentConnectLogin {
  readonly instanceId: string;
  readonly name: string;
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly keyId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly pending?: PendingConnectLogin;
}

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const identityConflict = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail:
      "The saved Kode Connect identity or OAuth profile has changed. Confirm it and sign in again.",
  });
const keyMissing = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "The saved Kode Connect proof key is missing. Sign in again.",
  });
const unsupported = () =>
  new ConnectionBlockedError({
    reason: "unsupported",
    detail: "Host identity verification is unavailable on this platform.",
  });
const genericUnavailable = () =>
  new ConnectionTransientError({
    reason: "relay-unavailable",
    detail: "Could not restore the Kode Connect session.",
  });

function serviceFor(instance: StoredConnectInstance): KodeConnectService | undefined {
  const version = selectKodeConnectVersion(
    instance.discovery,
    instance.discovery.serviceId,
    instance.platform,
  );
  return version ? { discovery: instance.discovery, version } : undefined;
}

export const makePersistentConnectSessions = Effect.fn("PersistentConnectSessions.make")(function* (
  catalog: ReturnType<typeof kodeSessionStore>,
  keys: ConnectProofKeyStore["Service"],
  notifyManagement: Effect.Effect<void> = Effect.void,
) {
  const context = yield* Effect.context<
    HttpClient.HttpClient | Digest.Digest | SecureRandom.SecureRandom
  >();
  const signature = yield* Effect.serviceOption(Signature.Signature);
  const random = yield* SecureRandom.SecureRandom;
  const provide = <A, E>(
    effect: Effect.Effect<A, E, HttpClient.HttpClient | Digest.Digest | SecureRandom.SecureRandom>,
  ) => effect.pipe(Effect.provideContext(context));
  const withSignature = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      HttpClient.HttpClient | Digest.Digest | SecureRandom.SecureRandom | Signature.Signature
    >,
  ): Effect.Effect<A, E | ConnectionBlockedError> =>
    Option.isNone(signature)
      ? Effect.fail(unsupported())
      : effect.pipe(
          Effect.provideService(Signature.Signature, signature.value),
          Effect.provideContext(context),
        );

  const confirmService = (service: KodeConnectService, platform: ConnectPlatform) =>
    withSignature(discoverKodeConnect(service.discovery.serviceId, platform)).pipe(
      Effect.mapError((error) =>
        error._tag === "ConnectionBlockedError"
          ? error
          : error.code === "service_unavailable"
            ? genericUnavailable()
            : identityConflict(),
      ),
      Effect.filterOrFail(
        (discovered) => matchesKodeConnectService(service, discovered, platform),
        identityConflict,
      ),
    );
  const checkedKey = Effect.fn("PersistentConnectSessions.checkedKey")(function* (
    account: Pick<StoredConnectAccount, "keyId" | "proofKeyThumbprint">,
  ) {
    const key = yield* keys.load(account.keyId);
    if (Option.isNone(key)) return yield* keyMissing();
    if ((yield* provide(thumbprint(key.value.publicJwk))) !== account.proofKeyThumbprint)
      return yield* identityConflict();
    return key.value;
  });

  const matching = (instance: StoredConnectInstance, expected: StoredConnectInstance) =>
    instance.instanceId === expected.instanceId &&
    same(instance.discovery, expected.discovery) &&
    instance.platform === expected.platform &&
    instance.rememberedKeyId === expected.rememberedKeyId &&
    instance.account?.loginId === expected.account?.loginId &&
    instance.account?.keyId === expected.account?.keyId &&
    instance.account?.issuer === expected.account?.issuer &&
    instance.account?.subject === expected.account?.subject &&
    instance.account?.proofKeyThumbprint === expected.account?.proofKeyThumbprint &&
    instance.reauthAccount?.keyId === expected.reauthAccount?.keyId &&
    instance.reauthAccount?.issuer === expected.reauthAccount?.issuer &&
    instance.reauthAccount?.subject === expected.reauthAccount?.subject &&
    instance.reauthAccount?.proofKeyThumbprint === expected.reauthAccount?.proofKeyThumbprint;
  const current = (expected: StoredConnectInstance) =>
    catalog.read.pipe(
      Effect.map((document) =>
        document.instances.find((instance) => instance.enabled && matching(instance, expected)),
      ),
    );

  const markAccountExpired = Effect.fn("PersistentConnectSessions.markAccountExpired")(function* (
    expected: StoredConnectInstance,
    claimId?: string,
  ) {
    yield* catalog.update((document) => {
      const instance = document.instances.find((value) => matching(value, expected));
      if (
        !instance?.account ||
        (claimId !== undefined && instance.account.refreshClaim?.id !== claimId)
      )
        return document;
      const {
        account,
        reauthAccount: _reauthAccount,
        rememberedKeyId: _rememberedKeyId,
        ...configuration
      } = instance;
      return replaceConnectInstance(document, instance.instanceId, {
        ...configuration,
        reauthAccount: {
          issuer: account.issuer,
          subject: account.subject,
          keyId: account.keyId,
          proofKeyThumbprint: account.proofKeyThumbprint,
        },
      });
    });
    yield* notifyManagement;
  });

  const notifyAuthenticationExpired = (instance: StoredConnectInstance, claimId?: string) =>
    markAccountExpired(instance, claimId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not mark the Kode Connect session for reauthentication.", {
          error,
        }),
      ),
    );

  const clearAccount = Effect.fn("PersistentConnectSessions.clearAccount")(function* (
    expected: StoredConnectInstance,
    claimId?: string,
  ) {
    const expectedKeyId = expected.account?.keyId ?? expected.reauthAccount?.keyId;
    const saved = yield* catalog.update((document) => {
      const instance = document.instances.find((value) => matching(value, expected));
      if (!instance || (claimId !== undefined && instance.account?.refreshClaim?.id !== claimId))
        return document;
      const {
        account: _account,
        reauthAccount: _reauthAccount,
        rememberedKeyId: _rememberedKeyId,
        ...configuration
      } = instance;
      const rememberedKeyId =
        instance.account?.keyId ?? instance.reauthAccount?.keyId ?? instance.rememberedKeyId;
      return replaceConnectInstance(document, instance.instanceId, {
        ...configuration,
        ...(rememberedKeyId ? { rememberedKeyId } : {}),
      });
    });
    if (expectedKeyId === undefined) return true;
    return !saved.instances.some(
      (value) =>
        value.account?.keyId === expectedKeyId || value.reauthAccount?.keyId === expectedKeyId,
    );
  });

  const revokeSavedTokens = Effect.fn("PersistentConnectSessions.revokeSavedTokens")(function* (
    instance: StoredConnectInstance,
    currentAccount: StoredConnectAccount,
    accessToken?: string,
  ) {
    const service = serviceFor(instance);
    if (!service) return;
    const profile = yield* provide(discoverConnectOAuthProfile(service)).pipe(
      Effect.timeoutOption("5 seconds"),
      Effect.option,
    );
    const resolvedProfile = Option.getOrUndefined(Option.flatten(profile));
    if (!resolvedProfile || !same(resolvedProfile, currentAccount.oauth)) return;
    yield* Effect.forEach(
      [
        { token: currentAccount.refreshToken, hint: "refresh_token" as const },
        ...(accessToken ? [{ token: accessToken, hint: "access_token" as const }] : []),
      ],
      (token) =>
        provide(
          revokeConnectOAuth({
            ...token,
            service,
            platform: instance.platform,
            profile: resolvedProfile,
          }),
        ).pipe(Effect.timeoutOption("5 seconds"), Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );
  });

  const closeSaved = Effect.fn("PersistentConnectSessions.closeSaved")(function* (
    instance: StoredConnectInstance,
    currentAccount: StoredConnectAccount,
    accessToken?: string,
  ) {
    if (!(yield* clearAccount(instance))) return;
    yield* discardUnusedKey(currentAccount.keyId);
    yield* revokeSavedTokens(instance, currentAccount, accessToken);
  });

  const makeLogin = Effect.fn("PersistentConnectSessions.makeLogin")(function* (
    instance: StoredConnectInstance,
    initial?: { readonly accessToken: string; readonly expiresAtEpochMs: number },
  ) {
    const service = serviceFor(instance);
    const account = instance.account;
    if (!service || !account || !instance.enabled) return yield* connectSignInRequired();
    const key = yield* checkedKey(account).pipe(
      Effect.tapError((error) =>
        error._tag === "ConnectionBlockedError" && error.reason === "authentication"
          ? notifyAuthenticationExpired(instance)
          : Effect.void,
      ),
    );
    let lastAccount = account;
    let cached = initial;
    const checkCurrent = (target?: KodeConnectConnectionTarget) =>
      catalog.read.pipe(
        Effect.map(
          (document) =>
            document.instances.some((value) => value.enabled && matching(value, instance)) &&
            (target === undefined ||
              target.selectionId === undefined ||
              document.selections.some(
                (selection) =>
                  selection.environmentId === target.environmentId &&
                  same(selection.source, target.source) &&
                  same(selection.endpoint, target.endpoint),
              )),
        ),
      );
    const readAccessToken = Effect.fn("PersistentConnectSessions.readAccessToken")(function* () {
      if (!(yield* current(instance))) return yield* connectSignInRequired();
      const cacheNow = yield* Clock.currentTimeMillis;
      if (cached && cached.expiresAtEpochMs > cacheNow + 10_000) return cached.accessToken;
      const profile = yield* provide(discoverConnectOAuthProfile(service));
      if (!same(profile, account.oauth)) return yield* identityConflict();
      const claimNow = yield* Clock.currentTimeMillis;
      const claim = { id: yield* random.uuidV4(), until: claimNow + 30_000 };
      const claimed = yield* catalog.update((document) => {
        const existing = document.instances.find((value) => matching(value, instance));
        if (
          !existing?.enabled ||
          !existing.account ||
          (existing.account.refreshClaim && existing.account.refreshClaim.until > claimNow)
        )
          return document;
        return replaceConnectInstance(document, existing.instanceId, {
          ...existing,
          account: { ...existing.account, refreshClaim: claim },
        });
      });
      const active = claimed.instances.find((value) => matching(value, instance))?.account;
      if (!active) return yield* connectSignInRequired();
      if (active.refreshClaim?.id !== claim.id)
        return yield* new ConnectionTransientError({
          reason: "session-pending",
          detail: "Kode Connect is refreshing this account in another client.",
        });
      lastAccount = active;
      const releaseClaim = catalog
        .update((document) => {
          const existing = document.instances.find((value) => matching(value, instance));
          if (existing?.account?.refreshClaim?.id !== claim.id) return document;
          const { refreshClaim: _claim, ...rest } = existing.account;
          return replaceConnectInstance(document, existing.instanceId, {
            ...existing,
            account: rest,
          });
        })
        .pipe(Effect.ignore);
      return yield* Effect.gen(function* () {
        // Keep token rotation and local refreshToken persistence atomic against caller timeouts.
        const { token, updated } = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const rotated = yield* provide(
              refreshConnectOAuth({
                service,
                platform: instance.platform,
                profile,
                key,
                refreshToken: active.refreshToken,
              }),
            );
            const saved = yield* catalog.update((document) => {
              const existing = document.instances.find((value) => matching(value, instance));
              if (existing?.account?.refreshClaim?.id !== claim.id) return document;
              return replaceConnectInstance(document, existing.instanceId, {
                ...existing,
                account: { ...existing.account, refreshToken: rotated.refreshToken },
              });
            });
            return {
              token: rotated,
              updated: saved.instances.find((value) => matching(value, instance))?.account,
            };
          }),
        );
        if (!updated) return yield* connectSignInRequired();
        if (updated.refreshClaim?.id !== claim.id || updated.refreshToken !== token.refreshToken)
          return yield* new ConnectionTransientError({
            reason: "session-pending",
            detail: "Another client finished refreshing this Connect account.",
          });
        lastAccount = updated;
        const client = yield* withSignature(
          makeKodeConnectClient({
            service,
            accessToken: token.accessToken,
            key,
          }),
        ).pipe(
          Effect.mapError((error) =>
            error._tag === "ConnectionBlockedError"
              ? error
              : error._tag === "KodeConnectClientError" &&
                  (error.code === "invalid_token" || error.code === "invalid_dpop_proof")
                ? connectSignInRequired()
                : error._tag === "KodeConnectClientError" && error.code === "service_unavailable"
                  ? genericUnavailable()
                  : identityConflict(),
          ),
        );
        if (
          client.session.issuer !== account.issuer ||
          client.session.subject !== account.subject ||
          client.session.clientKeyThumbprint !== account.proofKeyThumbprint
        )
          return yield* connectSignInRequired();
        if (!(yield* checkCurrent())) return yield* connectSignInRequired();
        cached = token;
        return token.accessToken;
      }).pipe(
        Effect.tapError((error) =>
          error._tag === "ConnectionBlockedError" && error.reason === "authentication"
            ? notifyAuthenticationExpired(instance, claim.id)
            : Effect.void,
        ),
        Effect.ensuring(releaseClaim),
      );
    });
    return {
      instanceId: instance.instanceId,
      name: instance.name,
      service,
      platform: instance.platform,
      key,
      persistedLoginId: account.loginId ?? account.keyId,
      expectedAccount: {
        issuer: account.issuer,
        subject: account.subject,
        proofKeyThumbprint: account.proofKeyThumbprint,
      },
      checkCurrent,
      readAccessToken: readAccessToken(),
      onAuthenticationExpired: notifyAuthenticationExpired(instance),
      invalidateAccessToken: (token: string) =>
        Effect.sync(() => {
          if (cached?.accessToken === token) cached = undefined;
        }),
      endSession: Effect.gen(function* () {
        const existing = yield* current(instance);
        yield* closeSaved(instance, existing?.account ?? lastAccount, cached?.accessToken);
        cached = undefined;
      }),
    } satisfies KodeConnectLogin;
  });

  const completeLogin = Effect.fn("PersistentConnectSessions.completeLogin")(function* (
    input: PersistentConnectLogin,
  ) {
    if (
      !input.instanceId.trim() ||
      input.instanceId === "t3" ||
      !input.name.trim() ||
      !input.refreshToken
    )
      return yield* identityConflict();
    const previous = yield* catalog.read.pipe(
      Effect.map((document) =>
        document.instances.find((value) => value.instanceId === input.instanceId),
      ),
    );
    const service = yield* confirmService(input.service, input.platform);
    const profile = yield* provide(discoverConnectOAuthProfile(service));
    if (input.pending && !same(profile, input.pending.profile)) return yield* identityConflict();
    const loaded = yield* keys.load(input.keyId);
    if (Option.isNone(loaded)) return yield* keyMissing();
    const key = loaded.value;
    const client = yield* withSignature(
      makeKodeConnectClient({
        service,
        accessToken: input.accessToken,
        key,
      }),
    ).pipe(
      Effect.mapError((error) =>
        error._tag === "ConnectionBlockedError" ? error : connectSignInRequired(),
      ),
    );
    const session = client.session;
    const expiresAtEpochMs = Date.parse(session.expiresAt);
    if (expiresAtEpochMs <= (yield* Clock.currentTimeMillis)) return yield* connectSignInRequired();
    const instance: StoredConnectInstance = {
      instanceId: input.instanceId,
      name: input.name,
      discovery: service.discovery,
      platform: input.platform,
      enabled: true,
      account: {
        issuer: session.issuer,
        subject: session.subject,
        keyId: input.keyId,
        loginId: yield* random.uuidV4(),
        proofKeyThumbprint: session.clientKeyThumbprint,
        oauth: profile,
        refreshToken: input.refreshToken,
      },
    };
    // A login generation isolates refresh results even when this device reuses its proof key.
    const saved = yield* catalog.update((document) => {
      if (
        document.instances.some(
          (value) =>
            value.instanceId !== input.instanceId &&
            (value.account?.keyId === input.keyId ||
              value.reauthAccount?.keyId === input.keyId ||
              value.rememberedKeyId === input.keyId ||
              value.account?.proofKeyThumbprint === session.clientKeyThumbprint ||
              value.reauthAccount?.proofKeyThumbprint === session.clientKeyThumbprint),
        )
      )
        return document;
      const current = document.instances.find((value) => value.instanceId === input.instanceId);
      if (!same(current, previous)) return document;
      const pending = document.pendingLogins ?? [];
      if (input.pending && !pending.some((value) => same(value, input.pending))) return document;
      if (!input.pending && pending.some((value) => value.instanceId === input.instanceId))
        return document;
      return replaceConnectInstance(
        {
          ...document,
          ...(input.pending
            ? { pendingLogins: pending.filter((value) => value.state !== input.pending?.state) }
            : {}),
        },
        input.instanceId,
        instance,
      );
    });
    if (
      !saved.instances.some(
        (value) => value.account?.keyId === input.keyId && matching(value, instance),
      )
    )
      return yield* identityConflict();
    const previousKeyId =
      previous?.account?.keyId ?? previous?.reauthAccount?.keyId ?? previous?.rememberedKeyId;
    return {
      login: yield* makeLogin(instance, { accessToken: input.accessToken, expiresAtEpochMs }),
      // The runtime must retire its old generation/socket before waiting on remote revocation.
      retirePrevious:
        previous?.account && previous.account.keyId !== input.keyId
          ? closeSaved(previous, previous.account)
          : previousKeyId !== undefined && previousKeyId !== input.keyId
            ? discardUnusedKey(previousKeyId).pipe(Effect.ignore)
            : Effect.void,
    };
  });

  const configure = Effect.fn("PersistentConnectSessions.configure")(function* (input: {
    readonly instanceId: string;
    readonly name: string;
    readonly service: KodeConnectService;
    readonly platform: ConnectPlatform;
  }) {
    if (!input.instanceId.trim() || input.instanceId === "t3" || !input.name.trim())
      return yield* identityConflict();
    const service = yield* confirmService(input.service, input.platform);
    const stored = yield* catalog.update((document) => {
      const existing = document.instances.find(
        (instance) => instance.instanceId === input.instanceId,
      );
      if (
        existing &&
        (!same(existing.discovery, service.discovery) || existing.platform !== input.platform)
      )
        return document;
      return replaceConnectInstance(document, input.instanceId, {
        instanceId: input.instanceId,
        name: input.name,
        discovery: service.discovery,
        platform: input.platform,
        enabled: existing?.enabled ?? true,
        ...(existing?.rememberedKeyId ? { rememberedKeyId: existing.rememberedKeyId } : {}),
        ...(existing?.account ? { account: existing.account } : {}),
        ...(existing?.reauthAccount ? { reauthAccount: existing.reauthAccount } : {}),
      });
    });
    const instance = stored.instances.find((value) => value.instanceId === input.instanceId);
    if (
      !instance ||
      !same(instance.discovery, service.discovery) ||
      instance.platform !== input.platform
    )
      return yield* identityConflict();
    return instance;
  });

  const end = Effect.fn("PersistentConnectSessions.end")(function* (
    expected: StoredConnectInstance | undefined,
    action: "sign-out" | "disable" | "remove" | "enable",
    options?: { readonly revokeFallback?: boolean },
  ) {
    if (!expected) return;
    const id = expected.instanceId;
    const existing = (yield* catalog.read).instances.find((value) => value.instanceId === id);
    if (action !== "enable" && existing?.account && matching(existing, expected)) {
      yield* closeSaved(existing, existing.account);
    } else if (
      action !== "enable" &&
      options?.revokeFallback &&
      expected.account &&
      existing &&
      !existing.account &&
      same(existing.discovery, expected.discovery) &&
      existing.platform === expected.platform
    ) {
      // If sign-out was interrupted after clearAccount committed, still best-effort revoke the captured refresh token.
      yield* discardUnusedKey(expected.account.keyId).pipe(Effect.ignore);
      yield* revokeSavedTokens(expected, expected.account);
    }
    const endMatches = (latest: StoredConnectInstance) => {
      if (!same(latest.discovery, expected.discovery) || latest.platform !== expected.platform)
        return false;
      if (action === "enable") return !latest.account;
      if (matching(latest, expected)) return true;
      if (!latest.account && !latest.reauthAccount) return true;
      return (
        expected.account !== undefined &&
        latest.reauthAccount !== undefined &&
        latest.reauthAccount.issuer === expected.account.issuer &&
        latest.reauthAccount.subject === expected.account.subject &&
        latest.reauthAccount.keyId === expected.account.keyId &&
        latest.reauthAccount.proofKeyThumbprint === expected.account.proofKeyThumbprint
      );
    };
    yield* catalog.update((document) => {
      const latest = document.instances.find((value) => value.instanceId === id);
      if (!latest || !endMatches(latest)) return document;
      if (action === "enable") {
        if (latest.enabled) return document;
        return replaceConnectInstance(document, id, { ...latest, enabled: true });
      }
      const {
        account: _account,
        reauthAccount: _reauthAccount,
        rememberedKeyId: _rememberedKeyId,
        ...configuration
      } = latest;
      if (action === "sign-out") {
        const rememberedKeyId =
          latest.account?.keyId ?? latest.reauthAccount?.keyId ?? latest.rememberedKeyId;
        return replaceConnectInstance(document, id, {
          ...configuration,
          ...(rememberedKeyId ? { rememberedKeyId } : {}),
        });
      }
      if (action === "disable") {
        return replaceConnectInstance(document, id, { ...configuration, enabled: false });
      }
      return replaceConnectInstance(document, id, undefined);
    });
    const keyId =
      expected.account?.keyId ?? expected.reauthAccount?.keyId ?? expected.rememberedKeyId;
    if (keyId && (action === "remove" || action === "disable")) yield* discardUnusedKey(keyId);
  });

  const discover = (origin: string, platform: ConnectPlatform) =>
    withSignature(discoverKodeConnect(origin, platform)).pipe(
      Effect.mapError((error) =>
        error._tag === "ConnectionBlockedError"
          ? error
          : error.code === "service_unavailable"
            ? genericUnavailable()
            : identityConflict(),
      ),
      Effect.tap((service) => provide(discoverConnectOAuthProfile(service))),
    );

  const discardUnusedKey = Effect.fn("PersistentConnectSessions.discardUnusedKey")(function* (
    keyId: string,
  ) {
    const saved = yield* catalog.read;
    if (
      !saved.instances.some(
        (value) =>
          value.account?.keyId === keyId ||
          value.reauthAccount?.keyId === keyId ||
          value.rememberedKeyId === keyId,
      ) &&
      !(saved.pendingLogins ?? []).some((value) => value.keyId === keyId)
    )
      yield* keys.remove(keyId);
  });

  const cancelPending = Effect.fn("PersistentConnectSessions.cancelPending")(function* (
    match: (login: PendingConnectLogin) => boolean,
  ) {
    const current = (yield* catalog.read).pendingLogins?.filter(match) ?? [];
    if (!current.length) return;
    yield* catalog.update((document) => ({
      ...document,
      pendingLogins: (document.pendingLogins ?? []).filter(
        (login) =>
          !current.some((value) => value.state === login.state && value.keyId === login.keyId),
      ),
    }));
    yield* Effect.forEach(current, (login) => discardUnusedKey(login.keyId), { discard: true });
  });

  const beginLogin = Effect.fn("PersistentConnectSessions.beginLogin")(function* (input: {
    readonly instanceId: string;
    readonly ownerId: string;
    readonly redirectUri: string;
  }) {
    const instance = (yield* catalog.read).instances.find(
      (value) => value.instanceId === input.instanceId,
    );
    const selected = instance && serviceFor(instance);
    if (!instance?.enabled || !selected || !input.ownerId) return yield* identityConflict();
    const service = yield* confirmService(selected, instance.platform);
    const now = yield* Clock.currentTimeMillis;
    yield* cancelPending(
      (login) => login.expiresAt <= now || login.instanceId === input.instanceId,
    );
    const candidateKeyId = instance.reauthAccount?.keyId ?? instance.rememberedKeyId;
    let reusable: Effect.Success<typeof keys.create> | undefined;
    if (candidateKeyId) {
      const loaded = yield* keys.load(candidateKeyId);
      if (Option.isSome(loaded)) {
        const matchesThumbprint =
          instance.reauthAccount === undefined ||
          (yield* provide(thumbprint(loaded.value.publicJwk))) ===
            instance.reauthAccount.proofKeyThumbprint;
        if (matchesThumbprint) reusable = { keyId: candidateKeyId, key: loaded.value };
      }
    }
    const { keyId, key } = reusable ?? (yield* keys.create);
    return yield* Effect.gen(function* () {
      const authorization = yield* provide(
        prepareConnectAuthorization({
          service,
          platform: instance.platform,
          key,
          redirectUri: input.redirectUri,
        }),
      );
      const { authorizationEndpoint: _authorizationEndpoint, ...profile } = authorization.profile;
      const login: PendingConnectLogin = {
        instanceId: instance.instanceId,
        ownerId: input.ownerId,
        state: authorization.state,
        verifier: authorization.verifier,
        redirectUri: input.redirectUri,
        profile,
        keyId,
        expiresAt: now + 10 * 60_000,
      };
      const saved = yield* catalog.update((document) => {
        const latest = document.instances.find((value) => value.instanceId === instance.instanceId);
        if (
          !latest?.enabled ||
          !matching(latest, instance) ||
          (document.pendingLogins ?? []).some((value) => value.instanceId === instance.instanceId)
        )
          return document;
        return { ...document, pendingLogins: [...(document.pendingLogins ?? []), login] };
      });
      if (
        !saved.pendingLogins?.some((value) => value.state === login.state && value.keyId === keyId)
      )
        return yield* identityConflict();
      return { authorizationUrl: authorization.authorizationUrl, state: login.state };
    }).pipe(Effect.onError(() => discardUnusedKey(keyId).pipe(Effect.ignore)));
  });

  const finishLogin = Effect.fn("PersistentConnectSessions.finishLogin")(function* (input: {
    readonly ownerId: string;
    readonly callbackUrl: string;
  }) {
    const now = yield* Clock.currentTimeMillis;
    const document = yield* catalog.read;
    const pending = (document.pendingLogins ?? []).find(
      (login) =>
        login.ownerId === input.ownerId &&
        readConnectAuthorizationResponse(input.callbackUrl, {
          redirectUri: login.redirectUri,
          state: login.state,
          issuer: (() => {
            const instance = document.instances.find(
              (value) => value.instanceId === login.instanceId,
            );
            return (instance && serviceFor(instance)?.version.authentication.issuer) ?? "";
          })(),
        }) !== undefined,
    );
    const instance = document.instances.find((value) => value.instanceId === pending?.instanceId);
    const selected = instance && serviceFor(instance);
    if (!pending || !instance?.enabled || !selected || pending.expiresAt <= now || pending.claim)
      return yield* connectSignInRequired();
    const response = readConnectAuthorizationResponse(input.callbackUrl, {
      redirectUri: pending.redirectUri,
      state: pending.state,
      issuer: selected.version.authentication.issuer,
    });
    if (!response) return yield* connectSignInRequired();
    if (response.type === "denied") {
      yield* cancelPending((login) => login.state === pending.state);
      return yield* connectSignInRequired();
    }
    const claim = yield* random.uuidV4();
    const claimed = { ...pending, claim };
    const saved = yield* catalog.update((latest) => {
      if (!(latest.pendingLogins ?? []).some((login) => same(login, pending))) return latest;
      return {
        ...latest,
        pendingLogins: (latest.pendingLogins ?? []).map((login) =>
          login.state === pending.state ? claimed : login,
        ),
      };
    });
    if (!saved.pendingLogins?.some((login) => same(login, claimed)))
      return yield* connectSignInRequired();
    return yield* Effect.gen(function* () {
      const service = yield* confirmService(selected, instance.platform);
      const profile = yield* provide(discoverConnectOAuthProfile(service));
      if (!same(profile, pending.profile)) return yield* identityConflict();
      const key = yield* keys.load(pending.keyId);
      if (Option.isNone(key)) return yield* keyMissing();
      const token = yield* provide(
        exchangeConnectAuthorization({
          service,
          platform: instance.platform,
          profile,
          key: key.value,
          redirectUri: pending.redirectUri,
          code: response.code,
          verifier: pending.verifier,
        }),
      );
      return yield* completeLogin({
        instanceId: instance.instanceId,
        name: instance.name,
        service,
        platform: instance.platform,
        keyId: pending.keyId,
        ...token,
        pending: claimed,
      }).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            // Never revoke a login that committed before a transient restore failure.
            if (
              !(yield* catalog.read).instances.some(
                (value) => value.account?.keyId === pending.keyId,
              )
            )
              yield* provide(
                revokeConnectOAuth({
                  service,
                  platform: instance.platform,
                  profile,
                  token: token.refreshToken,
                  hint: "refresh_token",
                }),
              );
          }).pipe(Effect.ignore),
        ),
      );
    }).pipe(
      Effect.ensuring(cancelPending((login) => login.state === pending.state).pipe(Effect.ignore)),
    );
  });

  const rename = Effect.fn("PersistentConnectSessions.rename")(function* (
    id: string,
    name: string,
  ) {
    if (!name.trim()) return yield* identityConflict();
    const updated = yield* catalog.update((document) => ({
      ...document,
      instances: document.instances.map((instance) =>
        instance.instanceId === id ? { ...instance, name: name.trim() } : instance,
      ),
    }));
    const instance = updated.instances.find((instance) => instance.instanceId === id);
    if (!instance) return yield* identityConflict();
    return instance;
  });

  const removeSelection = Effect.fn("PersistentConnectSessions.removeSelection")(
    function* (selection: {
      readonly environmentId: EnvironmentId;
      readonly source: KodeConnectSource;
    }) {
      yield* catalog.update((document) => {
        const selections = document.selections.filter(
          (value) =>
            value.environmentId !== selection.environmentId ||
            !same(value.source, selection.source),
        );
        return selections.length === document.selections.length
          ? document
          : { ...document, selections };
      });
    },
  );

  return {
    restore: makeLogin,
    completeLogin,
    configure,
    end,
    markAccountExpired,
    checkedKey,
    clearAccount,
    keys,
    discover,
    beginLogin,
    finishLogin,
    cancelPending,
    discardUnusedKey,
    rename,
    removeSelection,
  };
});
