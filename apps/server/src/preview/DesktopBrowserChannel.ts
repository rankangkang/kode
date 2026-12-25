// oxlint-disable effecttsgo/node-builtin-import -- Bridges Playwright's WebSocket transport to the desktop's fds.
/** Playwright needs a CDP WebSocket; the secret loopback endpoint relays desktop debugger frames over bootstrap fds. */
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import {
  DesktopBrowserCommand,
  DesktopBrowserEvent,
  type DesktopBrowserAccess,
  type DesktopBrowserCommand as DesktopBrowserCommandType,
} from "@t3tools/contracts/desktopBrowser";
import type { PreviewAutomationLoadError } from "@t3tools/contracts/previewAutomation";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";

import * as ServerConfig from "../config.ts";
import { writeAllToFileDescriptor } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const decodeEvent = Schema.decodeUnknownEffect(DesktopBrowserEvent);
const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(DesktopBrowserCommand));

export interface DesktopTabKey {
  readonly threadId: string;
  readonly tabId: string;
}

const keyOf = ({ threadId, tabId }: DesktopTabKey) => `${threadId}\u0000${tabId}`;

export class DesktopBrowserChannel extends Context.Service<
  DesktopBrowserChannel,
  {
    readonly available: boolean;
    readonly remoteAccess: (key: DesktopTabKey) => DesktopBrowserAccess | undefined;
    readonly forgetRemote: (key: DesktopTabKey) => void;
    readonly connectRemote: (
      key: DesktopTabKey,
      hostId: string,
    ) => Effect.Effect<
      Option.Option<{
        readonly commands: Queue.Queue<DesktopBrowserCommandType>;
        readonly receive: (event: DesktopBrowserEvent) => Effect.Effect<void>;
      }>,
      never,
      Scope.Scope
    >;
    /** Subscribe before checking so concurrent attaches cannot be missed. */
    readonly awaitAttached: (key: DesktopTabKey, timeout: Duration.Input) => Effect.Effect<boolean>;
    readonly detached: Stream.Stream<DesktopTabKey>;
    readonly attached: Stream.Stream<DesktopTabKey>;
    readonly isAttached: (key: DesktopTabKey) => Effect.Effect<boolean>;
    /** Whether a desktop window draws the tab on screen, which no streamed viewer counts. */
    readonly isShown: (key: DesktopTabKey, ifUnknown?: boolean) => boolean;
    /** Whether the desktop app itself records the tab, which it can do while the tab is hidden. */
    readonly isRecording: (key: DesktopTabKey) => boolean;
    /** Resolves true once the tab is shown, or false on timeout. */
    readonly awaitShown: (key: DesktopTabKey, timeout: Duration.Input) => Effect.Effect<boolean>;
    /** A load failure the desktop saw, possibly before the server connected to the tab. */
    readonly loadFailure: (key: DesktopTabKey) => PreviewAutomationLoadError | undefined;
    readonly endpoint: (key: DesktopTabKey) => Effect.Effect<string, never, Scope.Scope>;
    readonly pointer: (
      key: DesktopTabKey,
      pointer: { readonly phase: "move" | "click"; readonly x: number; readonly y: number },
    ) => Effect.Effect<void>;
    readonly viewerSize: (
      key: DesktopTabKey,
      size: { readonly width: number; readonly height: number } | null,
    ) => Effect.Effect<void>;
    /** Never fails. A failed write means a broken channel; the next backend starts with no turns. */
    readonly turn: (threadId: string, active: boolean) => Effect.Effect<void>;
  }
