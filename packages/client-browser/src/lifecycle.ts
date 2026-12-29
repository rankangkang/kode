import { Connectivity, Wakeups } from "@t3tools/client-runtime/connection";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const desktopBridge = (): DesktopBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window as Window & { readonly desktopBridge?: DesktopBridge }).desktopBridge;

// Desktop keeps the main page unthrottled while a thread pop-out is open or an agent captures a
// browser tab, and an unthrottled page reads as visible even when its window is out of view.
let desktopWindowHidden = false;
// Set only when the page itself read hidden as desktop said so: what turns it visible next is a
// capture. A pop-out's page already reads visible then, and someone may be looking at the pop-out.
let pageWasHidden = false;
const windowListeners = new Set<() => void>();
const pageListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  const onHiddenChange = desktopBridge()?.onWindowHiddenStateChange;
  if (typeof onHiddenChange === "function") {
    const setHidden = (hidden: boolean) => {
      if (hidden === desktopWindowHidden) return;
      desktopWindowHidden = hidden;
      const pageReturned = pageWasHidden;
      pageWasHidden = hidden && window.document.visibilityState === "hidden";
      for (const listener of windowListeners) listener();
      if (pageReturned) for (const listener of pageListeners) listener();
    };
    onHiddenChange(setHidden);
    // Desktop does not report the return of a window that was only covered on Windows.
    window.addEventListener("focus", () => setHidden(false));
    // A page that reads hidden is throttled again and sees its own return.
    window.document.addEventListener("visibilitychange", () => {
      if (window.document.visibilityState !== "hidden") return;
      desktopWindowHidden = false;
      pageWasHidden = false;
    });
  }
}

const isMainWindow = (view: Window) => typeof window !== "undefined" && view === window;

/** Whether `view` itself can be seen. The main window's page also draws the thread pop-outs. */
export function isWindowInView(view: Window): boolean {
  return (
    view.document.visibilityState === "visible" && !(desktopWindowHidden && isMainWindow(view))
  );
}

/** Whether `view`'s page is in use: its visibility, except when only a capture turned it visible. */
export function isPageInView(view: Window): boolean {
  return view.document.visibilityState === "visible" && !(pageWasHidden && isMainWindow(view));
}

const subscribeVisibility =
  (listeners: Set<() => void>) =>
  (listener: () => void, view: Window): (() => void) => {
    view.document.addEventListener("visibilitychange", listener);
    listeners.add(listener);
    return () => {
      view.document.removeEventListener("visibilitychange", listener);
      listeners.delete(listener);
    };
  };

export const subscribeWindowInView = subscribeVisibility(windowListeners);
export const subscribePageInView = subscribeVisibility(pageListeners);

/** Fires each time the main window's page comes back into view. */
export function subscribePageReturn(listener: () => void): () => void {
  return subscribePageInView(() => {
    if (isPageInView(window)) listener();
  }, window);
}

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

  const layerWakeups = Layer.effect(
    Wakeups.ConnectionWakeups,
    Stream.mergeAll(
      [
        // A lid wake can leave the window visible and the old socket open but silent.
        Stream.callback<"application-active-long">((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              desktopBridge()?.onSystemResume?.(() => {
                Queue.offerUnsafe(queue, "application-active-long");
              }),
            ),
            (unsubscribe) => Effect.sync(() => unsubscribe?.()),
          ).pipe(Effect.asVoid),
        ),
        Stream.callback<"application-active">((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              subscribePageReturn(() => {
                Queue.offerUnsafe(queue, "application-active");
              }),
            ),
            (unsubscribe) => Effect.sync(() => unsubscribe()),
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
    ).pipe(
      // All environments and subscriptions share one Electron listener.
      Stream.share({ capacity: "unbounded" }),
      Effect.map((changes) => ({ changes })),
    ),
  );

  return { layerConnectivity, layerWakeups };
}
