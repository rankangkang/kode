import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  DesktopPeerBridgeGrant,
  type DesktopPeerBridgeInput,
  type DesktopPeerBridgeState,
  REVERSE_PEER_MAX_BUFFER_BYTES,
  REVERSE_PEER_MAX_FRAME_BYTES,
  REVERSE_PEER_PATH,
  REVERSE_PEER_HEARTBEAT_INTERVAL_MS,
  REVERSE_PEER_IDLE_TIMEOUT_MS,
  ReversePeerRequest,
} from "@t3tools/contracts/reversePeer";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as DesktopEnvironment from "./app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "./backend/DesktopBackendPool.ts";
import { PeerForwarder } from "./peerForwarder.ts";

class PeerBridgeError extends Schema.TaggedError<PeerBridgeError>()("PeerBridgeError", {
  operation: Schema.Literals(["settings", "backend", "connect", "authorize"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    return `Desktop peer channel failed during ${this.operation}.`;
  }
}

export class PeerBridge extends Context.Service<
  PeerBridge,
  {
    readonly list: Effect.Effect<readonly DesktopPeerBridgeState[], PeerBridgeError>;
    readonly update: (input: DesktopPeerBridgeInput) => Effect.Effect<void, PeerBridgeError>;
  }
>()("@t3tools/desktop/PeerBridge") {}

const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(ReversePeerRequest));
const document = Schema.fromJsonString(Schema.Array(DesktopPeerBridgeGrant));
const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const http = yield* HttpClient.HttpClient;
  const clock = yield* Clock.Clock;
  const path = environment.path.join(environment.stateDir, "peer-bridge-grants.json");
  const stored = yield* fs.readFileString(path).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(document)),
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(cause),
    }),
    Effect.mapError((cause) => new PeerBridgeError({ operation: "settings", cause })),
  );
  const grants = new Map(stored.map((grant) => [grant.remoteEnvironmentId, grant]));
  const sockets = new Map<
    EnvironmentId,
    {
      readonly socket: WebSocket;
      readonly close: () => void;
      readonly readyDeferred: Deferred.Deferred<void, PeerBridgeError>;
      ready: boolean;
      lastReceivedAt: number;
    }
  >();
  const forgotten = yield* Queue.unbounded<EnvironmentId>();
  const lock = yield* Semaphore.make(1);
  const save = Effect.fn("PeerBridge.save")(
    function* (next: Map<EnvironmentId, DesktopPeerBridgeGrant>) {
      const encoded = yield* Schema.encodeEffect(document)([...next.values()]);
      yield* fs.makeDirectory(environment.stateDir, { recursive: true });
      const temp = `${path}.tmp`;
      yield* fs.writeFileString(temp, encoded);
      yield* fs.rename(temp, path);
      grants.clear();
      for (const [id, grant] of next) grants.set(id, grant);
    },
    Effect.mapError((cause) => new PeerBridgeError({ operation: "settings", cause })),
  );
  const disable = Effect.fn("PeerBridge.disable")(
    (id: EnvironmentId, expectedLocalId?: EnvironmentId) =>
      lock.withPermit(
        Effect.gen(function* () {
          if (
            expectedLocalId !== undefined &&
            grants.get(id)?.localEnvironmentId !== expectedLocalId
          )
            return;
          sockets.get(id)?.close();
          sockets.delete(id);
          const next = new Map(grants);
          next.delete(id);
          yield* save(next);
        }),
      ),
  );
  yield* Effect.forkScoped(
    Queue.take(forgotten).pipe(
      Effect.flatMap((id) => disable(id)),
      Effect.ignoreCause({ log: true }),
      Effect.forever,
    ),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const connection of sockets.values()) connection.close();
    }),
  );
  yield* Effect.forkScoped(
    Effect.sleep(REVERSE_PEER_HEARTBEAT_INTERVAL_MS).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const now = clock.currentTimeMillisUnsafe();
          for (const connection of sockets.values())
            if (connection.ready && now - connection.lastReceivedAt >= REVERSE_PEER_IDLE_TIMEOUT_MS)
              connection.close();
        }),
      ),
      Effect.forever,
    ),
  );

  const localBackend = Effect.fn("PeerBridge.localBackend")(function* (expectedId: EnvironmentId) {
    const backend = yield* pool.primary;
    const config = yield* backend.currentConfig;
    if (Option.isNone(config)) return yield* new PeerBridgeError({ operation: "backend" });
    const origin = config.value.httpBaseUrl.origin;
    const peer = yield* http.get(`${origin}/.well-known/t3/environment`).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.toCodecJson(ExecutionEnvironmentDescriptor)),
      ),
      Effect.timeout("10 seconds"),
      Effect.mapError((cause) => new PeerBridgeError({ operation: "backend", cause })),
    );
    if (peer.environmentId !== expectedId)
      return yield* new PeerBridgeError({ operation: "authorize" });
    return origin;
  });
  return PeerBridge.of({
    list: Effect.sync(() =>
      [...grants.values()].map((grant) => {
        const connection = sockets.get(grant.remoteEnvironmentId);
        return {
          ...grant,
          connected: connection?.ready === true,
          ...(connection !== undefined && !connection.ready ? { connecting: true } : {}),
        };
      }),
    ),
    update: Effect.fn("PeerBridge.update")(function* (input) {
      if (input.type === "disable")
        return yield* disable(input.remoteEnvironmentId, input.localEnvironmentId);
      if (input.type === "allow") {
        const current = grants.get(input.remoteEnvironmentId);
        if (current?.localEnvironmentId === input.localEnvironmentId) {
          if (current.label === input.label) return;
          return yield* lock.withPermit(
            Effect.suspend(() => {
              const latest = grants.get(input.remoteEnvironmentId);
              if (latest?.localEnvironmentId !== input.localEnvironmentId) return Effect.void;
              return save(
                new Map(grants).set(input.remoteEnvironmentId, {
                  ...latest,
                  label: input.label,
                }),
              );
            }),
          );
        }
        yield* localBackend(input.localEnvironmentId);
        return yield* lock.withPermit(
          Effect.suspend(() => {
            sockets.get(input.remoteEnvironmentId)?.close();
            sockets.delete(input.remoteEnvironmentId);
            return save(
              new Map(grants).set(input.remoteEnvironmentId, {
                remoteEnvironmentId: input.remoteEnvironmentId,
                localEnvironmentId: input.localEnvironmentId,
                label: input.label,
              }),
            );
          }),
        );
      }
      const grant = grants.get(input.remoteEnvironmentId);
      if (!grant) return yield* new PeerBridgeError({ operation: "authorize" });
      const existing = sockets.get(input.remoteEnvironmentId);
      if (existing?.ready) return;
      if (existing) {
        return yield* Deferred.await(existing.readyDeferred).pipe(
          Effect.timeout("15 seconds"),
          Effect.mapError((cause) =>
            cause._tag === "PeerBridgeError"
              ? cause
              : new PeerBridgeError({ operation: "connect", cause }),
          ),
        );
      }
      const origin = yield* localBackend(grant.localEnvironmentId);
      const url = URL.parse(input.url);
      if (
        !url ||
        !["ws:", "wss:"].includes(url.protocol) ||
        !url.pathname.endsWith(REVERSE_PEER_PATH) ||
        url.searchParams.get("peerEnvironmentId") !== grant.localEnvironmentId ||
        !url.searchParams.has("wsTicket") ||
        url.username ||
        url.password ||
        url.hash
      )
        return yield* new PeerBridgeError({ operation: "connect" });
      const raced = sockets.get(input.remoteEnvironmentId);
      if (raced?.ready) return;
      if (raced) {
        return yield* Deferred.await(raced.readyDeferred).pipe(
          Effect.timeout("15 seconds"),
          Effect.mapError((cause) =>
            cause._tag === "PeerBridgeError"
              ? cause
              : new PeerBridgeError({ operation: "connect", cause }),
          ),
        );
      }
      const readyDeferred = yield* Deferred.make<void, PeerBridgeError>();
      const socket = new WebSocket(url.href);
      const close = () => {
        connection.ready = false;
        if (sockets.get(input.remoteEnvironmentId) === connection)
          sockets.delete(input.remoteEnvironmentId);
        forwarder.close();
        socket.close();
        Deferred.doneUnsafe(
          readyDeferred,
          Exit.fail(new PeerBridgeError({ operation: "connect" })),
        );
      };
      const connection = {
        socket,
        close,
        readyDeferred,
        ready: false,
        lastReceivedAt: clock.currentTimeMillisUnsafe(),
      };
      const forwarder = new PeerForwarder(
        origin,
        (frame) => {
          const data = JSON.stringify(frame);
          if (
            !grants.has(input.remoteEnvironmentId) ||
            socket.readyState !== WebSocket.OPEN ||
            socket.bufferedAmount + Buffer.byteLength(data) > REVERSE_PEER_MAX_BUFFER_BYTES
          ) {
            close();
            return;
          }
          socket.send(data);
        },
        close,
      );
      sockets.set(input.remoteEnvironmentId, connection);
      socket.addEventListener("message", (event) => {
        if (sockets.get(input.remoteEnvironmentId) !== connection) return;
        if (
          typeof event.data !== "string" ||
          Buffer.byteLength(event.data) > REVERSE_PEER_MAX_FRAME_BYTES
        ) {
          close();
          return;
        }
        const frame = decodeRequest(event.data);
        if (Option.isNone(frame)) {
          close();
          return;
        }
        connection.lastReceivedAt = clock.currentTimeMillisUnsafe();
        if (frame.value.type === "forgotten") {
          close();
          Queue.offerUnsafe(forgotten, input.remoteEnvironmentId);
        } else if (frame.value.type === "ready") {
          connection.ready = true;
          Deferred.doneUnsafe(readyDeferred, Exit.void);
        } else if (
          grants.get(input.remoteEnvironmentId)?.localEnvironmentId === grant.localEnvironmentId
        )
          forwarder.receive(frame.value);
        else close();
      });
      socket.addEventListener("error", () =>
        Deferred.doneUnsafe(
          readyDeferred,
          Exit.fail(new PeerBridgeError({ operation: "connect" })),
        ),
      );
      socket.addEventListener("close", () => {
        forwarder.close();
        if (sockets.get(input.remoteEnvironmentId) === connection)
          sockets.delete(input.remoteEnvironmentId);
        Deferred.doneUnsafe(
          readyDeferred,
          Exit.fail(new PeerBridgeError({ operation: "connect" })),
        );
      });
      // Successful IPC completion keeps the main-owned channel alive across window changes.
      yield* Deferred.await(readyDeferred).pipe(
        Effect.timeout("15 seconds"),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (!connection.ready) close();
          }),
        ),
        Effect.onError(() =>
          Effect.sync(() => {
            if (!connection.ready) close();
          }),
        ),
        Effect.mapError((cause) =>
          cause._tag === "PeerBridgeError"
            ? cause
            : new PeerBridgeError({ operation: "connect", cause }),
        ),
      );
    }),
  });
});
export const layer = Layer.effect(PeerBridge, make);
