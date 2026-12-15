import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import {
  KODE_CONNECT_HOST_PATH,
  KodeConnectEndpoint,
  KodeConnectOrigin,
  KodeConnectHostState,
  KodeConnectProofEnvelope,
  KodeConnectProblem,
} from "@t3tools/contracts/kode-connect";
import {
  discoverKodeConnect,
  makeKodeConnectClient,
  type KodeConnectService,
} from "@t3tools/client-runtime/connect/v1";
import {
  prepareConnectAuthorization,
  readConnectAuthorizationResponse,
  exchangeConnectAuthorization,
  discoverConnectOAuthProfile,
  revokeConnectOAuth,
} from "@t3tools/client-runtime/connect/oauth";
import { DpopProof } from "@t3tools/client-runtime/relay";
import { reserveConnectLoopback } from "@t3tools/shared/connectLoopback";
import * as Console from "effect/Console";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Signature from "effect/crypto/Signature";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import { Prompt } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { readKodeConnectBindings } from "../cloud/kodeConnectBindingState.ts";
import { CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import { CLOUD_CLI_DESIRED_LINK_SECRET } from "../cloud/CliState.ts";

class KodeConnectCliError extends Schema.TaggedError<KodeConnectCliError>()("KodeConnectCliError", {
  message: Schema.String,
}) {}
const decodeOrigin = Schema.decodeEffect(KodeConnectOrigin);
const decodeEndpoint = Schema.decodeEffect(KodeConnectEndpoint);
const decodeProblem = Schema.decodeUnknownEffect(KodeConnectProblem);
const decodeHostState = Schema.decodeUnknownEffect(KodeConnectHostState);
const decodeProof = Schema.decodeUnknownEffect(KodeConnectProofEnvelope);

const failure = (message: string) => new KodeConnectCliError({ message });

export const cryptoLayer = Layer.merge(Digest.layerWebCrypto, Signature.layerWebCrypto);

export const discover = Effect.fn("cli.kodeConnect.discover")(function* (origin: string) {
  const confirmedOrigin = yield* decodeOrigin(origin);
  const service = yield* discoverKodeConnect(confirmedOrigin, "cli");
  yield* discoverConnectOAuthProfile(service);
  return service;
});

const hostAdmin = Effect.fn("cli.kodeConnect.hostAdmin")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const state = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(state))
    return yield* failure("Start this Kode host first, then run the Connect command again.");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* Effect.acquireRelease(
    auth.issueSession({ scopes, subject: "cli", label: "t3 cli", ttl: Duration.minutes(2) }),
    ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore),
  );
  const http = yield* HttpClient.HttpClient;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const request = Effect.fn("cli.kodeConnect.hostRequest")(function* <A>(
    method: "GET" | "POST" | "DELETE",
    decode: (value: unknown) => Effect.Effect<A, Schema.SchemaError>,
    input?: { bindingId?: string; body?: unknown },
  ) {
    const url =
      state.value.origin +
      KODE_CONNECT_HOST_PATH +
      "/link" +
      (input?.bindingId ? "?bindingId=" + encodeURIComponent(input.bindingId) : "");
    const base = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.bearerToken(session.token),
    );
    const req = input?.body ? yield* HttpClientRequest.bodyJson(base, input.body) : base;
    const response = yield* http
      .execute(req)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.timeout("10 seconds"),
      );
    const body = yield* response.json;
    if (response.status !== 200) {
      const parsed = yield* decodeProblem(body);
      return yield* failure("Host refused Connect operation: " + parsed.code);
    }
    return yield* decode(body);
  });
  const status = request("GET", decodeHostState).pipe(
    Effect.filterOrFail(
      (host) => host.environmentId === environmentId,
      () => failure("The running host identity does not match this local installation."),
    ),
  );
  return { status, request };
});

const readStatus = hostAdmin([AuthRelayReadScope]).pipe(
  Effect.flatMap((host) => host.status),
  Effect.scoped,
);

export const status = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const records = yield* readKodeConnectBindings(secrets);
  const latest = records.at(-1);
  const config = yield* ServerConfig.ServerConfig;
  const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
  const live = Option.isSome(running) ? yield* readStatus : null;
  return {
    provider: "kode-connect",
    officialLinked: Option.isSome(yield* secrets.get(CLOUD_LINKED_USER_ID)),
    officialDesired: Option.isSome(yield* secrets.get(CLOUD_CLI_DESIRED_LINK_SECRET)),
    host: live,
    link: live
      ? live.link
      : latest
        ? { binding: latest.binding, state: latest.state, revocations: latest.revocations }
        : null,
  };
});

