import { CommandId, TurnItemId, type NodeId, type RunId } from "@t3tools/contracts/baseSchemas";
import {
  BrowserOpenRequestError,
  type BrowserOpenAnswerInput,
  type BrowserOpenRequest,
  type BrowserOpenRequestStatus,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts/preview";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as PreviewManager from "./Manager.ts";

export class BrowserOpenRequests extends Context.Service<
  BrowserOpenRequests,
  {
    readonly request: (
      scope: McpThreadInvocationScope,
      input: { readonly url?: string },
    ) => Effect.Effect<PreviewSessionSnapshot, BrowserOpenRequestError>;
    readonly answer: (
      input: BrowserOpenAnswerInput,
    ) => Effect.Effect<PreviewSessionSnapshot | null, BrowserOpenRequestError>;
    readonly requests: Stream.Stream<ReadonlyArray<BrowserOpenRequest>>;
  }
>()("t3/preview/BrowserOpenRequests") {}

interface PendingRequest {
  readonly request: BrowserOpenRequest;
  readonly runId: RunId;
  readonly nodeId: NodeId;
  readonly result: Deferred.Deferred<PreviewSessionSnapshot, BrowserOpenRequestError>;
  opened?: PreviewSessionSnapshot;
  hostLabel?: string;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const previews = yield* PreviewManager.PreviewManager;
  const desktop = yield* DesktopBrowserChannel.DesktopBrowserChannel;
  const random = yield* SecureRandom.SecureRandom;
  const pending = new Map<TurnItemId, PendingRequest>();
  const updates = yield* PubSub.unbounded<ReadonlyArray<BrowserOpenRequest>>();
  const answers = yield* Semaphore.make(1);
  const publish = () =>
    PubSub.publish(
      updates,
      [...pending.values()]
        .filter((entry) => entry.opened === undefined)
        .map((entry) => entry.request),
    );
  const wrap = (cause: unknown) =>
    new BrowserOpenRequestError({ reason: "invalid_request", cause });
  const record = (
    entry: PendingRequest,
    browserStatus: BrowserOpenRequestStatus,
    failureReason?: BrowserOpenRequestError["reason"],
  ) =>
    threads
      .dispatch({
        type: "browser_open_request.record",
        commandId: CommandId.make(`browser-open:${entry.request.turnItemId}:${browserStatus}`),
        threadId: entry.request.threadId,
        runId: entry.runId,
        nodeId: entry.nodeId,
        turnItemId: entry.request.turnItemId,
        ...(entry.request.url === undefined ? {} : { url: entry.request.url }),
        browserStatus,
        ...(failureReason === undefined ? {} : { failureReason }),
        ...(entry.hostLabel === undefined ? {} : { hostLabel: entry.hostLabel }),
        ...(entry.opened === undefined
          ? {}
          : { hostId: entry.opened.desktopHostId, tabId: entry.opened.tabId }),
      })
      .pipe(Effect.mapError(wrap));

  const cancel = Effect.fn("BrowserOpenRequests.cancel")(function* (
    entry: PendingRequest,
    error: BrowserOpenRequestError,
  ) {
    if (pending.get(entry.request.turnItemId) !== entry) return;
    pending.delete(entry.request.turnItemId);
    yield* publish();
    yield* record(entry, "cancelled", error.reason).pipe(Effect.ignore);
    yield* Deferred.fail(entry.result, error);
  });

  yield* orchestrator.streamDomainEvents.pipe(
    Stream.runForEach((event) =>
      answers.withPermits(1)(
        Effect.gen(function* () {
          for (const entry of pending.values()) {
            if (event.threadId !== entry.request.threadId) continue;
            const stopped =
              event.type === "run.updated" &&
              event.payload.id === entry.runId &&
              (ThreadManagement.isTerminalRunStatus(event.payload.status) ||
                event.payload.rootNodeId !== entry.nodeId);
            const cancelled =
              event.type === "turn-item.updated" &&
              event.payload.id === entry.request.turnItemId &&
              event.payload.status === "cancelled" &&
              event.payload.type === "browser_open_request" &&
              event.payload.browserStatus !== "declined";
            if (stopped || cancelled)
              yield* cancel(entry, new BrowserOpenRequestError({ reason: "agent_stopped" }));
          }
        }),
      ),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

  const request: BrowserOpenRequests["Service"]["request"] = Effect.fn(
    "BrowserOpenRequests.request",
  )(function* (scope, input) {
    const threadId = scope.thread.threadId;
    const records = yield* threads
      .getThreadRecords(threadId, ["runs", "turnItems"], {
        runStatuses: ThreadManagement.ACTIVE_RUN_STATUSES,
        turnItemTypes: ["browser_open_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError(wrap));
    const run = ThreadManagement.latestActiveRun(records);
    if (
      run === undefined ||
      run.rootNodeId === null ||
      run.providerInstanceId !== scope.thread.providerInstanceId
    )
      return yield* new BrowserOpenRequestError({ reason: "agent_stopped" });
    if ([...pending.values()].filter((entry) => entry.request.threadId === threadId).length >= 8)
      return yield* new BrowserOpenRequestError({
        reason: "invalid_request",
        detail: "Too many native browser requests are waiting in this thread.",
      });
    const rawUrl = input.url;
    const url =
      rawUrl === undefined
        ? undefined
        : yield* Effect.try({ try: () => normalizePreviewUrl(rawUrl), catch: wrap });
    const previous = records.turnItems.findLast(
      (item) => item.type === "browser_open_request" && item.hostId !== undefined,
    );
    const preferredHostId = previous?.type === "browser_open_request" ? previous.hostId : undefined;
    const entry: PendingRequest = {
      request: {
        threadId,
        turnItemId: TurnItemId.make(`turn-item:browser-open:${yield* random.uuidV4()}`),
        ...(url === undefined ? {} : { url }),
        ...(preferredHostId === undefined ? {} : { preferredHostId }),
      },
      runId: run.id,
      nodeId: run.rootNodeId,
      result: yield* Deferred.make<PreviewSessionSnapshot, BrowserOpenRequestError>(),
    };
    return yield* Effect.acquireUseRelease(
      Effect.gen(function* () {
        pending.set(entry.request.turnItemId, entry);
        yield* record(entry, "pending").pipe(
          Effect.onError(() => Effect.sync(() => pending.delete(entry.request.turnItemId))),
        );
        yield* publish();
      }),
      () =>
        Effect.gen(function* () {
          const opened = yield* Deferred.await(entry.result).pipe(
            Effect.timeoutOrElse({
              duration: "5 minutes",
              orElse: Effect.fnUntraced(function* () {
                const error = new BrowserOpenRequestError({ reason: "timed_out" });
                yield* answers.withPermits(1)(cancel(entry, error));
                return yield* error;
              }),
            }),
          );
          const attached = yield* desktop.awaitAttached(
            { threadId, tabId: opened.tabId },
            "20 seconds",
          );
          return yield* answers.withPermits(1)(
            Effect.gen(function* () {
              if (pending.get(entry.request.turnItemId) !== entry)
                return yield* new BrowserOpenRequestError({ reason: "agent_stopped" });
              yield* record(
                entry,
                attached ? "opened" : "failed",
                attached ? undefined : "desktop_unavailable",
              );
              pending.delete(entry.request.turnItemId);
              yield* publish();
              if (!attached)
                return yield* new BrowserOpenRequestError({ reason: "desktop_unavailable" });
              return opened;
            }),
          );
        }),
      () =>
        answers.withPermits(1)(cancel(entry, new BrowserOpenRequestError({ reason: "cancelled" }))),
    );
  });

  const answer: BrowserOpenRequests["Service"]["answer"] = Effect.fn("BrowserOpenRequests.answer")(
    (input) =>
      answers.withPermits(1)(
        Effect.gen(function* () {
          const entry = pending.get(input.turnItemId);
          if (entry === undefined || entry.request.threadId !== input.threadId)
            return yield* new BrowserOpenRequestError({ reason: "not_found" });
          if (entry.opened !== undefined)
            return yield* new BrowserOpenRequestError({ reason: "already_answered" });
          const records = yield* threads
            .getThreadRecords(input.threadId, ["runs", "turnItems"], {
              runIds: [entry.runId],
              turnItemRunId: entry.runId,
              turnItemTypes: ["browser_open_request"],
              messageRoles: [],
            })
            .pipe(Effect.mapError(wrap));
          const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
          const run = records.runs.find((candidate) => candidate.id === entry.runId);
          if (
            run === undefined ||
            ThreadManagement.isTerminalRunStatus(run.status) ||
            run.rootNodeId !== entry.nodeId
          )
            return yield* new BrowserOpenRequestError({ reason: "agent_stopped" });
          if (
            item?.type !== "browser_open_request" ||
            item.browserStatus !== "pending" ||
            item.status !== "waiting"
          )
            return yield* new BrowserOpenRequestError({ reason: "already_answered" });
          if (input.answer.type === "decline") {
            yield* record(entry, "declined");
            pending.delete(input.turnItemId);
            yield* publish();
            yield* Deferred.fail(entry.result, new BrowserOpenRequestError({ reason: "declined" }));
            return null;
          }
          const { type: _type, hostId, hostLabel, ...defaults } = input.answer;
          const opened = yield* previews
            .open({
              threadId: input.threadId,
              ...defaults,
              runtime: "desktop",
              desktopHostId: hostId,
              reveal: false,
              ...(entry.request.url === undefined ? {} : { url: entry.request.url }),
            })
            .pipe(Effect.mapError(wrap));
          entry.opened = opened;
          if (hostLabel !== undefined) entry.hostLabel = hostLabel;
          yield* record(entry, "opening").pipe(
            Effect.onError(() =>
              previews.close({ threadId: input.threadId, tabId: opened.tabId }).pipe(Effect.ignore),
            ),
          );
          yield* publish();
          yield* Deferred.succeed(entry.result, opened);
          return opened;
        }),
      ),
  );

  const requests = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(updates);
      return Stream.concat(
        Stream.make([...pending.values()].map((entry) => entry.request)),
        Stream.fromSubscription(subscription),
      );
    }),
  );
  return BrowserOpenRequests.of({ request, answer, requests });
});

export const layer = Layer.effect(BrowserOpenRequests, make);
export const layerWithDesktop = layer.pipe(Layer.provide(DesktopBrowserChannel.layer));