>()("t3/preview/DesktopBrowserChannel") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const inputFd = config.desktopBrowserFd;
  const controlFd = config.desktopBrowserControlFd;
  const changes = yield* PubSub.unbounded<{ key: DesktopTabKey; attached: boolean }>();
  const attachedTabs = new Set<string>();
  // Missing reports protect desktop tabs until the renderer explicitly marks them hidden.
  const shownTabs = new Map<string, boolean>();
  const recordingTabs = new Set<string>();
  const shownReports = yield* PubSub.unbounded<string>();
  const loadFailures = new Map<string, PreviewAutomationLoadError>();
  const inbound = new Map<string, Queue.Queue<string>>();
  const writeLock = yield* Semaphore.make(1);

  const remote = new Map<string, Queue.Queue<DesktopBrowserCommandType>>();
  const access = new Map<string, DesktopBrowserAccess>();

  const command = (message: DesktopBrowserCommandType): Effect.Effect<void> => {
    const queues =
      message.type === "turn"
        ? [...remote.entries()]
            .filter(([id]) => id.startsWith(`${message.threadId}\u0000`))
            .map(([, queue]) => queue)
        : [remote.get(keyOf(message))].filter((queue) => queue !== undefined);
    const sendRemote = Effect.forEach(queues, (queue) => Queue.offer(queue, message), {
      discard: true,
    });
    const sendLocal =
      controlFd === undefined
        ? Effect.void
        : writeLock.withPermits(1)(
            encodeCommand(message).pipe(
              Effect.flatMap((line) =>
                writeAllToFileDescriptor(controlFd, Buffer.from(`${line}\n`)),
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("desktop browser command failed", { cause }),
              ),
            ),
          );
    return queues.length > 0 && message.type !== "turn"
      ? sendRemote
      : Effect.andThen(sendRemote, sendLocal);
  };

  // Individual CDP frames share their connection's span.
  const receive = (event: DesktopBrowserEvent) => {
    const key = { threadId: event.threadId, tabId: event.tabId };
    const id = keyOf(key);
    const previous = access.get(id);
    switch (event.type) {
      case "cdp": {
        const queue = inbound.get(id);
        return queue ? Queue.offer(queue, event.message).pipe(Effect.asVoid) : Effect.void;
      }
      case "attached":
        attachedTabs.add(id);
        if (previous) access.set(id, { ...previous, state: "available" });
        return PubSub.publish(changes, { key, attached: true }).pipe(Effect.asVoid);
      case "loadFailed":
        loadFailures.set(id, {
          url: event.url.slice(0, 2048),
          code: event.code,
          description: event.description,
        });
        return Effect.void;
      case "detached": {
        attachedTabs.delete(id);
        shownTabs.delete(id);
        recordingTabs.delete(id);
        loadFailures.delete(id);
        if (previous) access.set(id, { ...previous, state: "human_controlled" });
        const queue = inbound.get(id);
        return (queue ? Queue.shutdown(queue) : Effect.void).pipe(
          Effect.andThen(PubSub.publish(changes, { key, attached: false })),
          Effect.asVoid,
        );
      }
      case "shown":
        shownTabs.set(id, event.shown);
        return event.shown ? PubSub.publish(shownReports, id).pipe(Effect.asVoid) : Effect.void;
      case "recording":
        if (event.recording) recordingTabs.add(id);
        else recordingTabs.delete(id);
        return Effect.void;
    }
  };

  const connectRemote: DesktopBrowserChannel["Service"]["connectRemote"] = Effect.fn(
    "DesktopBrowserChannel.connectRemote",
  )(function* (key, hostId) {
    const id = keyOf(key);
    const queue = yield* Queue.bounded<DesktopBrowserCommandType>(64);
    const registered = yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (remote.has(id) || attachedTabs.has(id)) return false;
        remote.set(id, queue);
        access.set(id, { hostId, state: "disconnected" });
        return true;
      }),
      (registered) =>
        Effect.gen(function* () {
          if (!registered) return;
          if (remote.get(id) !== queue) return;
          const previous = access.get(id);
          yield* receive({ type: "detached", ...key });
          if (previous)
            access.set(id, {
              ...previous,
              state: previous.state === "human_controlled" ? "human_controlled" : "disconnected",
            });
          remote.delete(id);
          yield* Queue.shutdown(queue);
        }),
    );
    if (!registered) return Option.none();
    return Option.some({
      commands: queue,
      receive: (event) =>
        event.threadId === key.threadId && event.tabId === key.tabId && remote.get(id) === queue
          ? receive(event)
          : Effect.void,
    });
  });

  if (inputFd !== undefined && controlFd !== undefined) {
    // Cancellable socket reads let the backend exit when its scope closes.
    const readable = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeNet.Socket({ fd: inputFd, readable: true, writable: false })),
      (stream) => Effect.sync(() => stream.destroy()),
    );
    yield* NodeStream.fromReadable<Uint8Array, Error>({
      evaluate: () => readable,
      closeOnDone: true,
      onError: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    }).pipe(
      Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
      Stream.mapEffect((value) => decodeEvent(value).pipe(Effect.option)),
      Stream.runForEach((event) => (Option.isSome(event) ? receive(event.value) : Effect.void)),
      Effect.catchCause((cause) => Effect.logWarning("desktop browser channel stopped", { cause })),
      Effect.forkScoped,
    );
  }

  const endpoint = Effect.fn("DesktopBrowserChannel.endpoint")(function* (key: DesktopTabKey) {
    const id = keyOf(key);
    const connection = remote.get(id);
    const send = (message: DesktopBrowserCommandType) =>
      Effect.suspend(() => (remote.get(id) === connection ? command(message) : Effect.void));
    const secret = NodeCrypto.randomBytes(24).toString("base64url");
    const server = yield* NodeSocketServer.makeWebSocket({
      host: "127.0.0.1",
      port: 0,
      path: `/${secret}`,
    }).pipe(Effect.orDie);
    const queue = yield* Queue.bounded<string>(64);
    inbound.set(id, queue);
    // A detach before this registration shut down no queue, so check again.
    if (!attachedTabs.has(id)) {
      inbound.delete(id);
      return yield* Effect.die("The desktop tab detached before the server connected.");
    }
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (inbound.get(id) === queue) inbound.delete(id);
        yield* Queue.shutdown(queue);
        yield* send({ type: "release", ...key });
      }),
    );
    // The relay serves one Playwright connection; a second would see the first's sessions.
    let connected = false;
    yield* server
      .run((socket) =>
        Effect.gen(function* () {
          if (connected) return;
          connected = true;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          // A detach shuts the queue down. Ending here closes the socket, so Playwright's
          // pending commands fail instead of waiting forever for the tab to answer.
          const toPlaywright = Stream.fromQueue(queue).pipe(
            Stream.runForEach((message) => writer.write(message)),
            Effect.exit,
          );
          const decoder = new TextDecoder();
          const toDesktop = reader.pull.pipe(
            Effect.flatMap((frames) =>
              Effect.forEach(
                frames,
                (frame) =>
                  send({
                    type: "cdp",
                    ...key,
                    message: typeof frame === "string" ? frame : decoder.decode(frame),
                  }),
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          return yield* Effect.raceFirst(toPlaywright, toDesktop);
        }).pipe(Effect.scoped, Effect.ignore),
      )
      .pipe(Effect.forkScoped);
    const address = server.address;
    if (address._tag !== "InetAddressV4") return yield* Effect.die("Unexpected relay address.");
    return `ws://127.0.0.1:${address.port}/${secret}`;
  });

  const isShown = (key: DesktopTabKey, ifUnknown = true) => shownTabs.get(keyOf(key)) ?? ifUnknown;

  return DesktopBrowserChannel.of({
    available: inputFd !== undefined && controlFd !== undefined,
    remoteAccess: (key) => access.get(keyOf(key)),
    forgetRemote: (key) => {
      access.delete(keyOf(key));
    },
    connectRemote,
    awaitAttached: Effect.fn("DesktopBrowserChannel.awaitAttached")(function (key, timeout) {
      return Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          if (attachedTabs.has(keyOf(key))) return true;
          return yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.attached && keyOf(change.key) === keyOf(key)),
            Stream.runHead,
            Effect.map(Option.isSome),
            Effect.timeoutOption(timeout),
            Effect.map((result) => Option.getOrElse(result, () => false)),
          );
        }),
      );
    }),
    detached: Stream.fromPubSub(changes).pipe(
      Stream.filter((change) => !change.attached),
      Stream.map((change) => change.key),
    ),
    attached: Stream.fromPubSub(changes).pipe(
      Stream.filter((change) => change.attached),
      Stream.map((change) => change.key),
    ),
    isAttached: Effect.fn("DesktopBrowserChannel.isAttached")(function (key) {
      return Effect.sync(() => attachedTabs.has(keyOf(key)));
    }),
    isShown,
    isRecording: (key) => recordingTabs.has(keyOf(key)),
    awaitShown: Effect.fn("DesktopBrowserChannel.awaitShown")(function (key, timeout) {
      return Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(shownReports);
          if (isShown(key, false)) return true;
          return yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((id) => id === keyOf(key)),
            Stream.runHead,
            Effect.map(Option.isSome),
            Effect.timeoutOption(timeout),
            Effect.map((result) => Option.getOrElse(result, () => false)),
          );
        }),
      );
    }),
    loadFailure: (key) => loadFailures.get(keyOf(key)),
    endpoint,
    turn: Effect.fn("DesktopBrowserChannel.turn")(function (threadId, active) {
      return command({ type: "turn", threadId, active });
    }),
    pointer: Effect.fn("DesktopBrowserChannel.pointer")(function (key, pointer) {
      return command({ type: "pointer", ...key, ...pointer });
    }),
    viewerSize: Effect.fn("DesktopBrowserChannel.viewerSize")(function (key, size) {
      return command({ type: "viewerSize", ...key, size });
    }),
  });
});

export const layer = Layer.effect(DesktopBrowserChannel, make);
