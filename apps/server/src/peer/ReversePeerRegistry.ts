import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import { REVERSE_PEER_ORIGIN, type ReversePeerRequest } from "@t3tools/contracts/reversePeer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ReversePeerChannel } from "./ReversePeerChannel.ts";

interface Tunnel {
  readonly channel: ReversePeerChannel;
  readonly httpClient: HttpClient.HttpClient;
  readonly send: (frame: ReversePeerRequest) => void;
  readonly disconnect: () => void;
  readonly sessionId: AuthSessionId;
  ready: boolean;
}

export class ReversePeerRegistry extends Context.Service<
  ReversePeerRegistry,
  {
    readonly connect: (
      environmentId: EnvironmentId,
      sessionId: AuthSessionId,
      send: Tunnel["send"],
      disconnect: () => void,
    ) => Effect.Effect<Tunnel | undefined, never, Scope.Scope>;
    readonly activate: (
      environmentId: EnvironmentId,
      tunnel: Tunnel,
    ) => Effect.Effect<void, PeerLinkError>;
    readonly resolve: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      { readonly httpClient: HttpClient.HttpClient; readonly url: string },
      PeerLinkError
    >;
    readonly forget: (environmentId: EnvironmentId) => Effect.Effect<void>;
  }
>()("t3/peer/ReversePeerRegistry") {}

export const layer = Layer.sync(ReversePeerRegistry, () => {
  const tunnels = new Map<EnvironmentId, Tunnel>();
  return ReversePeerRegistry.of({
    connect: Effect.fn("ReversePeerRegistry.connect")(
      function* (environmentId, sessionId, send, disconnect) {
        const previous = tunnels.get(environmentId);
        if (previous && previous.sessionId !== sessionId) return undefined;
        previous?.disconnect();
        previous?.channel.close();
        const channel = new ReversePeerChannel(send, disconnect);
        const httpClient = HttpClient.make((request, url, signal) => {
          if (request.body._tag !== "Empty" && request.body._tag !== "Uint8Array") {
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.EncodeError({
                  request,
                  description: "Reverse peer uploads require a byte body",
                }),
              }),
            );
          }
          const body = request.body._tag === "Uint8Array" ? request.body.body : undefined;
          return Effect.tryPromise({
            try: () => channel.request(request.method, url, request.headers, body, signal),
            catch: (cause) =>
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, cause }),
              }),
          }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response)));
        });
        const tunnel: Tunnel = { channel, httpClient, send, disconnect, sessionId, ready: false };
        tunnels.set(environmentId, tunnel);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (tunnels.get(environmentId) === tunnel) tunnels.delete(environmentId);
            channel.close();
            disconnect();
          }),
        );
        return tunnel;
      },
    ),
    activate: Effect.fn("ReversePeerRegistry.activate")(function* (environmentId, tunnel) {
      const descriptor = yield* tunnel.httpClient
        .get(`${REVERSE_PEER_ORIGIN}/.well-known/t3/environment`)
        .pipe(
          Effect.flatMap((response) => response.json),
          Effect.flatMap(
            Schema.decodeUnknownEffect(Schema.toCodecJson(ExecutionEnvironmentDescriptor)),
          ),
          Effect.timeout("10 seconds"),
          Effect.mapError(
            (cause) =>
              new PeerLinkError({
                cause,
                reason: "unreachable",
                message: "The desktop channel did not identify its local environment.",
              }),
          ),
        );
      if (descriptor.environmentId !== environmentId || tunnels.get(environmentId) !== tunnel) {
        return yield* new PeerLinkError({
          reason: "unreachable",
          message: "Another environment answered through the desktop channel.",
        });
      }
      tunnel.ready = true;
      tunnel.send({ type: "ready" });
    }),
    resolve: Effect.fn("ReversePeerRegistry.resolve")(function* (environmentId) {
      const tunnel = tunnels.get(environmentId);
      if (!tunnel?.ready)
        return yield* new PeerLinkError({
          reason: "unreachable",
          message:
            "The desktop channel is offline. Open the desktop app and reconnect to this environment.",
        });
      return { httpClient: tunnel.httpClient, url: REVERSE_PEER_ORIGIN };
    }),
    forget: Effect.fn("ReversePeerRegistry.forget")(function* (environmentId) {
      const tunnel = tunnels.get(environmentId);
      if (!tunnel) return;
      const sent = yield* Effect.sync(() => {
        let ok = false;
        try {
          tunnel.send({ type: "forgotten" });
          ok = true;
        } catch {
          tunnel.disconnect();
        } finally {
          tunnels.delete(environmentId);
          tunnel.channel.close();
        }
        return ok;
      });
      if (!sent) return;
      // Let the forgotten frame reach the desktop, then force-close if the peer stays open.
      yield* Effect.sleep("1 second").pipe(
        Effect.andThen(Effect.sync(() => tunnel.disconnect())),
        Effect.forkDetach,
      );
    }),
  });
});
