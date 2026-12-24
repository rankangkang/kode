// oxlint-disable effecttsgo/node-builtin-import -- Kode Connect validates tunnel CAs with Node X.509 parsing.
import * as NodeCrypto from "node:crypto";
import {
  KODE_CONNECT_CLOCK_SKEW_SECONDS,
  KODE_CONNECT_LINK_TTL_SECONDS,
  KODE_CONNECT_MAX_GRANT_SECONDS,
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KODE_CONNECT_PROOF_TYPES,
  KodeConnectHostCommand,
  type KodeConnectDevicePolicyInput,
  KodeConnectHostState,
  KodeConnectLinkChallenge,
  KodeConnectLinkChallengeClaims,
  KodeConnectProblemCode,
  KodeConnectProofEnvelope,
  KodeConnectRequest,
  type KodeConnectRevocationRequest,
  kodeConnectBindingSubject,
  kodeConnectHostAudience,
} from "@t3tools/contracts/kode-connect";
import {
  kodeConnectSigningIdentity,
  verifyKodeConnectProof,
} from "@t3tools/shared/kodeConnectProof";
import { decodeRelayJwt } from "@t3tools/shared/relayJwt";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CLOUD_CLI_DESIRED_LINK_SECRET } from "./CliState.ts";
import { CLOUD_LINKED_USER_ID } from "./config.ts";
import { EnvironmentSigningKey } from "./environmentKeys.ts";
import {
  KODE_CONNECT_REPLAY_MARKER_PREFIX,
  readKodeConnectBindings,
  type StoredBinding,
  writeKodeConnectBindings,
} from "./kodeConnectBindingState.ts";
import * as KodeConnectTunnelStatusStore from "./KodeConnectTunnelStatus.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

export class KodeConnectHostError extends Schema.TaggedError<KodeConnectHostError>()(
  "KodeConnectHostError",
  {
    code: KodeConnectProblemCode,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return `Kode Connect host: ${this.code}.`;
  }
}

const isHostError = Schema.is(KodeConnectHostError);
const asHostError = (cause: unknown) =>
  isHostError(cause) ? cause : new KodeConnectHostError({ code: "service_unavailable", cause });
const same = (left: unknown, right: unknown) => stableStringify(left) === stableStringify(right);
const nowSeconds = Effect.map(Clock.currentTimeMillis, (ms) => Math.floor(ms / 1000));
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu;
const sha256Hex = (value: string) =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const validateHostTunnelCa = (caPem: string) =>
  Effect.try({
    try: () => {
      const blocks = [...caPem.matchAll(CERTIFICATE_BLOCK)];
      if (blocks.length === 0) throw new Error("Missing certificate block");
      return blocks.map(([block]) => new NodeCrypto.X509Certificate(block));
    },
    catch: (cause) => new KodeConnectHostError({ code: "identity_conflict", cause }),
  }).pipe(Effect.asVoid);

export class KodeConnectHost extends Context.Service<
  KodeConnectHost,
  {
    readonly state: () => Effect.Effect<KodeConnectHostState, KodeConnectHostError>;
    readonly setDevicePolicy: (
      input: typeof KodeConnectDevicePolicyInput.Type,
    ) => Effect.Effect<KodeConnectHostState, KodeConnectHostError>;
    readonly prepare: (
      input: typeof KodeConnectLinkChallenge.Type,
    ) => Effect.Effect<typeof KodeConnectProofEnvelope.Type, KodeConnectHostError>;
    readonly unlink: (
      bindingId: string,
    ) => Effect.Effect<KodeConnectHostState, KodeConnectHostError>;
    readonly command: (
      input: typeof KodeConnectProofEnvelope.Type,
      requestOrigin: string,
    ) => Effect.Effect<typeof KodeConnectProofEnvelope.Type, KodeConnectHostError>;
    readonly identity: (
      input: typeof KodeConnectRequest.Type,
      requestOrigin: string,
    ) => Effect.Effect<typeof KodeConnectProofEnvelope.Type, KodeConnectHostError>;
    readonly updateTunnelCa: (
      input: typeof KodeConnectProofEnvelope.Type,
    ) => Effect.Effect<KodeConnectHostState, KodeConnectHostError>;
    readonly bindingVersion: SubscriptionRef.SubscriptionRef<number>;
  }
