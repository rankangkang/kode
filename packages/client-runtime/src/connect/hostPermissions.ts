import {
  type AuthEnvironmentScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { scopeRequiredError } from "../rpc/client.ts";
import { loadEnvironmentSessionState } from "../state/environmentSessions.ts";

const AUTHORIZE_TIMEOUT = "6 seconds";

export const requireKodeConnectHostScopes = Effect.fn("KodeConnectHost.requireScopes")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  options?: {
    readonly excludeSessionId?: AuthSessionId;
    readonly timeout?: Duration.Input;
  },
) {
  if (scopes.length === 0) return;
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const read = Effect.gen(function* () {
    while (true) {
      const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
      const observedSession = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
      if (prepared !== null && observedSession !== null) {
        const state = yield* loadEnvironmentSessionState(prepared);
        const currentPrepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
        const currentSession = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
        if (currentPrepared !== prepared || currentSession !== observedSession) continue;
        if (
          options?.excludeSessionId === undefined ||
          (state.sessionId !== undefined && state.sessionId !== options.excludeSessionId)
        ) {
          return Option.some(state);
        }
      }
      const nextPrepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
      const nextSession = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
      if (nextPrepared !== prepared) continue;
      if (nextSession !== null && nextSession !== observedSession) continue;
      yield* Stream.merge(
        SubscriptionRef.changes(supervisor.prepared).pipe(
          Stream.filter((next) => Option.getOrNull(next) !== prepared),
        ),
        SubscriptionRef.changes(supervisor.session).pipe(
          Stream.filter((next) => Option.getOrNull(next) !== observedSession),
        ),
      ).pipe(Stream.runHead);
    }
  });
  const state = yield* read.pipe(
    Effect.timeoutOption(options?.timeout ?? AUTHORIZE_TIMEOUT),
    Effect.map(Option.flatten),
    Effect.orElseSucceed(() => Option.none<AuthSessionState>()),
  );
  const missing = scopes.find(
    (scope) => Option.isNone(state) || !sessionGrantsScope(state.value, scope),
  );
  if (missing !== undefined) return yield* scopeRequiredError(missing);
});
