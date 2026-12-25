import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import {
  REVERSE_PEER_PATH,
  REVERSE_PEER_MAX_FRAME_BYTES,
  REVERSE_PEER_MAX_BUFFER_BYTES,
  REVERSE_PEER_HEARTBEAT_INTERVAL_MS,
  ReversePeerResponse,
} from "@t3tools/contracts/reversePeer";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  authenticateMediaRequest,
  failEnvironmentInternal,
  trackManagedSocket,
} from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ReversePeerRegistry from "./ReversePeerRegistry.ts";
import { localRequestUrl } from "../requestUrl.ts";

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(ReversePeerResponse));
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const registry = yield* ReversePeerRegistry.ReversePeerRegistry;
    const settings = yield* ServerSettings.ServerSettingsService;
    // The HTTP middleware owns the connection span; frames are not individual operations.
    const handler = Effect.gen(function* () {
      const session = yield* authenticateMediaRequest(AuthAccessWriteScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = localRequestUrl(request);
      const id = decodeEnvironmentId(
        Option.getOrUndefined(url)?.searchParams.get("peerEnvironmentId"),
      );
      if (Option.isNone(id) || request.headers.upgrade?.toLowerCase() !== "websocket")
        return HttpServerResponse.empty({ status: 400 });
      if (managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments") !== undefined)
        return HttpServerResponse.empty({ status: 403 });
      const sessions = yield* SessionStore.SessionStore;
      const stream = Effect.scoped(
        Effect.gen(function* () {
          const incoming = NodeHttpServerRequest.toIncomingMessage(request);
          delete incoming.headers["sec-websocket-extensions"];
          const socket = yield* request.upgrade;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          const outgoing = yield* Queue.unbounded<string>();
          let queuedBytes = 0;
          let pong = true;
          const tunnel = yield* registry.connect(
            id.value,
            session.sessionId,
            (frame) => {
              const data = JSON.stringify(frame);
              const bytes = Buffer.byteLength(data);
              if (
                bytes > REVERSE_PEER_MAX_FRAME_BYTES ||
                queuedBytes + incoming.socket.writableLength + bytes > REVERSE_PEER_MAX_BUFFER_BYTES
              ) {
                incoming.socket.destroy();
                throw new Error("Reverse peer buffer exceeded");
              }
              queuedBytes += bytes;
              Queue.offerUnsafe(outgoing, data);
            },
            () => incoming.socket.destroy(),
          );
          if (!tunnel) {
            yield* writer.write(
              new Socket.CloseEvent(4409, "This environment already has a desktop channel"),
            );
            return HttpServerResponse.empty();
          }
          const send = Queue.take(outgoing).pipe(
            Effect.flatMap((data) => {
              return writer.write(data).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    queuedBytes -= Buffer.byteLength(data);
                  }),
                ),
              );
            }),
            Effect.forever,
          );
          const receive = reader.pull.pipe(
            Effect.flatMap((frames) =>
              Effect.forEach(
                frames,
                (frame) =>
                  Effect.sync(() => {
                    const data =
                      typeof frame === "string" ? frame : new TextDecoder().decode(frame);
                    const decoded =
                      Buffer.byteLength(data) <= REVERSE_PEER_MAX_FRAME_BYTES
                        ? decodeFrame(data)
                        : Option.none();
                    if (Option.isNone(decoded)) {
                      incoming.socket.destroy();
                      return;
                    }
                    if (decoded.value.type === "pong") pong = true;
                    tunnel.channel.receive(decoded.value);
                  }),
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          const heartbeat = Effect.sleep(REVERSE_PEER_HEARTBEAT_INTERVAL_MS).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (!pong) {
                  incoming.socket.destroy();
                  return;
                }
                pong = false;
                tunnel.send({ type: "ping" });
              }),
            ),
            Effect.forever,
          );
          const receiving = yield* Effect.forkScoped(
            Effect.raceFirst(send, receive).pipe(
              Effect.ensuring(Effect.sync(() => tunnel.channel.close())),
            ),
          );
          yield* registry.activate(id.value, tunnel);
          return yield* Effect.raceFirst(heartbeat, Fiber.join(receiving));
        }),
      ).pipe(
        Effect.as(HttpServerResponse.empty()),
        Effect.orElseSucceed(() => HttpServerResponse.empty()),
      );
      return yield* trackManagedSocket(
        session,
        sessions,
        Effect.raceFirst(
          stream,
          sessions.awaitInvalidation(session.sessionId).pipe(
            Effect.as(HttpServerResponse.empty()),
            Effect.catchTags({
              SessionCredentialVerificationError: (error) =>
                failEnvironmentInternal("internal_error", error),
            }),
          ),
        ),
      );
    });
    yield* router.add("GET", REVERSE_PEER_PATH, handler);
  }),
);