>()("t3/cloud/KodeConnectHost") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const signingKey = yield* EnvironmentSigningKey;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const endpointRuntime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
  const signature = yield* Signature.Signature;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const tunnelStatusStore = yield* KodeConnectTunnelStatusStore.KodeConnectTunnelStatusStore;
  const environmentId = yield* environment.getEnvironmentId;
  const hostAudience = kodeConnectHostAudience(environmentId);
  const readHostIdentity = kodeConnectSigningIdentity(signingKey.publicKey).pipe(
    Effect.provideService(Digest.Digest, digest),
  );
  const bindingVersion = yield* SubscriptionRef.make(0);
  const read = () => readKodeConnectBindings(secrets);
  const write = (records: ReadonlyArray<StoredBinding>) =>
    writeKodeConnectBindings(secrets, records).pipe(
      Effect.tap(() => SubscriptionRef.update(bindingVersion, (version) => version + 1)),
    );
  const replace = (records: ReadonlyArray<StoredBinding>, record: StoredBinding) =>
    write(
      records.map((existing) =>
        existing.binding.bindingId === record.binding.bindingId ? record : existing,
      ),
    );
  const requireConnect = () =>
    ManagedLimits.allowsConnect(policy)
      ? Effect.void
      : Effect.fail(new KodeConnectHostError({ code: "connect_disabled" }));

  const sign = Effect.fn("KodeConnectHost.sign")(function* (
    serviceId: string,
    typ: string,
    claims: Readonly<Record<string, unknown>>,
  ) {
    const now = yield* nowSeconds;
    return {
      proof: yield* signingKey.sign({
        typ,
        payload: {
          iss: hostAudience,
          aud: serviceId,
          jti: yield* random.uuidV4(),
          iat: now,
          exp: now + KODE_CONNECT_PROOF_TTL_SECONDS,
          ...claims,
        },
      }),
    };
  });
  const verify = <A extends { readonly iat: number; readonly exp: number }>(
    schema: Schema.ConstraintDecoder<A>,
    input: Parameters<typeof verifyKodeConnectProof<A>>[1],
  ) =>
    verifyKodeConnectProof(schema, input).pipe(
      Effect.provideService(Signature.Signature, signature),
      Effect.provideService(Digest.Digest, digest),
      Effect.mapError((cause) => new KodeConnectHostError({ code: "invalid_token", cause })),
    );

  const state = Effect.fn("KodeConnectHost.state")(function* () {
    const records = yield* read();
    const current = records.at(-1);
    const tunnelStatus =
      current && current.state !== "revoked" && current.binding.hostTunnelUrl !== undefined
        ? tunnelStatusStore.read(current.binding.bindingId)
        : undefined;
    return {
      environmentId,
      hostIdentity: yield* readHostIdentity,
      officialBound:
        Option.isSome(yield* secrets.get(CLOUD_LINKED_USER_ID)) ||
        Option.isSome(yield* secrets.get(CLOUD_CLI_DESIRED_LINK_SECRET)),
      connectAllowed: ManagedLimits.allowsConnect(policy),
      ...(current?.state === "active" && current.binding.hostTunnelUrl
        ? { devicePolicy: yield* auth.connectDevicePolicy(current.binding.bindingId) }
        : {}),
      link: current
        ? { binding: current.binding, state: current.state, revocations: current.revocations }
        : null,
      ...(tunnelStatus ? { tunnelStatus } : {}),
    } satisfies KodeConnectHostState;
  }, Effect.mapError(asHostError));

  const setDevicePolicy: KodeConnectHost["Service"]["setDevicePolicy"] = Effect.fn(
    "KodeConnectHost.setDevicePolicy",
  )(
    function* (input) {
      yield* requireConnect();
      const current = (yield* read()).at(-1);
      if (
        current?.state !== "active" ||
        !current.binding.hostTunnelUrl ||
        current.binding.bindingId !== input.bindingId
      )
        return yield* new KodeConnectHostError({ code: "binding_conflict" });
      if (!(yield* auth.setConnectDevicePolicy(input)))
        return yield* new KodeConnectHostError({ code: "insufficient_scope" });
      return yield* state();
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  const prepare: KodeConnectHost["Service"]["prepare"] = Effect.fn("KodeConnectHost.prepare")(
    function* (input) {
      yield* requireConnect();
      const { binding } = input;
      const challenge = yield* verify(KodeConnectLinkChallengeClaims, {
        identity: binding.serviceIdentity,
        token: input.challenge,
        typ: KODE_CONNECT_PROOF_TYPES.challenge,
        issuer: binding.serviceId,
        audience: hostAudience,
        ttlSeconds: KODE_CONNECT_LINK_TTL_SECONDS,
      });
      if (challenge.hostTunnelCaPem !== input.hostTunnelCaPem) {
        return yield* new KodeConnectHostError({ code: "identity_conflict" });
      }
      if (input.hostTunnelCaPem !== undefined) {
        if (binding.hostTunnelUrl === undefined) {
          return yield* new KodeConnectHostError({ code: "identity_conflict" });
        }
        yield* validateHostTunnelCa(input.hostTunnelCaPem);
      }
      const hostIdentity = yield* readHostIdentity;
      const registeredHostIdentity = yield* kodeConnectSigningIdentity(
        binding.hostIdentity.publicKey,
      ).pipe(
        Effect.provideService(Digest.Digest, digest),
        Effect.mapError((cause) => new KodeConnectHostError({ code: "identity_conflict", cause })),
      );
      if (
        !same(challenge.binding, binding) ||
        challenge.transactionId !== input.transactionId ||
        binding.environmentId !== environmentId ||
        binding.hostIdentity.keyId !== hostIdentity.keyId ||
        registeredHostIdentity.keyId !== hostIdentity.keyId ||
        (binding.hostTunnelUrl !== undefined &&
          (new URL(binding.hostTunnelUrl).origin.replace(/^wss:/, "https:") !== binding.serviceId ||
            new URL(binding.endpoint.httpBaseUrl).origin !== binding.serviceId))
      ) {
        return yield* new KodeConnectHostError({ code: "identity_conflict" });
      }
      const records = yield* read();
      const current = records.find((record) => record.binding.bindingId === binding.bindingId);
      if (current) {
        if (
          current.state === "revoked" ||
          !same(current.binding, binding) ||
          current.transactionId !== input.transactionId ||
          current.challengeId !== challenge.jti ||
          current.hostTunnelCaPem !== input.hostTunnelCaPem
        ) {
          return yield* new KodeConnectHostError({ code: "binding_conflict" });
        }
      } else {
        if (
          records.some((record) => record.state !== "revoked") ||
          Option.isSome(yield* secrets.get(CLOUD_LINKED_USER_ID)) ||
          Option.isSome(yield* secrets.get(CLOUD_CLI_DESIRED_LINK_SECRET))
        ) {
          return yield* new KodeConnectHostError({ code: "binding_conflict" });
        }
        // Official credentials left after unlink must not carry trust into the new binding.
        yield* auth.revokeConnectSource({ subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT });
        yield* write([
          ...records,
          {
            binding,
            state: "pending",
            revocations: [],
            transactionId: input.transactionId,
            challengeId: challenge.jti,
            challengeExpiresAt: challenge.exp,
            ...(input.hostTunnelCaPem
              ? { hostTunnelCaPem: input.hostTunnelCaPem, hostTunnelCaVersion: 1 }
              : {}),
          },
        ]);
      }
      const hostTunnelCaSha256 = input.hostTunnelCaPem
        ? sha256Hex(input.hostTunnelCaPem)
        : undefined;
      return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.link, {
        binding,
        challengeId: challenge.jti,
        supportsHostTunnelCa: true,
        ...(hostTunnelCaSha256 ? { hostTunnelCaSha256 } : {}),
      });
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  const revoke = Effect.fn("KodeConnectHost.revoke")(function* (
    records: ReadonlyArray<StoredBinding>,
    record: StoredBinding,
    request: typeof KodeConnectRevocationRequest.Type,
  ) {
    const existing = record.revocations.find((item) => item.revocationId === request.revocationId);
    if (existing && !same(existing.target, request.target)) {
      return yield* new KodeConnectHostError({ code: "binding_conflict" });
    }
    const pending = {
      ...request,
      bindingId: record.binding.bindingId,
      status: "pending" as const,
    };
    const blocked = {
      ...record,
      state: request.target.kind === "device" ? record.state : ("revoked" as const),
      revocations: [
        ...record.revocations.filter((item) => item.revocationId !== request.revocationId),
        pending,
      ],
    };
    yield* replace(records, blocked);
    yield* auth.revokeConnectSource({
      subject: kodeConnectBindingSubject(record.binding.bindingId),
      ...(request.target.kind === "device"
        ? { proofKeyThumbprint: request.target.clientKeyThumbprint }
        : {}),
    });
    yield* replace(records, {
      ...blocked,
      revocations: [
        ...blocked.revocations.filter((item) => item.revocationId !== request.revocationId),
        { ...pending, status: "confirmed" },
      ],
    });
  }, Effect.uninterruptible);

  const unlink: KodeConnectHost["Service"]["unlink"] = Effect.fn("KodeConnectHost.unlink")(
    function* (bindingId) {
      const records = yield* read();
      const record = records.find((entry) => entry.binding.bindingId === bindingId);
      if (!record) return yield* new KodeConnectHostError({ code: "not_found" });
      const existing = record.revocations.find((item) => item.target.kind === "binding");
      yield* revoke(records, record, {
        revocationId: existing?.revocationId ?? (yield* random.uuidV4()),
        target: { kind: "binding" },
      });
      return yield* state();
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  const rememberCommand = Effect.fn("KodeConnectHost.rememberCommand")(function* (
    command: KodeConnectHostCommand,
  ) {
    const marker = yield* digest.digest(
      Digest.sha256,
      new TextEncoder().encode(
        [command.binding.serviceId, command.binding.bindingId, command.jti].join("\0"),
      ),
    );
    const fresh = yield* secrets
      .create(KODE_CONNECT_REPLAY_MARKER_PREFIX + Hex.encode(marker), Uint8Array.of(1))
      .pipe(
        Effect.as(true),
        Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.succeed(false)),
      );
    if (!fresh) return yield* new KodeConnectHostError({ code: "proof_replayed" });
  });

  const applyTunnelCaUpdate = Effect.fn("KodeConnectHost.applyTunnelCaUpdate")(function* (
    records: ReadonlyArray<StoredBinding>,
    record: StoredBinding,
    claims: Extract<KodeConnectHostCommand, { readonly operation: "update-tunnel-ca" }>,
  ) {
    if (record.state !== "active" || record.binding.hostTunnelUrl === undefined) {
      return yield* new KodeConnectHostError({ code: "binding_conflict" });
    }
    yield* validateHostTunnelCa(claims.hostTunnelCaPem);
    const currentSha256 = record.hostTunnelCaPem ? sha256Hex(record.hostTunnelCaPem) : undefined;
    const targetSha256 = sha256Hex(claims.hostTunnelCaPem);
    const currentVersion = record.hostTunnelCaVersion ?? (record.hostTunnelCaPem ? 1 : 0);
    if (currentSha256 === targetSha256) {
      if (claims.caVersion > currentVersion) {
        yield* replace(records, { ...record, hostTunnelCaVersion: claims.caVersion });
      }
      return {
        hostTunnelCaSha256: targetSha256,
        caVersion: Math.max(currentVersion, claims.caVersion),
      };
    }
    if (claims.caVersion <= currentVersion || claims.previousCaSha256 !== currentSha256) {
      return yield* new KodeConnectHostError({ code: "binding_conflict" });
    }
    yield* replace(records, {
      ...record,
      hostTunnelCaPem: claims.hostTunnelCaPem,
      hostTunnelCaVersion: claims.caVersion,
    });
    return { hostTunnelCaSha256: targetSha256, caVersion: claims.caVersion };
  });

  const command: KodeConnectHost["Service"]["command"] = Effect.fn("KodeConnectHost.command")(
    function* (input, requestOrigin) {
      const unverified = yield* decodeRelayJwt(input.proof).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(KodeConnectHostCommand)),
        Effect.mapError((cause) => new KodeConnectHostError({ code: "invalid_token", cause })),
      );
      const records = yield* read();
      const record = records.find(
        (entry) => entry.binding.bindingId === unverified.binding.bindingId,
      );
      if (!record) return yield* new KodeConnectHostError({ code: "not_found" });
      const { binding } = record;
      const claims = yield* verify(KodeConnectHostCommand, {
        identity: binding.serviceIdentity,
        token: input.proof,
        typ: KODE_CONNECT_PROOF_TYPES.command,
        issuer: binding.serviceId,
        audience: hostAudience,
        ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
      });
      const hostIdentity = yield* readHostIdentity;
      if (
        !same(claims.binding, binding) ||
        binding.hostIdentity.keyId !== hostIdentity.keyId ||
        requestOrigin !== binding.endpoint.httpBaseUrl
      ) {
        return yield* new KodeConnectHostError({ code: "identity_conflict" });
      }
      // CA updates use the persisted CA and version for ordering, so a lost receipt can be retried.
      if (claims.operation !== "update-tunnel-ca") yield* rememberCommand(claims);
      const receipt = { binding, requestId: claims.jti, operation: claims.operation };
      switch (claims.operation) {
        case "activate": {
          yield* requireConnect();
          if (
            record.state === "revoked" ||
            (record.state === "pending" && record.challengeExpiresAt <= (yield* nowSeconds))
          ) {
            return yield* new KodeConnectHostError({ code: "binding_conflict" });
          }
          if (record.state === "pending") yield* replace(records, { ...record, state: "active" });
          return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.receipt, {
            ...receipt,
            state: "active",
          });
        }
        case "health":
          return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.receipt, {
            ...receipt,
            state: record.state,
          });
        case "revoke": {
          yield* revoke(records, record, {
            revocationId: claims.revocationId,
            target: claims.target,
          });
          return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.receipt, {
            ...receipt,
            revocationId: claims.revocationId,
            target: claims.target,
            status: "confirmed",
          });
        }
        case "mint": {
          yield* requireConnect();
          if (record.state !== "active")
            return yield* new KodeConnectHostError({ code: "environment_access_denied" });
          if (
            record.revocations.some(
              ({ target }) =>
                target.kind === "device" &&
                target.clientKeyThumbprint === claims.clientKeyThumbprint,
            )
          ) {
            return yield* new KodeConnectHostError({ code: "device_revoked" });
          }
          const deadline = DateTime.makeUnsafe(claims.grantNotAfter);
          if (
            deadline.epochMilliseconds <= (yield* Clock.currentTimeMillis) ||
            deadline.epochMilliseconds <= claims.iat * 1000 ||
            deadline.epochMilliseconds >
              (claims.iat + KODE_CONNECT_MAX_GRANT_SECONDS - KODE_CONNECT_CLOCK_SKEW_SECONDS) * 1000
          ) {
            return yield* new KodeConnectHostError({ code: "invalid_request" });
          }
          const currentSettings = yield* settings.getSettings;
          const issued = yield* auth.issueConnectCredential({
            proofKeyThumbprint: claims.clientKeyThumbprint,
            requireApproval:
              binding.hostTunnelUrl !== undefined || currentSettings.requireConnectDeviceApproval,
            binding: {
              id: binding.bindingId,
              relayed: binding.hostTunnelUrl !== undefined,
              grantNotAfter: DateTime.toUtc(deadline),
            },
          });
          if (!issued.grantNotAfter)
            return yield* new KodeConnectHostError({ code: "service_unavailable" });
          return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.receipt, {
            ...receipt,
            clientKeyThumbprint: claims.clientKeyThumbprint,
            nonce: claims.nonce,
            environmentId,
            bindingId: binding.bindingId,
            hostKeyId: hostIdentity.keyId,
            endpoint: binding.endpoint,
            credential: issued.credential,
            expiresAt: DateTime.formatIso(issued.expiresAt),
            grantNotAfter: DateTime.formatIso(issued.grantNotAfter),
          });
        }
        case "update-tunnel-ca": {
          const applied = yield* applyTunnelCaUpdate(records, record, claims);
          return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.receipt, {
            ...receipt,
            hostTunnelCaSha256: applied.hostTunnelCaSha256,
            caVersion: applied.caVersion,
          });
        }
      }
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  const updateTunnelCa: KodeConnectHost["Service"]["updateTunnelCa"] = Effect.fn(
    "KodeConnectHost.updateTunnelCa",
  )(
    function* (input) {
      const unverified = yield* decodeRelayJwt(input.proof).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(KodeConnectHostCommand)),
        Effect.mapError((cause) => new KodeConnectHostError({ code: "invalid_token", cause })),
      );
      if (unverified.operation !== "update-tunnel-ca") {
        return yield* new KodeConnectHostError({ code: "invalid_token" });
      }
      const records = yield* read();
      const record = records.find(
        (entry) => entry.binding.bindingId === unverified.binding.bindingId,
      );
      if (!record) return yield* new KodeConnectHostError({ code: "not_found" });
      const { binding } = record;
      const claims = yield* verify(KodeConnectHostCommand, {
        identity: binding.serviceIdentity,
        token: input.proof,
        typ: KODE_CONNECT_PROOF_TYPES.command,
        issuer: binding.serviceId,
        audience: hostAudience,
        ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
      });
      if (claims.operation !== "update-tunnel-ca") {
        return yield* new KodeConnectHostError({ code: "invalid_token" });
      }
      const hostIdentity = yield* readHostIdentity;
      if (!same(claims.binding, binding) || binding.hostIdentity.keyId !== hostIdentity.keyId) {
        return yield* new KodeConnectHostError({ code: "identity_conflict" });
      }
      yield* applyTunnelCaUpdate(records, record, claims);
      return yield* state();
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  const identity: KodeConnectHost["Service"]["identity"] = Effect.fn("KodeConnectHost.identity")(
    function* (input, requestOrigin) {
      yield* requireConnect();
      const record = (yield* read()).at(-1);
      if (!record || record.state !== "active" || record.binding.bindingId !== input.bindingId) {
        return yield* new KodeConnectHostError({ code: "not_found" });
      }
      const { binding } = record;
      const hostIdentity = yield* readHostIdentity;
      if (
        binding.hostIdentity.keyId !== hostIdentity.keyId ||
        requestOrigin !== binding.endpoint.httpBaseUrl
      )
        return yield* new KodeConnectHostError({ code: "identity_conflict" });
      return yield* sign(binding.serviceId, KODE_CONNECT_PROOF_TYPES.identity, {
        environmentId,
        bindingId: input.bindingId,
        hostKeyId: hostIdentity.keyId,
        endpoint: binding.endpoint,
        nonce: input.nonce,
      });
    },
    endpointRuntime.withLinkStateLock,
    Effect.mapError(asHostError),
  );

  // Finish a durable revocation interrupted by a process stop before serving credentials again.
  yield* endpointRuntime.withLinkStateLock(
    Effect.gen(function* () {
      const records = yield* read();
      for (const record of records) {
        for (const pending of record.revocations.filter((item) => item.status === "pending")) {
          const fresh = yield* read();
          yield* revoke(
            fresh,
            fresh.find((entry) => entry.binding.bindingId === record.binding.bindingId)!,
            pending,
          );
        }
      }
      if (!ManagedLimits.allowsConnect(policy)) {
        const fresh = yield* read();
        for (const record of fresh.filter((entry) => entry.state !== "revoked")) {
          yield* revoke(fresh, record, {
            revocationId: yield* random.uuidV4(),
            target: { kind: "binding" },
          });
        }
      }
    }),
  );

  return KodeConnectHost.of({
    state,
    setDevicePolicy,
    prepare,
    unlink,
    command,
    identity,
    updateTunnelCa,
    bindingVersion,
  });
});

export const layer = Layer.effect(KodeConnectHost, make).pipe(
  Layer.provideMerge(KodeConnectTunnelStatusStore.layer),
);
