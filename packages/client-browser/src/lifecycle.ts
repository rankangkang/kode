import { Connectivity, Wakeups } from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
export function createBrowserLifecycle(
  accountChanges: Stream.Stream<"credentials-changed"> = Stream.never,
) {
  const currentNetworkStatus = () =>
    navigator.onLine ? ("online" as const) : ("offline" as const);
  const layerConnectivity = Connectivity.layer({
    status: Effect.sync(currentNetworkStatus),
    changes: Stream.callback((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const online = () => Queue.offerUnsafe(queue, "online");
          const offline = () => Queue.offerUnsafe(queue, "offline");
          window.addEventListener("online", online);
          window.addEventListener("offline", offline);
          return { online, offline };
        }),
        ({ online, offline }) =>
          Effect.sync(() => {
            window.removeEventListener("online", online);
            window.removeEventListener("offline", offline);
          }),
      ).pipe(Effect.asVoid),
    ),
  });

  interface NetworkInformationLike extends EventTarget {
    readonly type?: string;
  }

  // change also fires for same-network bandwidth and latency estimates; count only type changes.
  const networkPathChanges = Stream.callback<"network-changed">((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const connection =
          typeof navigator === "undefined"
            ? undefined
            : (navigator as Navigator & { readonly connection?: NetworkInformationLike })
                .connection;
        if (connection?.type === undefined) return undefined;
        let previous = connection.type;
        const listener = () => {
          const type = connection.type;
          if (type === undefined || type === previous) return;
          previous = type;
          Queue.offerUnsafe(queue, "network-changed");
        };
        connection.addEventListener("change", listener);
        return { connection, listener };
      }),
      (subscription) =>
        Effect.sync(() =>
          subscription?.connection.removeEventListener("change", subscription.listener),
        ),
    ).pipe(Effect.asVoid),
  );

  const layerWakeups = Wakeups.layer({
    changes: Stream.mergeAll(
      [
        Stream.callback<"application-active">((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const listener = () => {
                if (document.visibilityState === "visible") {
                  Queue.offerUnsafe(queue, "application-active");
                }
              };
              document.addEventListener("visibilitychange", listener);
              return listener;
            }),
            (listener) =>
              Effect.sync(() => {
                document.removeEventListener("visibilitychange", listener);
              }),
          ).pipe(Effect.asVoid),
        ),
        // A window left visible beside another app never fires visibilitychange when refocused.
        Stream.callback<"application-focused">((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const listener = () => {
                if (document.visibilityState === "visible") {
                  Queue.offerUnsafe(queue, "application-focused");
                }
              };
              window.addEventListener("focus", listener);
              return listener;
            }),
            (listener) =>
              Effect.sync(() => {
                window.removeEventListener("focus", listener);
              }),
          ).pipe(Effect.asVoid),
        ),
        accountChanges.pipe(Stream.map(() => "credentials-changed" as const)),
        networkPathChanges,
      ],
      { concurrency: "unbounded" },
    ),
  });

  return { layerConnectivity, layerWakeups };
}
