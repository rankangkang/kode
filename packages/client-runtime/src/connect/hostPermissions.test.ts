import {
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { requireKodeConnectHostScopes } from "./hostPermissions.ts";

const ENVIRONMENT_ID = EnvironmentId.make("kode-connect-host");
const PREVIOUS_SESSION_ID = AuthSessionId.make("previous-session");
const CURRENT_SESSION_ID = AuthSessionId.make("current-session");
const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Kode Connect host",
  httpBaseUrl: "https://host.example.test",
  wsBaseUrl: "wss://host.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://host.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "host-token" },
  target: TARGET,
};
const SESSION = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: [AuthRelayReadScope],
  sessionId: CURRENT_SESSION_ID,
} satisfies AuthSessionState;

const rpcSession = (): RpcSession => ({ closed: Effect.never }) as unknown as RpcSession;

const makeSupervisor = Effect.fn("TestKodeConnectHost.makeSupervisor")(function* (
  session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession>>,
  prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>,
) {
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session,
    prepared,
  } as never);
});

describe("Kode Connect host permissions", () => {
  it.effect("waits for a different live session after SSH elevation", () =>
    Effect.gen(function* () {
      const session = yield* SubscriptionRef.make(Option.some(rpcSession()));
      const prepared = yield* SubscriptionRef.make(Option.some(PREPARED));
      const supervisor = yield* makeSupervisor(session, prepared);
      const sessionsSeen = yield* Queue.unbounded<Option.Option<RpcSession>>();
      let fetches = 0;
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          fetches += 1;
          if (fetches <= 3) {
            yield* SubscriptionRef.set(session, Option.some(rpcSession()));
            yield* Queue.take(sessionsSeen);
          }
          return HttpClientResponse.fromWeb(request, Response.json(SESSION));
        }),
      );
      yield* Effect.gen(function* () {
        const subscribed = yield* Deferred.make<void>();
        yield* SubscriptionRef.changes(session).pipe(
          Stream.runForEach((next) =>
            Queue.offer(sessionsSeen, next).pipe(
              Effect.andThen(Deferred.succeed(subscribed, undefined)),
            ),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(subscribed);
        let current = yield* Queue.take(sessionsSeen);
        while (Option.isNone(current)) current = yield* Queue.take(sessionsSeen);
        yield* requireKodeConnectHostScopes([AuthRelayReadScope], {
          excludeSessionId: PREVIOUS_SESSION_ID,
          timeout: "2 seconds",
        });
      }).pipe(
        Effect.scoped,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(HttpClient.HttpClient, http),
      );

      expect(fetches).toBe(4);
    }),
  );

  it.effect("rejects a live session that lacks a required scope", () =>
    Effect.gen(function* () {
      const session = yield* SubscriptionRef.make(Option.some(rpcSession()));
      const prepared = yield* SubscriptionRef.make(Option.some(PREPARED));
      const supervisor = yield* makeSupervisor(session, prepared);
      const http = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(SESSION))),
      );
      const error = yield* requireKodeConnectHostScopes([AuthRelayWriteScope], {
        timeout: "2 seconds",
      }).pipe(
        Effect.flip,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(HttpClient.HttpClient, http),
      );

      expect(error).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthRelayWriteScope,
      });
    }),
  );
});
