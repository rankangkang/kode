import { expect, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as DesktopEnvironment from "./app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "./backend/DesktopBackendPool.ts";
import * as DesktopBackendManager from "./backend/DesktopBackendManager.ts";
import * as PeerBridge from "./PeerBridge.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-peer-bridge-" });
  const localId = EnvironmentId.make("local-mac");
  const remoteId = EnvironmentId.make("remote-vps");
  const dependencies = Layer.mergeAll(
    Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
      stateDir,
      path,
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
    Layer.mock(DesktopBackendPool.DesktopBackendPool, {
      primary: Effect.succeed({
        id: DesktopBackendManager.BackendInstanceId("primary"),
        label: Effect.succeed("Mac"),
        currentConfig: Effect.succeedSome({
          httpBaseUrl: new URL("http://127.0.0.1:1234"),
        } as DesktopBackendManager.DesktopBackendStartConfig),
        snapshot: Effect.die("unused snapshot"),
        start: Effect.void,
        stop: () => Effect.void,
        waitForReady: () => Effect.succeed(true),
      }),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              environmentId: localId,
              label: "Mac",
              platform: { os: "darwin", arch: "arm64" },
              serverVersion: "test",
              capabilities: { repositoryIdentity: true },
            }),
          ),
        ),
      ),
    ),
  );
  const build = Layer.build(PeerBridge.layer.pipe(Layer.provide(dependencies), Layer.fresh));
  return { build, localId, remoteId };
});

it.effect(
  "persists grants bound to the managed backend, restores them offline, and durably turns them off",
  () =>
    Effect.gen(function* () {
      const { build, localId, remoteId } = yield* setup;
      const first = Context.get(yield* build, PeerBridge.PeerBridge);
      const grant = { remoteEnvironmentId: remoteId, localEnvironmentId: localId, label: "VPS" };
      yield* first.update({ type: "allow", ...grant });
      expect(yield* first.list).toEqual([{ ...grant, connected: false }]);
      const restored = Context.get(yield* build, PeerBridge.PeerBridge);
      expect(yield* restored.list).toEqual([{ ...grant, connected: false }]);
      expect(
        (yield* restored
          .update({
            type: "allow",
            ...grant,
            localEnvironmentId: EnvironmentId.make("another-machine"),
          })
          .pipe(Effect.flip)).operation,
      ).toBe("authorize");
      yield* restored.update({ type: "allow", ...grant, label: "Renamed VPS" });
      expect(yield* restored.list).toEqual([{ ...grant, label: "Renamed VPS", connected: false }]);
      yield* restored.update({
        type: "disable",
        remoteEnvironmentId: remoteId,
        localEnvironmentId: EnvironmentId.make("other-mac"),
      });
      expect(yield* restored.list).toEqual([{ ...grant, label: "Renamed VPS", connected: false }]);
      yield* restored.update({
        type: "disable",
        remoteEnvironmentId: remoteId,
        localEnvironmentId: localId,
      });
      const after = Context.get(yield* build, PeerBridge.PeerBridge);
      expect(yield* after.list).toEqual([]);
      expect(
        (yield* after
          .update({
            type: "connect",
            remoteEnvironmentId: remoteId,
            url: "wss://remote.test/api/peer-link/reverse-tunnel?wsTicket=unused",
          })
          .pipe(Effect.flip)).operation,
      ).toBe("authorize");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each(["", "/e/host-1"])(
  "accepts a scoped endpoint at %s, closes silent channels, and reconnects without losing the grant",
  (prefix) =>
    Effect.gen(function* () {
      const { build, localId, remoteId } = yield* setup;
      const bridge = Context.get(yield* build, PeerBridge.PeerBridge);
      const created = yield* Queue.unbounded<FakeSocket>();
      class FakeSocket extends EventTarget {
        static OPEN = 1;
        readyState = 1;
        bufferedAmount = 0;
        closes = 0;
        readonly url: string;
        constructor(url: string) {
          super();
          this.url = url;
          Queue.offerUnsafe(created, this);
        }
        send(_data: string) {}
        close() {
          this.readyState = 2;
          this.closes++;
        }
        receive(type: "ready" | "ping") {
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type }) }));
        }
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => vi.stubGlobal("WebSocket", FakeSocket)),
        () => Effect.sync(() => vi.unstubAllGlobals()),
      );
      const grant = { remoteEnvironmentId: remoteId, localEnvironmentId: localId, label: "VPS" };
      yield* bridge.update({ type: "allow", ...grant });
      const url = `wss://remote.test${prefix}/api/peer-link/reverse-tunnel?peerEnvironmentId=${localId}&wsTicket=test`;
      expect(
        (yield* bridge
          .update({
            type: "connect",
            remoteEnvironmentId: remoteId,
            url: url.replace("?", "/other?"),
          })
          .pipe(Effect.flip)).operation,
      ).toBe("connect");
      const connecting = yield* bridge
        .update({ type: "connect", remoteEnvironmentId: remoteId, url })
        .pipe(Effect.forkScoped);
      const socket = yield* Effect.raceFirst(
        Queue.take(created),
        Fiber.join(connecting).pipe(Effect.andThen(Effect.never)),
      );
      expect(socket.url).toBe(url);
      expect(yield* bridge.list).toEqual([{ ...grant, connected: false, connecting: true }]);
      const concurrent = yield* bridge
        .update({ type: "connect", remoteEnvironmentId: remoteId, url })
        .pipe(Effect.forkScoped);
      socket.receive("ready");
      yield* Fiber.join(connecting);
      yield* Fiber.join(concurrent);
      expect(yield* bridge.list).toEqual([{ ...grant, connected: true }]);
      yield* TestClock.adjust("40 seconds");
      socket.receive("ping");
      yield* TestClock.adjust("40 seconds");
      expect(socket.closes).toBe(0);
      expect(yield* bridge.list).toEqual([{ ...grant, connected: true }]);
      yield* TestClock.adjust("40 seconds");
      expect(socket.closes).toBe(1);
      expect(yield* bridge.list).toEqual([{ ...grant, connected: false }]);
      const reconnecting = yield* bridge
        .update({ type: "connect", remoteEnvironmentId: remoteId, url })
        .pipe(Effect.forkScoped);
      const replacement = yield* Queue.take(created);
      socket.receive("ready");
      expect(yield* bridge.list).toEqual([{ ...grant, connected: false, connecting: true }]);
      replacement.receive("ready");
      yield* Fiber.join(reconnecting);
      expect(yield* bridge.list).toEqual([{ ...grant, connected: true }]);
      yield* bridge.update({ type: "disable", remoteEnvironmentId: remoteId });
      expect(replacement.closes).toBe(1);
      expect(yield* bridge.list).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
