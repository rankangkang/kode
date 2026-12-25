import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { REVERSE_PEER_PATH, ReversePeerRequest } from "@t3tools/contracts/reversePeer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { PeerForwarder } from "../../../desktop/src/peerForwarder.ts";
import {
  descriptorOf,
  layerEnvironmentAuth,
  layerLinkingEnvironment,
  servePeer,
} from "./PeerLinks.testkit.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as PeerThreadRelay from "./PeerThreadRelay.ts";
import * as LinkThreadHttp from "./linkThreadHttp.ts";
import * as ReversePeerHttp from "./reversePeerHttp.ts";
import * as ReversePeerRegistry from "./ReversePeerRegistry.ts";

const result = Schema.Struct({ modes: Schema.String });
const toolkit = Toolkit.make(
  Tool.make("probe", {
    description: "Echo mode limits",
    success: result,
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);
const local = descriptorOf("environment-local", "My Mac", { linkThreadStream: true });
const threadId = ThreadId.make("thread-local");
const decodeFrame = Schema.decodeUnknownSync(Schema.fromJsonString(ReversePeerRequest));

const setup = Effect.gen(function* () {
  const closed = yield* Deferred.make<void>();
  const shell = liveThreadShell(threadId, { activeRunId: null });
  const handlers = McpToolAccess.toLayer(toolkit, {
    probe: McpToolAccess.reads(() =>
      McpInvocationContext.McpInvocationContext.pipe(
        Effect.map((context) => ({
          modes: `${McpInvocationContext.clientModeCeiling(context.client).runtimeMode}/${McpInvocationContext.clientModeCeiling(context.client).interactionMode}`,
        })),
      ),
    ),
  });
  const localServer = yield* Layer.build(NodeHttpServer.layerTest.pipe(Layer.fresh));
  const peer = yield* servePeer(
    local,
    McpHttpServer.toolkitRegistration(toolkit, handlers),
    LinkThreadHttp.layer,
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(shell),
          ensureLegacyTranscript: () => Effect.void,
          getThreadSnapshotWindow: () =>
            Effect.succeed({
              snapshotSequence: 0,
              projection: idleThreadProjection(shell),
            } as never),
          streamStoredEventsFrom: () =>
            Stream.never.pipe(Stream.ensuring(Deferred.succeed(closed, undefined))),
        }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          eventLogId: "test-log",
          latestApplicationSequence: Effect.succeed(0),
          prunedThroughSequence: Effect.succeed(0),
          holdsCursor: () => true,
        }),
        Layer.succeedContext(localServer),
      ),
    ),
  );
  const blocked = new Set<string>();
  const denied = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      blocked.add(request.url);
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: new Error("No direct network route"),
          }),
        }),
      );
    }),
  );
  const linking = yield* Layer.build(
    layerLinkingEnvironment(
      descriptorOf("environment-remote", "VPS"),
      undefined,
      undefined,
      denied,
    ),
  );
  const authContext = yield* Layer.build(layerEnvironmentAuth("reverse-host-auth-"));
  const auth = Context.get(authContext, EnvironmentAuth.EnvironmentAuth);
  const server = yield* HttpRouter.serve(ReversePeerHttp.routeLayer, {
    disableListenLog: true,
    disableLogger: true,
  }).pipe(
    Layer.provide(Layer.succeedContext(authContext)),
    Layer.provide(Layer.succeedContext(linking)),
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.fresh,
    Layer.build,
  );
  const origin = HttpServer.formatAddress(
    Context.get(server, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  const connect = Effect.fn(function* (
    scopes: readonly AuthEnvironmentScope[] = [AuthAccessWriteScope],
  ) {
    const session = yield* auth.issueSession({ scopes });
    const ticket = yield* auth.issueWebSocketTicket(session, { use: "media" });
    const ready = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<number>();
    const socket = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(
            `${origin}${REVERSE_PEER_PATH}?peerEnvironmentId=${local.environmentId}&wsTicket=${encodeURIComponent(Redacted.value(ticket.ticket))}`,
          ),
      ),
      (socket) => Effect.sync(() => socket.close()),
    );
    const frames: string[] = [];
    const forwarder = new PeerForwarder(
      peer.url,
      (frame) => socket.send(JSON.stringify(frame)),
      () => socket.close(),
    );
    socket.addEventListener("message", (event) => {
      const frame = decodeFrame(String(event.data));

      frames.push(frame.type);
      if (frame.type === "ready") ready.resolve();
      else if (frame.type === "forgotten") socket.close();
      else forwarder.receive(frame);
    });
    socket.addEventListener("close", (event) => {
      forwarder.close();
      disconnected.resolve(event.code);
    });
    socket.addEventListener("error", () => disconnected.resolve(1006));
    return {
      socket,
      session,
      ready: Effect.promise(() => ready.promise),
      disconnected: Effect.promise(() => disconnected.promise),
      frames,
    };
  });
  const relayContext = yield* Layer.build(
    PeerThreadRelay.layer.pipe(Layer.provide(Layer.succeedContext(linking))),
  );
  return {
    peer,
    closed,
    sql: Context.get(linking, SqlClient.SqlClient),
    blocked,
    auth,
    connect,
    registry: Context.get(linking, ReversePeerRegistry.ReversePeerRegistry),
    links: Context.get(linking, PeerLinks.PeerLinks),
    client: Context.get(linking, PeerMcpClient.PeerMcpClient),
    relay: Context.get(relayContext, PeerThreadRelay.PeerThreadRelay),
  };
});

