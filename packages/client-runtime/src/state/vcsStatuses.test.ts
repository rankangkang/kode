import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsStatusSubscriptionInput } from "@t3tools/contracts/git";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { KodeConnectInstances } from "../connect/instances.ts";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as VcsStatuses from "./vcsStatuses.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

interface RecordedSubscription {
  readonly authority: string;
  readonly input: VcsStatusSubscriptionInput;
}

const makeHarness = Effect.fn("VcsStatusesTest.makeHarness")(function* () {
  const authorities = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, string>>(
    new Map([[ENVIRONMENT_ID, "authority-a"]]),
  );
  const subscriptions = yield* Queue.unbounded<RecordedSubscription>();
  let authority = "authority-a";
  const session = {
    client: {
      [WS_METHODS.subscribeVcsStatus]: (input: VcsStatusSubscriptionInput) =>
        Stream.fromEffect(Queue.offer(subscriptions, { authority, input })).pipe(
          Stream.drain,
          Stream.concat(Stream.never),
        ),
    },
  } as unknown as RpcSession;
  const supervisor = {
    target: TARGET,
    get authorityKey() {
      return authority;
    },
    session: yield* SubscriptionRef.make(Option.some(session)),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const registry = {
    followStream,
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
  const layer = VcsStatuses.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
        Layer.succeed(KodeConnectInstances, {
          authorities,
        } as unknown as KodeConnectInstances["Service"]),
      ),
    ),
  );
  const setAuthority = (next: string) =>
    Effect.gen(function* () {
      authority = next;
      yield* SubscriptionRef.set(authorities, new Map([[ENVIRONMENT_ID, next]]));
    });
  return { layer, subscriptions, setAuthority };
});

describe("VcsStatuses", () => {
  it.effect("moves a retained status mode to the next environment authority", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const localSlim = {
        cwd: "/repo",
        includeRemote: false,
        omitWorkingTreeFiles: true,
      };
      const fullFiles = {
        cwd: "/repo",
        omitWorkingTreeFiles: false,
      };

      yield* Effect.scoped(
        Effect.gen(function* () {
          const statuses = yield* VcsStatuses.VcsStatuses;
          yield* statuses
            .checkout({ environmentId: ENVIRONMENT_ID, cwd: "/repo" })
            .pipe(Stream.runDrain, Effect.forkScoped);
          expect(yield* Queue.take(harness.subscriptions)).toEqual({
            authority: "authority-a",
            input: localSlim,
          });

          const release = yield* Deferred.make<void>();
          const retainFiber = yield* Effect.forkScoped(
            Effect.scoped(
              statuses
                .retain({
                  environmentId: ENVIRONMENT_ID,
                  cwd: "/repo",
                  omitWorkingTreeFiles: false,
                })
                .pipe(Effect.andThen(Deferred.await(release))),
            ),
          );
          expect(yield* Queue.take(harness.subscriptions)).toEqual({
            authority: "authority-a",
            input: fullFiles,
          });

          yield* harness.setAuthority("authority-b");
          const first = yield* Queue.take(harness.subscriptions);
          if (first.input.omitWorkingTreeFiles === false) {
            expect(first).toEqual({ authority: "authority-b", input: fullFiles });
          } else {
            expect(first).toEqual({ authority: "authority-b", input: localSlim });
            expect(yield* Queue.take(harness.subscriptions)).toEqual({
              authority: "authority-b",
              input: fullFiles,
            });
          }

          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(retainFiber);
        }),
      ).pipe(Effect.provide(harness.layer));
    }),
  );
});
