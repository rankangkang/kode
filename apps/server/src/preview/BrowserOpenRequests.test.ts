import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { BrowserOpenRequest, BrowserOpenRequestStatus } from "@t3tools/contracts/preview";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BrowserOpenRequests from "./BrowserOpenRequests.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as PreviewManager from "./Manager.ts";

const threadId = ThreadId.make("thread-browser");
const scope = {
  thread: { threadId, providerInstanceId: ProviderInstanceId.make("codex") },
} as McpThreadInvocationScope;

const fixture = Effect.gen(function* () {
  const run = {
    id: RunId.make("run-1"),
    rootNodeId: NodeId.make("root-1"),
    ordinal: 1,
    providerInstanceId: scope.thread.providerInstanceId,
    status: "running",
  };
  const items: Array<{
    id: BrowserOpenRequest["turnItemId"];
    type: "browser_open_request";
    browserStatus: BrowserOpenRequestStatus;
    status: "waiting" | "running" | "completed" | "failed" | "cancelled";
    hostId?: string;
    failureReason?: string;
  }> = [];
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const attachment = yield* Deferred.make<boolean>();
  const attaching = yield* Deferred.make<void>();
  const recorded = yield* Queue.unbounded<BrowserOpenRequestStatus>();
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.fromQueue(events) }),
    Layer.mock(DesktopBrowserChannel.DesktopBrowserChannel)({
      available: false,
      remoteAccess: () => undefined,
      forgetRemote: () => undefined,
      isShown: () => false,
      isRecording: () => false,
      loadFailure: () => undefined,
      awaitAttached: () =>
        Deferred.succeed(attaching, undefined).pipe(Effect.andThen(Deferred.await(attachment))),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadRecords: () => Effect.sync(() => ({ runs: [run], turnItems: items }) as never),
      dispatch: (command) =>
        Effect.gen(function* () {
          if (command.type === "browser_open_request.record") {
            const item = {
              id: command.turnItemId,
              type: "browser_open_request" as const,
              browserStatus: command.browserStatus,
              status:
                command.browserStatus === "pending"
                  ? ("waiting" as const)
                  : command.browserStatus === "opening"
                    ? ("running" as const)
                    : command.browserStatus === "opened"
                      ? ("completed" as const)
                      : command.browserStatus === "failed"
                        ? ("failed" as const)
                        : ("cancelled" as const),
              ...(command.hostId === undefined ? {} : { hostId: command.hostId }),
              ...(command.failureReason === undefined
                ? {}
                : { failureReason: command.failureReason }),
            };
            const index = items.findIndex((entry) => entry.id === item.id);
            if (index === -1) items.push(item);
            else items[index] = item;
            yield* Queue.offer(recorded, command.browserStatus);
          }
          return {} as never;
        }),
    }),
  );
  const services = BrowserOpenRequests.layer.pipe(
    Layer.provideMerge(Layer.effect(PreviewManager.PreviewManager, PreviewManager.make)),
    Layer.provide(dependencies),
  );
  const context = yield* Layer.build(services);
  return yield* Effect.gen(function* () {
    const requests = yield* BrowserOpenRequests.BrowserOpenRequests;
    const previews = yield* PreviewManager.PreviewManager;
    const next = requests.requests.pipe(
      Stream.filter((pending) => pending.length > 0),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    return { requests, previews, run, items, events, next, attachment, attaching, recorded };
  }).pipe(Effect.provide(context));
});

it.effect(
  "requires consent for the exact thread and creates one native tab when two devices answer",
  () =>
    Effect.gen(function* () {
      const { requests, previews, next, items, attachment, attaching } = yield* fixture;
      const waiting = yield* requests
        .request(scope, { url: "https://intranet.example/form" })
        .pipe(Effect.forkScoped);
      const [request] = yield* next;
      assert.equal((yield* previews.list({ threadId })).sessions.length, 0);
      const wrongThread = yield* requests
        .answer({
          threadId: ThreadId.make("other"),
          turnItemId: request!.turnItemId,
          answer: { type: "open", hostId: "other-device" },
        })
        .pipe(Effect.flip);
      assert.equal(wrongThread.reason, "not_found");
      const results = yield* Effect.forEach(
        ["laptop", "desktop"],
        (hostId) =>
          requests
            .answer({ threadId, turnItemId: request!.turnItemId, answer: { type: "open", hostId } })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );
      assert.equal(results.filter((result) => result._tag === "Success").length, 1);
      yield* Deferred.await(attaching);
      assert.equal(items[0]?.browserStatus, "opening");
      yield* Deferred.succeed(attachment, true);
      const opened = yield* Fiber.join(waiting);
      assert.equal(items[0]?.browserStatus, "opened");
      assert.equal(opened.runtime, "desktop");
      assert.isTrue(opened.desktopHostId === "laptop" || opened.desktopHostId === "desktop");
      assert.equal((yield* previews.list({ threadId })).sessions.length, 1);
      const another = yield* requests.request(scope, {}).pipe(Effect.forkScoped);
      const [subsequent] = yield* next;
      assert.equal(subsequent?.preferredHostId, opened.desktopHostId);
      yield* Fiber.interrupt(another);
    }),
);