it.live(
  "links, calls MCP, relays SSE and cancels through a real WS with all direct HTTP denied",
  () =>
    Effect.gen(function* () {
      const fixture = yield* setup;

      const desktop = yield* fixture.connect();

      yield* desktop.ready;

      const pairing = yield* fixture.peer.auth.issuePairingCredential();
      const linked = yield* fixture.links.link({
        viaReverseTunnel: true,
        expectedEnvironmentId: local.environmentId,
        pairingCode: pairing.credential,
        access: "full-access",
      });
      expect(linked.urls).toEqual([]);
      expect(linked.viaReverseTunnel).toBe(true);
      const call = fixture.client.call({
        environmentId: local.environmentId,
        tool: "probe",
        arguments: {},
        limits: { runtimeMode: "approval-required", interactionMode: "plan" },
        success: result,
      });

      expect(yield* call).toEqual({ modes: "approval-required/plan" });
      expect((yield* fixture.links.list)[0]?.status).toBe("reachable");
      const received = yield* Queue.unbounded<unknown>();
      const subscription = yield* fixture.relay
        .subscribe({ environmentId: local.environmentId, threadId })
        .pipe(
          Stream.runForEach((item) => Queue.offer(received, item)),
          Effect.forkScoped,
        );
      expect(yield* Queue.take(received)).toMatchObject({ kind: "snapshot" });
      // An open SSE must not serialize an independent tool call behind it.

      expect(yield* call).toEqual({ modes: "approval-required/plan" });
      yield* Fiber.interrupt(subscription);

      yield* Deferred.await(fixture.closed);

      expect(desktop.frames).toContain("req_cancel");
      expect(fixture.blocked.size).toBe(0);
      const beforeDirect = desktop.frames.filter((type) => type === "req_start").length;
      yield* fixture.sql`UPDATE peer_environment_links SET reverse_tunnel = 0, urls_json = '["https://direct-peer.invalid"]'`;
      expect((yield* fixture.links.resolve(local.environmentId).pipe(Effect.flip)).reason).toBe(
        "unreachable",
      );
      expect(fixture.blocked.size).toBeGreaterThan(0);
      expect(desktop.frames.filter((type) => type === "req_start").length).toBe(beforeDirect);
      yield* fixture.sql`UPDATE peer_environment_links SET reverse_tunnel = 1, urls_json = '[]'`;
      const session = (yield* fixture.peer.linkedSessions)[0]!;
      yield* fixture.peer.auth.revokeSession(session.sessionId);
      expect((yield* Effect.flip(call)).code).toBe("capability_denied");
      expect(desktop.socket.readyState).toBe(WebSocket.OPEN);
      yield* fixture.links.unlink(local.environmentId);
      yield* desktop.disconnected;
      expect(desktop.frames).toContain("forgotten");
    }).pipe(Effect.scoped),
);

it.live(
  "rejects missing access:write, session takeover, and invalidates an admitted socket on revocation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* setup;

      const readonly = yield* fixture.connect([AuthOrchestrationReadScope]);
      yield* readonly.disconnected;
      expect(yield* fixture.registry.resolve(local.environmentId).pipe(Effect.flip)).toMatchObject({
        reason: "unreachable",
      });
      const desktop = yield* fixture.connect();

      yield* desktop.ready;

      const attacker = yield* fixture.connect();
      expect(yield* attacker.disconnected).toBe(4409);
      expect((yield* fixture.registry.resolve(local.environmentId)).url).toContain(".invalid");
      yield* fixture.auth.revokeSession(desktop.session.sessionId);
      yield* desktop.disconnected;
      expect(yield* fixture.registry.resolve(local.environmentId).pipe(Effect.flip)).toMatchObject({
        reason: "unreachable",
      });
    }).pipe(Effect.scoped),
);
