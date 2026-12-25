import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import {
  workspaceFileSaveKey,
  type FileSaveTarget,
  type WorkspaceFileDraft,
} from "./workspaceFileSaves";

const Draft = Schema.Struct({
  environmentId: EnvironmentId,
  cwd: Schema.String,
  relativePath: Schema.String,
  baseRevision: Schema.String,
  contents: Schema.String,
});
const isDraft = Schema.is(Draft);
const STORE = "drafts";

export function createWorkspaceFileDraftBackups(databaseName = "kode-workspace-file-drafts") {
  let database: Promise<IDBDatabase> | undefined;
  const open = () => {
    if (database) return database;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          if (database === opening) database = undefined;
        };
        db.onversionchange = () => {
          if (database === opening) database = undefined;
          db.close();
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    });
    database = opening;
    void opening.catch(() => {
      if (database === opening) database = undefined;
    });
    return opening;
  };

  const pending = new Map<string, { draft: WorkspaceFileDraft | null }>();
  let draining: Promise<boolean> | undefined;
  const flush = (): Promise<boolean> => {
    if (draining) return draining;
    if (pending.size === 0) return Promise.resolve(true);
    draining = (async () => {
      const db = await open();
      while (pending.size > 0) {
        const batch = new Map(pending);
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(STORE, "readwrite", { durability: "strict" });
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
          const store = transaction.objectStore(STORE);
          for (const [key, { draft }] of batch) {
            if (draft) store.put(draft, key);
            else store.delete(key);
          }
        });
        for (const [key, entry] of batch) {
          if (pending.get(key) === entry) pending.delete(key);
        }
      }
      return true;
    })()
      .catch(() => false)
      .finally(() => {
        draining = undefined;
      });
    return draining;
  };

  return {
    async load(): Promise<readonly WorkspaceFileDraft[]> {
      try {
        const db = await open();
        return await new Promise<readonly WorkspaceFileDraft[]>((resolve, reject) => {
          const request = db.transaction(STORE).objectStore(STORE).getAll();
          request.onsuccess = () => resolve(request.result.filter(isDraft));
          request.onerror = () => reject(request.error);
        });
      } catch {
        return [];
      }
    },
    set(target: FileSaveTarget, draft: WorkspaceFileDraft | null) {
      pending.set(workspaceFileSaveKey(target), { draft });
      void flush();
    },
    flush,
    hasPendingChanges: () => pending.size > 0,
  };
}