it.effect.each(["decline", "timeout", "stop"] as const)(
  "%s leaves no native tab and a late answer cannot open one",
  (action) =>
    Effect.gen(function* () {
      const { requests, previews, next, run, events } = yield* fixture;
      const waiting = yield* requests.request(scope, {}).pipe(Effect.flip, Effect.forkScoped);
      const [request] = yield* next;
      if (action === "decline")
        yield* requests.answer({
          threadId,
          turnItemId: request!.turnItemId,
          answer: { type: "decline" },
        });
      else if (action === "timeout") yield* TestClock.adjust("5 minutes");
      else {
        run.status = "cancelled";
        yield* Queue.offer(events, { type: "run.updated", threadId, payload: run } as never);
      }
      const error = yield* Fiber.join(waiting);
      assert.equal(
        error.reason,
        action === "decline" ? "declined" : action === "timeout" ? "timed_out" : "agent_stopped",
      );
      const late = yield* requests
        .answer({
          threadId,
          turnItemId: request!.turnItemId,
          answer: { type: "open", hostId: "laptop" },
        })
        .pipe(Effect.flip);
      assert.equal(late.reason, "not_found");
      assert.equal((yield* previews.list({ threadId })).sessions.length, 0);
    }),
);

it.effect("a disconnected desktop records failure and keeps the single approved tab", () =>
  Effect.gen(function* () {
    const { requests, previews, next, items, attachment, attaching } = yield* fixture;
    const waiting = yield* requests.request(scope, {}).pipe(Effect.flip, Effect.forkScoped);
    const [request] = yield* next;
    const opened = yield* requests.answer({
      threadId,
      turnItemId: request!.turnItemId,
      answer: { type: "open", hostId: "laptop" },
    });
    yield* Deferred.await(attaching);
    assert.equal(items[0]?.browserStatus, "opening");
    yield* Deferred.succeed(attachment, false);
    assert.equal((yield* Fiber.join(waiting)).reason, "desktop_unavailable");
    assert.equal(items[0]?.browserStatus, "failed");
    assert.equal(items[0]?.failureReason, "desktop_unavailable");
    assert.deepEqual(
      (yield* previews.list({ threadId })).sessions.map((tab) => tab.tabId),
      [opened!.tabId],
    );
    const retry = yield* requests.request(scope, {}).pipe(Effect.forkScoped);
    const [subsequent] = yield* next;
    assert.equal(subsequent?.preferredHostId, "laptop");
    yield* Fiber.interrupt(retry);
  }),
);

it.effect(
  "Stop during connection keeps the approved tab and a late attach cannot report success",
  () =>
    Effect.gen(function* () {
      const { requests, previews, next, items, run, events, attachment, attaching, recorded } =
        yield* fixture;
      const waiting = yield* requests.request(scope, {}).pipe(Effect.flip, Effect.forkScoped);
      const [request] = yield* next;
      yield* requests.answer({
        threadId,
        turnItemId: request!.turnItemId,
        answer: { type: "open", hostId: "laptop" },
      });
      yield* Deferred.await(attaching);
      assert.equal(yield* Queue.take(recorded), "pending");
      assert.equal(yield* Queue.take(recorded), "opening");
      run.status = "cancelled";
      yield* Queue.offer(events, { type: "run.updated", threadId, payload: run } as never);
      assert.equal(yield* Queue.take(recorded), "cancelled");
      yield* Deferred.succeed(attachment, true);
      assert.equal((yield* Fiber.join(waiting)).reason, "agent_stopped");
      assert.equal(items[0]?.browserStatus, "cancelled");
      assert.equal((yield* previews.list({ threadId })).sessions.length, 1);
    }),
);
