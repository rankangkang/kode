import {
  AuthAccessWriteScope,
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import {
  KODE_CONNECT_HOST_PATH,
  KodeConnectLinkChallenge,
  KodeConnectDevicePolicyInput,
  KodeConnectProblem,
  KodeConnectProofEnvelope,
  KodeConnectRequest,
} from "@t3tools/contracts/kode-connect";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { requestEndpointBase, requestUrl } from "../requestUrl.ts";
import * as Host from "./KodeConnectHost.ts";

const isBindingId = Schema.is(KodeConnectRequest.fields.bindingId);
const noStore = { "cache-control": "no-store" };
const statuses = {
  invalid_request: 400,
  invalid_token: 401,
  invalid_dpop_proof: 401,
  use_dpop_nonce: 401,
  insufficient_scope: 403,
  environment_access_denied: 403,
  not_found: 404,
  binding_conflict: 409,
  identity_conflict: 409,
  snapshot_expired: 409,
  proof_replayed: 409,
  device_revoked: 403,
  connect_disabled: 403,
  rate_limited: 429,
  host_unreachable: 503,
  service_unavailable: 503,
} as const;

const problem = (error: Host.KodeConnectHostError) =>
  HttpServerResponse.jsonUnsafe(
    {
      type: `urn:kode-connect:problem:${error.code}`,
      title: error.message,
      code: error.code,
      status: statuses[error.code],
    } satisfies typeof KodeConnectProblem.Type,
    {
      status: statuses[error.code],
      headers: {
        ...noStore,
        "content-type": "application/problem+json",
        ...(statuses[error.code] === 503 ? { "retry-after": "5" } : {}),
      },
    },
  );

const respond = <A, R>(effect: Effect.Effect<A, Host.KodeConnectHostError, R>) =>
  effect.pipe(
    Effect.map((value) => HttpServerResponse.jsonUnsafe(value, { headers: noStore })),
    Effect.catchTags({ KodeConnectHostError: (error) => Effect.succeed(problem(error)) }),
  );

const readJson = Effect.fn("KodeConnectHost.readJson")(function* <A>(
  schema: Schema.ConstraintDecoder<A>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const limit = 64 * 1024;
  if (Number(request.headers["content-length"] ?? 0) > limit) {
    return yield* new Host.KodeConnectHostError({ code: "invalid_request" });
  }
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError((cause) => new Host.KodeConnectHostError({ code: "invalid_request", cause })),
  );
});

const requireScopes = Effect.fn("KodeConnectHost.requireScopes")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const principal = yield* auth.authenticateHttpRequest(request).pipe(
    Effect.mapError(
      (cause) =>
        new Host.KodeConnectHostError({
          code: EnvironmentAuth.isServerAuthCredentialError(cause)
            ? "invalid_token"
            : "service_unavailable",
          cause,
        }),
    ),
  );
  if (!scopes.every((scope) => principal.scopes.includes(scope))) {
    return yield* new Host.KodeConnectHostError({ code: "insufficient_scope" });
  }
});

const origin = Effect.fn("KodeConnectHost.requestOrigin")(function* () {
  const endpointBase = requestEndpointBase(yield* HttpServerRequest.HttpServerRequest);
  if (Option.isNone(endpointBase)) {
    return yield* new Host.KodeConnectHostError({ code: "invalid_request" });
  }
  return endpointBase.value;
});

export const layer = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    `${KODE_CONNECT_HOST_PATH}/device-policy`,
    respond(
      Effect.gen(function* () {
        yield* requireScopes([AuthRelayConfigureScope, AuthRelayWriteScope, AuthAccessWriteScope]);
        const input = yield* readJson(KodeConnectDevicePolicyInput);
        return yield* (yield* Host.KodeConnectHost).setDevicePolicy(input);
      }),
    ),
  ),
  HttpRouter.add(
    "GET",
    `${KODE_CONNECT_HOST_PATH}/link`,
    respond(
      Effect.gen(function* () {
        yield* requireScopes([AuthRelayReadScope]);
        return yield* (yield* Host.KodeConnectHost).state();
      }),
    ),
  ),
  HttpRouter.add(
    "POST",
    `${KODE_CONNECT_HOST_PATH}/link`,
    respond(
      Effect.gen(function* () {
        yield* requireScopes([AuthRelayConfigureScope, AuthRelayWriteScope]);
        const input = yield* readJson(KodeConnectLinkChallenge);
        return yield* (yield* Host.KodeConnectHost).prepare(input);
      }),
    ),
  ),
  HttpRouter.add(
    "DELETE",
    `${KODE_CONNECT_HOST_PATH}/link`,
    respond(
      Effect.gen(function* () {
        yield* requireScopes([AuthRelayWriteScope]);
        const url = requestUrl(yield* HttpServerRequest.HttpServerRequest);
        const bindingId = Option.isSome(url) ? url.value.searchParams.get("bindingId") : null;
        if (!isBindingId(bindingId)) {
          return yield* new Host.KodeConnectHostError({ code: "invalid_request" });
        }
        return yield* (yield* Host.KodeConnectHost).unlink(bindingId);
      }),
    ),
  ),
  HttpRouter.add(
    "POST",
    `${KODE_CONNECT_HOST_PATH}/command`,
    respond(
      Effect.gen(function* () {
        const input = yield* readJson(KodeConnectProofEnvelope);
        return yield* (yield* Host.KodeConnectHost).command(input, yield* origin());
      }),
    ),
  ),
  HttpRouter.add(
    "POST",
    `${KODE_CONNECT_HOST_PATH}/tunnel-ca`,
    respond(
      Effect.gen(function* () {
        yield* requireScopes([AuthRelayConfigureScope, AuthRelayWriteScope]);
        const input = yield* readJson(KodeConnectProofEnvelope);
        return yield* (yield* Host.KodeConnectHost).updateTunnelCa(input);
      }),
    ),
  ),
  HttpRouter.add(
    "POST",
    `${KODE_CONNECT_HOST_PATH}/identity`,
    respond(
      Effect.gen(function* () {
        const input = yield* readJson(KodeConnectRequest);
        return yield* (yield* Host.KodeConnectHost).identity(input, yield* origin());
      }),
    ),
  ),
);
