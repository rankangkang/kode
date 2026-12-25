import {
  KODE_CONNECT_HOST_PATH,
  KodeConnectHostState,
  type KodeConnectDevicePolicyInput,
  KodeConnectLinkChallenge,
  KodeConnectProofEnvelope,
  KodeConnectProblem,
  type KodeConnectTunnelCaUpdate,
} from "@t3tools/contracts/kode-connect";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { ConnectionBlockedError } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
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
  path: "/link" | "/device-policy" | "/tunnel-ca";
  bindingId?: string;
  payload?:
    | typeof KodeConnectLinkChallenge.Type
    | typeof KodeConnectDevicePolicyInput.Type
    | KodeConnectTunnelCaUpdate;
  decode: (value: unknown) => Effect.Effect<A, Schema.SchemaError>;
  expectedBaseUrl?: string;
}) {
  const path = KODE_CONNECT_HOST_PATH + input.path;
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
      if (input.expectedBaseUrl !== undefined && baseUrl !== input.expectedBaseUrl) {
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          detail:
            "The host route changed while refreshing its tunnel certificate. Connect through a local, direct, or SSH route and try again.",
        });
      }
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
          ? input.path === "/tunnel-ca"
            ? "The host binding is not active for tunnel certificate updates. Your existing binding was kept."
            : "Unlink the host from its current Connect service first."
          : problem.code === "connect_disabled"
            ? "Connect is disabled by the host's administrator."
            : "The host did not authorize the requested Connect operation.",
    });
  }
  return yield* input.decode(response.body).pipe(Effect.mapError(invalid));
});

export const requireIndependentHostRoute = Effect.fn("KodeConnectHostAdmin.independentRoute")(
  function* () {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
    if (prepared === null || prepared.target._tag === "KodeConnectConnectionTarget") {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        detail:
          "Tunnel certificate refresh requires an active local, direct, or SSH connection to this host; the Kode Connect relay cannot submit host administration requests. Run `kode connect refresh-tunnel-ca-v1` on the host instead.",
      });
    }
    return prepared;
  },
);

export const readHostLink = hostAdminRequest({
  method: "GET",
  path: "/link",
  decode: decodeHostState,
});
export const setHostDevicePolicy = (payload: typeof KodeConnectDevicePolicyInput.Type) =>
  hostAdminRequest({ method: "POST", path: "/device-policy", decode: decodeHostState, payload });
export const prepareHostLink = (payload: typeof KodeConnectLinkChallenge.Type) =>
  hostAdminRequest({ method: "POST", path: "/link", decode: decodeProof, payload });
export const unlinkHostLocally = (bindingId: string) =>
  hostAdminRequest({ method: "DELETE", path: "/link", decode: decodeHostState, bindingId });
export const updateHostTunnelCa = Effect.fn("KodeConnectHostAdmin.updateTunnelCa")(function* (
  payload: KodeConnectTunnelCaUpdate,
) {
  const prepared = yield* requireIndependentHostRoute();
  return yield* hostAdminRequest({
    method: "POST",
    path: "/tunnel-ca",
    decode: decodeHostState,
    payload,
    expectedBaseUrl: prepared.httpBaseUrl,
  });
});