type LoginOptions = { headless: boolean; callbackPort: number; owner: Option.Option<string> };
const login = Effect.fn("cli.kodeConnect.login")(function* (
  service: KodeConnectService,
  options: LoginOptions,
) {
  const headless =
    options.headless ||
    !process.stdin.isTTY ||
    Option.isSome(yield* Config.String("SSH_CONNECTION").pipe(Config.option));
  if (headless && Option.isNone(options.owner))
    return yield* failure("Headless binding requires --owner with the expected account subject.");
  const signature = yield* Signature.Signature;
  const keyPair = yield* signature.generateKeyPair(Signature.ecdsaP256);
  const bytes = yield* Signature.toBytes(keyPair.publicKey);
  const key: DpopProof.DpopProofKey = {
    publicJwk: {
      kty: "EC",
      crv: "P-256",
      x: Base64Url.encode(bytes.slice(1, 33)),
      y: Base64Url.encode(bytes.slice(33, 65)),
    },
    sign: (data) =>
      signature
        .sign(keyPair.privateKey, data)
        .pipe(
          Effect.mapError(
            (cause) =>
              new DpopProof.DpopProofError({ cause, message: "Could not sign the Connect proof." }),
          ),
        ),
  };
  const listener = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => reserveConnectLoopback(options.callbackPort),
      catch: () => failure("Could not reserve the Connect loopback callback."),
    }),
    (listener) => Effect.sync(listener.cancel),
  );
  const authorization = yield* prepareConnectAuthorization({
    service,
    key,
    platform: "cli",
    redirectUri: listener.redirectUri,
  });
  yield* Console.log(
    "Open this URL in a browser on this machine (or forward the loopback port over SSH):\n" +
      authorization.authorizationUrl,
  );
  yield* Console.log(
    "Callback: " + listener.redirectUri + "\nWaiting for sign-in; Ctrl+C cancels.",
  );
  const callback = yield* Effect.tryPromise({
    try: () =>
      listener.receive(
        authorization.authorizationUrl,
        service.version.authentication.issuer,
        async () => true,
      ),
    catch: () => failure("Connect sign-in was cancelled, expired, or could not finish."),
  });
  const response = readConnectAuthorizationResponse(callback, {
    state: authorization.state,
    issuer: service.version.authentication.issuer,
    redirectUri: listener.redirectUri,
  });
  if (response?.type !== "code") return yield* failure("Connect sign-in was not authorized.");
  const profile = yield* discoverConnectOAuthProfile(service);
  if (
    profile.tokenEndpoint !== authorization.profile.tokenEndpoint ||
    profile.revocationEndpoint !== authorization.profile.revocationEndpoint
  )
    return yield* failure("The Connect authorization server changed during login.");
  const token = yield* exchangeConnectAuthorization({
    service,
    platform: "cli",
    profile,
    key,
    code: response.code,
    verifier: authorization.verifier,
    redirectUri: listener.redirectUri,
  });
  yield* Effect.addFinalizer(() =>
    Effect.all([
      revokeConnectOAuth({
        service,
        platform: "cli",
        profile,
        token: token.refreshToken,
        hint: "refresh_token",
      }),
      revokeConnectOAuth({
        service,
        platform: "cli",
        profile,
        token: token.accessToken,
        hint: "access_token",
      }),
    ]).pipe(Effect.ignore),
  );
  const client = yield* makeKodeConnectClient({ service, key, accessToken: token.accessToken });
  yield* Console.log("Signed in as " + client.session.subject + " (" + client.session.issuer + ")");
  if (Option.isSome(options.owner) && options.owner.value !== client.session.subject)
    return yield* failure("The returned account does not match --owner.");
  if (
    Option.isNone(options.owner) &&
    !(yield* Prompt.run(
      Prompt.Confirm({
        message: "Use this Connect account to manage this host?",
        initial: false,
      }),
    ))
  )
    return yield* failure("Connect operation cancelled.");
  return client;
});

