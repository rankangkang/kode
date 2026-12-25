import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsStatusResult, VcsStatusSubscriptionInput } from "@t3tools/contracts/git";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { applyGitStatusStreamEvent } from "@t3tools/shared/git";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { type EnvironmentRpcStreamFailure, subscribe } from "../rpc/client.ts";
import { environmentAuthorityChanges, followAuthorityStream } from "./environmentAuthority.ts";
import * as SharedSubscriptions from "./sharedSubscriptions.ts";

export interface VcsCheckout {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
}

/**
 * A checkout whose status to follow; `includeRemote: false` asks for cached remote status only.
 * The working-tree file list is left out unless `omitWorkingTreeFiles` is `false`.
 */
export interface VcsStatusTarget extends VcsCheckout {
  readonly includeRemote?: boolean | undefined;
  readonly omitWorkingTreeFiles?: boolean | undefined;
}

interface AuthorityScopedCheckout extends VcsCheckout {
  readonly authority: string;
}

export type VcsStatusError = EnvironmentRpcStreamFailure<typeof WS_METHODS.subscribeVcsStatus>;

type StatusMode = "local:slim" | "full:slim" | "local:files" | "full:files";

const encodeStatusMode = (includeRemote: boolean, includeFiles: boolean): StatusMode =>
  `${includeRemote ? "full" : "local"}:${includeFiles ? "files" : "slim"}`;

const decodeStatusMode = (mode: StatusMode) => ({
  includeRemote: mode.startsWith("full:"),
  includeFiles: mode.endsWith(":files"),
});

const targetMode = (target: VcsStatusTarget): StatusMode =>
  encodeStatusMode(target.includeRemote !== false, target.omitWorkingTreeFiles === false);

interface CheckoutReaders {
  readers: number;
  remote: number;
  files: number;
  activeStreams: number;
  reconcileScheduled: boolean;
  readonly mode: SubscriptionRef.SubscriptionRef<StatusMode>;
}

/** The server's status stream for a checkout in one mode. */
const subscribeVcsStatus = (cwd: string, mode: StatusMode) => {
  const { includeRemote, includeFiles } = decodeStatusMode(mode);
  const input: VcsStatusSubscriptionInput = {
    cwd,
    ...(includeRemote ? {} : { includeRemote: false }),
    omitWorkingTreeFiles: !includeFiles,
  };
  return subscribe(WS_METHODS.subscribeVcsStatus, input);
};

export class VcsStatuses extends Context.Service<
  VcsStatuses,
  {
    /** The checkout's status as one reader of it: its mode joins the subscription's while the stream runs. */
    readonly changes: (target: VcsStatusTarget) => Stream.Stream<VcsStatusResult, VcsStatusError>;
    /** Holds a reader's mode on the checkout's subscription for the scope. */
    readonly retain: (target: VcsStatusTarget) => Effect.Effect<void, never, Scope.Scope>;
    /** The checkout's status in the mode its readers need, without adding a reader. */
    readonly checkout: (checkout: VcsCheckout) => Stream.Stream<VcsStatusResult, VcsStatusError>;
  }
>()("@t3tools/client-runtime/state/vcsStatuses") {}

// A control that remounts within this time keeps the subscription instead of resubscribing.
const IDLE_TIME_TO_LIVE = "10 seconds";

