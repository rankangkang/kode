import {
  KODE_CONNECT_HOST_PATH,
  KodeConnectHostState,
  type KodeConnectDevicePolicyInput,
  KodeConnectLinkChallenge,
  KodeConnectProofEnvelope,
  KodeConnectProblem,
} from "@t3tools/contracts/kode-connect";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ConnectionBlockedError } from "../connection/model.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { executeConnectedEnvironmentRawRequest } from "../state/environmentHttpAuth.ts";

const decodeProblem = Schema.decodeUnknownEffect(KodeConnectProblem);
const decodeHostState = Schema.decodeUnknownEffect(KodeConnectHostState);
const decodeProof = Schema.decodeUnknownEffect(KodeConnectProofEnvelope);

const invalid = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The Kode Connect host returned an invalid binding response.",
  });

const hostAdminRequest = Effect.fn("KodeConnectHostAdmin.request")(function* <A>(input: {
  method: "GET" | "POST" | "DELETE";
  bindingId?: string;
  payload?: typeof KodeConnectLinkChallenge.Type | typeof KodeConnectDevicePolicyInput.Type;
  decode: (value: unknown) => Effect.Effect<A, Schema.SchemaError>;
}) {
  const path =
    KODE_CONNECT_HOST_PATH +
    (input.payload && "policy" in input.payload ? "/device-policy" : "/link");
  const query = input.bindingId ? "?bindingId=" + encodeURIComponent(input.bindingId) : "";
  const url = (origin: string) => environmentEndpointUrl(origin, path) + query;
  const response = yield* executeConnectedEnvironmentRawRequest<
    { status: number; body: unknown },
    unknown,
    HttpClient.HttpClient
  >({
    method: input.method,
    url,
    timeoutMs: 10_000,
    isUnauthorizedResponse: (response) => response.status === 401,
    request: Effect.fnUntraced(function* ({ baseUrl, headers }) {
      const client = yield* HttpClient.HttpClient;
      const base = HttpClientRequest.make(input.method)(url(baseUrl), { headers: { ...headers } });
      const request = input.payload ? yield* HttpClientRequest.bodyJson(base, input.payload) : base;
      const response = yield* client.execute(request);
      return { status: response.status, body: yield* response.json };
    }),
  });
  if (response.status !== 200) {
    const problem = yield* decodeProblem(response.body).pipe(Effect.mapError(invalid));
    return yield* new ConnectionBlockedError({
      reason: response.status === 403 ? "permission" : "configuration",
      detail:
        problem.code === "binding_conflict"
          ? "Unlink the host from its current Connect service first."
          : problem.code === "connect_disabled"
            ? "Connect is disabled by the host's administrator."
            : "The host did not authorize the requested Connect operation.",
    });
  }
  return yield* input.decode(response.body).pipe(Effect.mapError(invalid));
});

export const readHostLink = hostAdminRequest({ method: "GET", decode: decodeHostState });
export const setHostDevicePolicy = (payload: typeof KodeConnectDevicePolicyInput.Type) =>
  hostAdminRequest({ method: "POST", decode: decodeHostState, payload });
export const prepareHostLink = (payload: typeof KodeConnectLinkChallenge.Type) =>
  hostAdminRequest({ method: "POST", decode: decodeProof, payload });
export const unlinkHostLocally = (bindingId: string) =>
  hostAdminRequest({ method: "DELETE", decode: decodeHostState, bindingId });