export const link = Effect.fn("cli.kodeConnect.link")(function* (
  input: LoginOptions & {
    service: string;
    serviceKey: string;
    endpoint: Option.Option<string>;
    label: string;
  },
) {
  const initial = yield* status;
  if (
    initial.officialLinked ||
    initial.officialDesired ||
    (initial.link && initial.link.state !== "revoked")
  )
    return yield* failure("Unlink this host from its current Connect service first.");
  const host = initial.host;
  if (!host) return yield* failure("Start the Kode host before linking it.");
  if (host.connectAllowed === false)
    return yield* failure("Connect is disabled by the host administrator.");
  const service = yield* discover(input.service);
  if (service.discovery.signingIdentity.keyId !== input.serviceKey)
    return yield* failure("The service signing key does not match --service-key.");
  const endpoint = Option.isSome(input.endpoint)
    ? yield* decodeEndpoint({
        httpBaseUrl: input.endpoint.value,
        wsBaseUrl: input.endpoint.value.replace(/^https:/, "wss:"),
      })
    : undefined;
  if (endpoint === undefined && service.version.hostTunnelUrl === undefined) {
    return yield* failure(
      "This Connect service does not advertise host-tunnel-v1; pass --endpoint explicitly.",
    );
  }
  yield* Console.log(
    "Binding host " +
      host.environmentId +
      " (" +
      host.hostIdentity.keyId +
      ") to " +
      input.service +
      (endpoint ? " at " + endpoint.httpBaseUrl : " via host-tunnel-v1"),
  );
  const client = yield* login(service, input);
  const admin = yield* hostAdmin([
    AuthRelayReadScope,
    AuthRelayWriteScope,
    AuthRelayConfigureScope,
  ]);
  const current = yield* admin.status;
  if (
    current.hostIdentity.keyId !== host.hostIdentity.keyId ||
    (current.link && current.link.state !== "revoked")
  )
    return yield* failure("The host binding changed during sign-in. Inspect the current status.");
  const challenge = yield* client.challengeLink({
    environmentId: current.environmentId,
    hostIdentity: current.hostIdentity,
    ...(endpoint ? { endpoint } : {}),
    label: input.label,
  });
  const proof = yield* admin
    .request("POST", decodeProof, { body: challenge })
    .pipe(Effect.tapError(() => client.unlinkHost(challenge.binding).pipe(Effect.ignore)));
  const readActiveBinding = () =>
    admin.request("GET", decodeHostState).pipe(
      Effect.map((state) =>
        state.link?.binding.bindingId === challenge.binding.bindingId &&
        state.link.state === "active"
          ? state.link.binding
          : null,
      ),
      Effect.orElseSucceed(() => null),
    );
  const rollbackIfPending = Effect.gen(function* () {
    const state = yield* admin
      .request("GET", decodeHostState)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      state?.link?.binding.bindingId === challenge.binding.bindingId &&
      state.link.state === "active"
    ) {
      return;
    }
    yield* admin
      .request("DELETE", decodeHostState, { bindingId: challenge.binding.bindingId })
      .pipe(Effect.ignore);
    yield* client.unlinkHost(challenge.binding).pipe(Effect.ignore);
  });
  const completeWithTunnelRetry = Effect.gen(function* () {
    const maxAttempts = challenge.binding.hostTunnelUrl ? 4 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const outcome = yield* client.completeLink(challenge, proof).pipe(Effect.result);
      if (outcome._tag === "Success") return outcome.success;
      // An earlier POST may have timed out on the client after activating on the service.
      const alreadyActive = yield* readActiveBinding();
      if (alreadyActive) return { binding: alreadyActive };
      const retryable =
        attempt < maxAttempts &&
        typeof outcome.failure === "object" &&
        outcome.failure !== null &&
        "code" in outcome.failure &&
        (outcome.failure.code === "host_unreachable" ||
          outcome.failure.code === "service_unavailable" ||
          outcome.failure.code === "unavailable");
      if (!retryable) {
        return yield* outcome.failure;
      }
      yield* Effect.sleep(`${attempt * 500} millis`);
      const activeAfterWait = yield* readActiveBinding();
      if (activeAfterWait) return { binding: activeAfterWait };
    }
    return yield* failure("Failed to complete Kode Connect link.");
  });
  const linked = yield* completeWithTunnelRetry.pipe(
    Effect.tapError(() => rollbackIfPending),
    Effect.onInterrupt(() => rollbackIfPending),
  );
  yield* Console.log(
    "Linked " +
      linked.binding.environmentId +
      " to " +
      linked.binding.serviceId +
      " (" +
      linked.binding.bindingId +
      ") at " +
      linked.binding.endpoint.httpBaseUrl,
  );
}, Effect.scoped);

export const unlink = Effect.fn("cli.kodeConnect.unlink")(function* (
  options: LoginOptions & { remote: boolean },
) {
  const binding = yield* Effect.gen(function* () {
    const host = yield* hostAdmin([AuthRelayReadScope, AuthRelayWriteScope]);
    const state = yield* host.status;
    if (!state.link) return null;
    yield* host.request("DELETE", decodeHostState, {
      bindingId: state.link.binding.bindingId,
    });
    return state.link.binding;
  }).pipe(Effect.scoped);
  if (!binding) return yield* Console.log("No Kode Connect V1 host binding.");
  yield* Console.log("Local binding revoked: " + binding.bindingId);
  if (!options.remote)
    return yield* Console.log(
      "The service may still show this host. Use unlink-v1 --remote to confirm remote unlink.",
    );
  const service = yield* discover(binding.serviceId);
  if (service.discovery.signingIdentity.keyId !== binding.serviceIdentity.keyId)
    return yield* failure("Remote identity changed. Local revocation is still in effect.");
  const client = yield* login(service, { ...options, owner: Option.some(binding.owner.subject) });
  if (!client.ownsBinding(binding))
    return yield* failure("The remote account does not own this binding.");
  const result = yield* client.unlinkHost(binding);
  yield* Console.log(
    result.revocations.some(
      (revocation) => revocation.target.kind === "binding" && revocation.status === "confirmed",
    )
      ? "Remote unlink confirmed."
      : "The service revoked the binding and local access is disabled. The service is still waiting for the host to acknowledge revocation.",
  );
}, Effect.scoped);
