import { useSyncExternalStore } from "react";

const pending = new Map<string, { promise: Promise<void> }>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function shareConnectSignIn(instanceId: string, start: () => Promise<void>) {
  const existing = pending.get(instanceId);
  if (existing) return existing.promise;
  const entry = { promise: Promise.resolve() };
  pending.set(instanceId, entry);
  entry.promise = Promise.resolve()
    .then(start)
    .finally(() => {
      if (pending.get(instanceId) === entry) {
        pending.delete(instanceId);
        notify();
      }
    });
  notify();
  return entry.promise;
}

export function useConnectSignInPending(instanceId: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => instanceId !== null && pending.has(instanceId),
    () => false,
  );
}
