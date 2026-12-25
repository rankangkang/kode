import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsListRefsResult } from "@t3tools/contracts/git";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { EnvironmentQueryStore } from "../state/queryPersistence.ts";
import { EnvironmentCacheStore, type CachedShellSnapshot } from "../platform/persistence.ts";

/** P2 caches live only in the selected authority's scope, never in the legacy environment-id cache. */
export function makeEphemeralEnvironmentCache() {
  let shell: CachedShellSnapshot | undefined;
  let config: ServerConfig | undefined;
  const threads = new Map<string, OrchestrationV2ThreadDetailSnapshot>();
  const refs = new Map<string, VcsListRefsResult>();
  let closed = false;
  const read = <A>(load: () => A | undefined) =>
    Effect.sync(() => Option.fromUndefinedOr(closed ? undefined : load()));
  const write = (save: () => void) =>
    Effect.sync(() => {
      if (!closed) save();
    });
  const clear = Effect.sync(() => {
    shell = undefined;
    config = undefined;
    threads.clear();
    refs.clear();
  });
  const store = EnvironmentCacheStore.of({
    loadShell: Effect.fn("EphemeralEnvironmentCache.loadShell")(() => read(() => shell)),
    saveShell: Effect.fn("EphemeralEnvironmentCache.saveShell")((_, value, origin) =>
      write(() => {
        shell = { ...value, ...(origin ? { origin } : {}) };
      }),
    ),
    loadThread: Effect.fn("EphemeralEnvironmentCache.loadThread")((_, id) =>
      read(() => threads.get(id)),
    ),
    saveThread: Effect.fn("EphemeralEnvironmentCache.saveThread")((_, value) =>
      write(() => {
        threads.set(value.projection.thread.id, value);
      }),
    ),
    saveThreadIfNewer: Effect.fn("EphemeralEnvironmentCache.saveThreadIfNewer")(
      (_, snapshot, wanted) =>
        Effect.sync(() => {
          if (closed || !wanted()) return false;
          const threadId = snapshot.projection.thread.id;
          const stored = threads.get(threadId);
          if (stored !== undefined && stored.snapshotSequence >= snapshot.snapshotSequence) {
            return false;
          }
          if (!wanted()) return false;
          threads.set(threadId, snapshot);
          return true;
        }),
    ),
    removeThread: Effect.fn("EphemeralEnvironmentCache.removeThread")((_, id) =>
      write(() => {
        threads.delete(id);
      }),
    ),
    loadServerConfig: Effect.fn("EphemeralEnvironmentCache.loadServerConfig")(() =>
      read(() => config),
    ),
    saveServerConfig: Effect.fn("EphemeralEnvironmentCache.saveServerConfig")((_, value) =>
      write(() => {
        config = value;
      }),
    ),
    loadVcsRefs: Effect.fn("EphemeralEnvironmentCache.loadVcsRefs")((_, cwd) =>
      read(() => refs.get(cwd)),
    ),
    saveVcsRefs: Effect.fn("EphemeralEnvironmentCache.saveVcsRefs")((_, cwd, value) =>
      write(() => {
        refs.set(cwd, value);
      }),
    ),
    removeVcsRefs: Effect.fn("EphemeralEnvironmentCache.removeVcsRefs")((_, cwd) =>
      write(() => {
        refs.delete(cwd);
      }),
    ),
    clearVcsRefs: Effect.fn("EphemeralEnvironmentCache.clearVcsRefs")(() =>
      write(() => refs.clear()),
    ),
    clear: Effect.fn("EphemeralEnvironmentCache.clear")(() => clear),
  });
  return {
    store,
    close: Effect.sync(() => {
      closed = true;
    }).pipe(Effect.andThen(clear)),
  };
}

/** Drain old writes before a selection change clears the environment-id cache. */
export const scopeLegacyCache = Effect.fn("scopeLegacyCache")(function* (
  store: EnvironmentCacheStore["Service"],
  queryStore: NonNullable<typeof EnvironmentQueryStore.Service> | null,
) {
  const writes = yield* Semaphore.make(1);
  let closed = false;
  const read = <A, E>(effect: Effect.Effect<Option.Option<A>, E>) =>
    Effect.suspend(() => (closed ? Effect.succeedNone : effect)).pipe(
      Effect.map((value) => (closed ? Option.none<A>() : value)),
    );
  const write = <E>(effect: Effect.Effect<void, E>) =>
    writes.withPermit(Effect.suspend(() => (closed ? Effect.void : effect)));
  return {
    store: EnvironmentCacheStore.of({
      loadShell: Effect.fn("ScopedLegacyCache.loadShell")((id) => read(store.loadShell(id))),
      saveShell: Effect.fn("ScopedLegacyCache.saveShell")((id, value, origin) =>
        write(store.saveShell(id, value, origin)),
      ),
      loadThread: Effect.fn("ScopedLegacyCache.loadThread")((id, thread) =>
        read(store.loadThread(id, thread)),
      ),
      saveThread: Effect.fn("ScopedLegacyCache.saveThread")((id, value) =>
        write(store.saveThread(id, value)),
      ),
      saveThreadIfNewer: Effect.fn("ScopedLegacyCache.saveThreadIfNewer")((id, value, wanted) =>
        writes.withPermit(
          Effect.suspend(() =>
            closed
              ? Effect.succeed(false)
              : store.saveThreadIfNewer(id, value, () => !closed && wanted()),
          ),
        ),
      ),
      removeThread: Effect.fn("ScopedLegacyCache.removeThread")((id, thread) =>
        write(store.removeThread(id, thread)),
      ),
      loadServerConfig: Effect.fn("ScopedLegacyCache.loadServerConfig")((id) =>
        read(store.loadServerConfig(id)),
      ),
      saveServerConfig: Effect.fn("ScopedLegacyCache.saveServerConfig")((id, value) =>
        write(store.saveServerConfig(id, value)),
      ),
      loadVcsRefs: Effect.fn("ScopedLegacyCache.loadVcsRefs")((id, cwd) =>
        read(store.loadVcsRefs(id, cwd)),
      ),
      saveVcsRefs: Effect.fn("ScopedLegacyCache.saveVcsRefs")((id, cwd, value) =>
        write(store.saveVcsRefs(id, cwd, value)),
      ),
      removeVcsRefs: Effect.fn("ScopedLegacyCache.removeVcsRefs")((id, cwd) =>
        write(store.removeVcsRefs(id, cwd)),
      ),
      clearVcsRefs: Effect.fn("ScopedLegacyCache.clearVcsRefs")((id) =>
        write(store.clearVcsRefs(id)),
      ),
      clear: Effect.fn("ScopedLegacyCache.clear")((id) => write(store.clear(id))),
    }),
    queryStore:
      queryStore === null
        ? null
        : {
            load: (id: EnvironmentId, key: string) => read(queryStore.load(id, key)),
            save: (id: EnvironmentId, key: string, payload: string) =>
              write(queryStore.save(id, key, payload)),
          },
    close: Effect.sync(() => {
      closed = true;
    }).pipe(Effect.andThen(writes.withPermit(Effect.void))),
  };
});