const make = Effect.gen(function* () {
  const serviceScope = yield* Effect.scope;
  const checkouts = new Map<string, CheckoutReaders>();
  const checkoutKey = ({ environmentId, cwd, authority }: AuthorityScopedCheckout) =>
    JSON.stringify([environmentId, cwd, authority]);
  const pruneCheckout = (key: string, state: CheckoutReaders) => {
    if (state.readers === 0 && state.activeStreams === 0 && checkouts.get(key) === state) {
      checkouts.delete(key);
    }
  };
  const readersFor = Effect.fn("VcsStatuses.readersFor")(function* (key: string) {
    const existing = checkouts.get(key);
    if (existing !== undefined) return existing;
    const state: CheckoutReaders = {
      readers: 0,
      remote: 0,
      files: 0,
      activeStreams: 0,
      reconcileScheduled: false,
      mode: yield* SubscriptionRef.make<StatusMode>("local:slim"),
    };
    const published = checkouts.get(key);
    if (published !== undefined) return published;
    checkouts.set(key, state);
    return state;
  });
  // Once the last reader leaves, the idle subscription keeps its mode so it never reopens.
  const reconcile = (state: CheckoutReaders) =>
    SubscriptionRef.update(state.mode, (current) =>
      state.readers === 0 ? current : encodeStatusMode(state.remote > 0, state.files > 0),
    );
  // Yield once so readers leaving together are all counted before the mode narrows.
  const scheduleReconcile = (state: CheckoutReaders) =>
    state.reconcileScheduled
      ? Effect.void
      : Effect.sync(() => {
          state.reconcileScheduled = true;
        }).pipe(
          Effect.andThen(
            Effect.yieldNow.pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  state.reconcileScheduled = false;
                  return reconcile(state);
                }),
              ),
              Effect.forkIn(serviceScope),
            ),
          ),
          Effect.asVoid,
        );
  // A new reader widens the mode at once; narrowing waits for `scheduleReconcile`.
  const adjust = Effect.fn("VcsStatuses.adjust")(function* (
    key: string,
    state: CheckoutReaders,
    mode: StatusMode,
    delta: 1 | -1,
  ) {
    const { includeRemote, includeFiles } = decodeStatusMode(mode);
    state.readers = Math.max(0, state.readers + delta);
    if (includeRemote) state.remote = Math.max(0, state.remote + delta);
    if (includeFiles) state.files = Math.max(0, state.files + delta);
    if (delta === 1) {
      const upgraded = yield* SubscriptionRef.updateAndGet(state.mode, (currentMode) => {
        const current = decodeStatusMode(currentMode);
        return encodeStatusMode(
          current.includeRemote || state.remote > 0,
          current.includeFiles || state.files > 0,
        );
      });
      if (upgraded === encodeStatusMode(state.remote > 0, state.files > 0)) return;
    } else {
      pruneCheckout(key, state);
    }
    yield* scheduleReconcile(state);
  });

  const statuses = yield* SharedSubscriptions.make({
    lookup: (checkout: AuthorityScopedCheckout) =>
      Stream.unwrap(
        Effect.map(readersFor(checkoutKey(checkout)), (state) => {
          state.activeStreams += 1;
          return followAuthorityStream(
            checkout.environmentId,
            checkout.authority,
            SubscriptionRef.changes(state.mode).pipe(
              Stream.changes,
              // One live server stream per checkout; a mode change replaces it and keeps the last status.
              Stream.switchMap((mode) => subscribeVcsStatus(checkout.cwd, mode)),
            ),
          ).pipe(
            Stream.mapAccum(
              () => null as VcsStatusResult | null,
              (current, event) => {
                const next = applyGitStatusStreamEvent(current, event);
                return [next, [next]] as const;
              },
            ),
            Stream.ensuring(
              Effect.sync(() => {
                state.activeStreams = Math.max(0, state.activeStreams - 1);
                pruneCheckout(checkoutKey(checkout), state);
              }),
            ),
          );
        }),
      ),
    idleTimeToLive: IDLE_TIME_TO_LIVE,
  });
  // A fresh plain object: Effect compares those by value, so a reader's own fields cannot leak in.
  const checkoutFor = (target: VcsCheckout, authority: string) =>
    statuses({ environmentId: target.environmentId, cwd: target.cwd, authority });
  const checkout = (target: VcsCheckout) =>
    environmentAuthorityChanges(target.environmentId).pipe(
      Stream.switchMap((authority) => checkoutFor(target, authority)),
    );
  const retainUnder = (target: VcsStatusTarget, authority: string) => {
    const key = checkoutKey({
      environmentId: target.environmentId,
      cwd: target.cwd,
      authority,
    });
    const mode = targetMode(target);
    return Effect.acquireRelease(
      Effect.tap(readersFor(key), (state) => adjust(key, state, mode, 1)),
      (state) => adjust(key, state, mode, -1),
    ).pipe(Effect.asVoid);
  };
  const retain = Effect.fn("VcsStatuses.retain")(function* (target: VcsStatusTarget) {
    const ready = yield* Deferred.make<void>();
    yield* Effect.forkScoped(
      environmentAuthorityChanges(target.environmentId).pipe(
        Stream.switchMap((authority) =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* retainUnder(target, authority);
              yield* Deferred.succeed(ready, undefined);
              return Stream.never;
            }),
          ),
        ),
        Stream.runDrain,
      ),
    );
    yield* Deferred.await(ready);
  });
  return VcsStatuses.of({
    changes: (target) =>
      environmentAuthorityChanges(target.environmentId).pipe(
        Stream.switchMap((authority) =>
          Stream.unwrap(Effect.as(retainUnder(target, authority), checkoutFor(target, authority))),
        ),
      ),
    retain,
    checkout,
  });
});

export const layer: Layer.Layer<VcsStatuses, never, EnvironmentRegistry> = Layer.effect(
  VcsStatuses,
  make,
);
