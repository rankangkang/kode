import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { ConnectionTarget } from "../connection/model.ts";
import { followStreamInEnvironment } from "./environmentStreams.ts";
import { KodeConnectInstances } from "../connect/instances.ts";

interface AuthorityTracker {
  readonly family: (environmentId: EnvironmentId) => Atom.Atom<string>;
  readonly current: (environmentId: EnvironmentId) => string;
}
// Legacy callers keep their existing atom keys. Every explicit V1 selection gets a new
// key, even when switching back to a previously selected account or device.
const trackers = new WeakMap<object, AuthorityTracker>();
export const LEGACY_AUTHORITY = "legacy";

function trackerFor<R, E>(runtime: Atom.AtomRuntime<R, E>): AuthorityTracker {
  let tracker = trackers.get(runtime);
  if (!tracker) {
    const empty = new Map<EnvironmentId, string>();
    let latest: ReadonlyMap<EnvironmentId, string> = empty;
    const authorities = runtime
      .atom(
        Stream.unwrap(
          Effect.serviceOption(KodeConnectInstances).pipe(
            Effect.map(
              Option.match({
                onNone: () => Stream.succeed(empty as ReadonlyMap<EnvironmentId, string>),
                onSome: (instances) =>
                  SubscriptionRef.changes(instances.authorities).pipe(
                    Stream.tap((value) =>
                      Effect.sync(() => {
                        latest = value;
                      }),
                    ),
                  ),
              }),
            ),
          ),
        ),
        { initialValue: empty as ReadonlyMap<EnvironmentId, string> },
      )
      .pipe(Atom.keepAlive);
    const family = Atom.family((id: EnvironmentId) =>
      Atom.make((get) => {
        const current = AsyncResult.getOrElse(get(authorities), () => latest);
        return current.get(id) ?? LEGACY_AUTHORITY;
      }),
    );
    tracker = {
      family,
      current: (id) => latest.get(id) ?? LEGACY_AUTHORITY,
    };
    trackers.set(runtime, tracker);
  }
  return tracker;
}

export function environmentAuthorityAtom<R, E>(
  runtime: Atom.AtomRuntime<R, E>,
  environmentId: EnvironmentId,
) {
  return trackerFor(runtime).family(environmentId);
}

/** Partition live/SWR atom data without changing environment/thread ids or legacy persistence. */
export function authorityScopedAtom<A, R, E>(
  runtime: Atom.AtomRuntime<R, E>,
  environmentId: EnvironmentId,
  atomFor: (authority: string) => Atom.Atom<A>,
): Atom.Atom<A> {
  const tracker = trackerFor(runtime);
  const authority = tracker.family(environmentId);
  const mounted = new Map<Atom.Atom<A>, number>();
  return Atom.readable(
    (get) => {
      const atom = atomFor(get(authority));
      mounted.set(atom, (mounted.get(atom) ?? 0) + 1);
      get.addFinalizer(() => {
        const count = mounted.get(atom) ?? 0;
        if (count <= 1) mounted.delete(atom);
        else mounted.set(atom, count - 1);
      });
      return get(atom);
    },
    (refresh) => {
      if (mounted.size === 0) refresh(atomFor(tracker.current(environmentId)));
      else {
        // Refresh can synchronously replace the subscription being traversed.
        const current = [...mounted.keys()];
        for (const atom of current) refresh(atom);
      }
    },
  ).pipe(Atom.setIdleTTL(0));
}

export function targetMatchesAuthority(
  supervisor: { readonly target: ConnectionTarget; readonly authorityKey?: string },
  authority: string,
): boolean {
  const target = supervisor.target;
  return (
    (supervisor.authorityKey ??
      (target._tag === "KodeConnectConnectionTarget" ? target.selectionId : LEGACY_AUTHORITY)) ===
    authority
  );
}
const authorityFor = (
  authorities: ReadonlyMap<EnvironmentId, string>,
  environmentId: EnvironmentId,
) => authorities.get(environmentId) ?? LEGACY_AUTHORITY;

export const currentEnvironmentAuthority = (environmentId: EnvironmentId) =>
  Effect.serviceOption(KodeConnectInstances).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(LEGACY_AUTHORITY),
        onSome: (instances) =>
          SubscriptionRef.get(instances.authorities).pipe(
            Effect.map((authorities) => authorityFor(authorities, environmentId)),
          ),
      }),
    ),
  );

export const environmentAuthorityChanges = (environmentId: EnvironmentId) =>
  Stream.unwrap(
    Effect.serviceOption(KodeConnectInstances).pipe(
      Effect.map(
        Option.match({
          onNone: () => Stream.succeed(LEGACY_AUTHORITY),
          onSome: (instances) =>
            SubscriptionRef.changes(instances.authorities).pipe(
              Stream.map((authorities) => authorityFor(authorities, environmentId)),
              Stream.changes,
            ),
        }),
      ),
    ),
  );

export function followAuthorityStream<A, E, R>(
  environmentId: EnvironmentId,
  authority: string,
  stream: Stream.Stream<A, E, R>,
  options?: {
    readonly onRemoved?: Stream.Stream<
      A,
      E,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
  },
) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      Effect.serviceOption(EnvironmentSupervisor.EnvironmentSupervisor).pipe(
        Effect.map((supervisor) =>
          (
            Option.isSome(supervisor)
              ? targetMatchesAuthority(supervisor.value, authority)
              : authority === LEGACY_AUTHORITY
          )
            ? stream
            : Stream.empty,
        ),
      ),
    ),
    options,
  );
}
