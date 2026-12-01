import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { ConnectionTarget } from "../connection/model.ts";
import { followStreamInEnvironment } from "./environmentStreams.ts";
import { KodeConnectInstances } from "../connect/instances.ts";

// Legacy callers keep their existing atom keys. Every explicit V1 selection gets a new
// key, even when switching back to a previously selected account or device.
const families = new WeakMap<object, (environmentId: EnvironmentId) => Atom.Atom<string>>();
export const LEGACY_AUTHORITY = "legacy";
export function environmentAuthorityAtom<R, E>(
  runtime: Atom.AtomRuntime<R, E>,
  environmentId: EnvironmentId,
) {
  let family = families.get(runtime);
  if (!family) {
    const empty = new Map<EnvironmentId, string>();
    const authorities = runtime.atom(
      Stream.unwrap(
        Effect.serviceOption(KodeConnectInstances).pipe(
          Effect.map(
            Option.match({
              onNone: () => Stream.succeed(empty as ReadonlyMap<EnvironmentId, string>),
              onSome: (instances) => SubscriptionRef.changes(instances.authorities),
            }),
          ),
        ),
      ),
      { initialValue: empty as ReadonlyMap<EnvironmentId, string> },
    );
    family = Atom.family((id: EnvironmentId) =>
      Atom.make(
        (get) => AsyncResult.getOrElse(get(authorities), () => empty).get(id) ?? LEGACY_AUTHORITY,
      ),
    );
    families.set(runtime, family);
  }
  return family(environmentId);
}

/** Partition live/SWR atom data without changing environment/thread ids or legacy persistence. */
export function authorityScopedAtom<A, R, E>(
  runtime: Atom.AtomRuntime<R, E>,
  environmentId: EnvironmentId,
  atomFor: (authority: string) => Atom.Atom<A>,
): Atom.Atom<A> {
  const authority = environmentAuthorityAtom(runtime, environmentId);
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
      if (mounted.size === 0) refresh(atomFor(LEGACY_AUTHORITY));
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

export function followAuthorityStream<A, E, R>(
  environmentId: EnvironmentId,
  authority: string,
  stream: Stream.Stream<A, E, R>,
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
  );
}

export function authorityScopedWritable<A, R, E>(
  runtime: Atom.AtomRuntime<R, E>,
  environmentId: EnvironmentId,
  atomFor: (authority: string) => Atom.Writable<A, A>,
) {
  const authority = environmentAuthorityAtom(runtime, environmentId);
  return Atom.writable<A, A>(
    (get) => get(atomFor(get(authority))),
    (ctx, value) => ctx.set(atomFor(ctx.get(authority)), value),
  ).pipe(Atom.setIdleTTL(0));
}
