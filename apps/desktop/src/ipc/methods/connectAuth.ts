import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { reserveConnectLoopback } from "@t3tools/shared/connectLoopback";
import { setConnectRequestActive } from "../../window/RemoteRequestHeaders.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const reservations = new Map<
  string,
  {
    renderer: Electron.WebContents;
    frame: unknown;
    listener: Awaited<ReturnType<typeof reserveConnectLoopback>>;
    receiving: boolean;
  }
>();

class ConnectCallbackError extends Schema.TaggedError<ConnectCallbackError>()(
  "ConnectCallbackError",
  {
    message: Schema.String,
  },
) {}
const error = () =>
  new ConnectCallbackError({
    message: "Connect sign-in could not finish. Retry or cancel the previous sign-in.",
  });

const request = Schema.String.check(Schema.isMaxLength(16_384));

export const setConnectRequest = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CONNECT_REQUEST_ACTIVE_CHANNEL,
  payload: Schema.Struct({ url: request, active: Schema.Boolean }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.connectAuth.setRequest")(function* (input, event) {
    const url = URL.parse(input.url);
    const frame = event && Electron.webContents.fromId(event.sender.id)?.mainFrame;
    if (
      !frame ||
      frame !== event?.senderFrame ||
      url?.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash
    )
      return yield* error();
    setConnectRequestActive(frame, url.href, input.active);
  }),
});

export const reserveConnectAuth = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RESERVE_CONNECT_AUTH_CHANNEL,
  payload: Schema.Void,
  result: Schema.Struct({ id: Schema.String, redirectUri: Schema.String }),
  handler: Effect.fn("desktop.ipc.connectAuth.reserve")(function* (_, event) {
    const renderer = event && Electron.webContents.fromId(event.sender.id);
    if (!renderer || renderer.isDestroyed() || reservations.size >= 8) return yield* error();
    const frame = event.senderFrame;
    const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
    let listener: Awaited<ReturnType<typeof reserveConnectLoopback>> | undefined;
    let abandoned = false;
    const cancel = () => {
      abandoned = true;
      cleanup();
      listener?.cancel();
    };
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) cancel();
    };
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      reservations.delete(id);
      if (!renderer.isDestroyed()) {
        renderer.removeListener("did-start-navigation", onNavigation);
        renderer.removeListener("render-process-gone", cancel);
        renderer.removeListener("destroyed", cancel);
      }
    };
    renderer.on("did-start-navigation", onNavigation);
    renderer.on("render-process-gone", cancel);
    renderer.on("destroyed", cancel);
    const reserved = yield* Effect.tryPromise({
      try: async () => {
        listener = await reserveConnectLoopback();
        if (abandoned) listener.cancel();
        return listener;
      },
      catch: error,
    }).pipe(
      Effect.onExit((exit) =>
        exit._tag === "Failure"
          ? Effect.sync(() => {
              cancel();
              cleanup();
            })
          : Effect.void,
      ),
    );
    if (abandoned || renderer.isDestroyed() || renderer.mainFrame !== frame) {
      reserved.cancel();
      cleanup();
      return yield* error();
    }
    reservations.set(id, { renderer, frame, listener: reserved, receiving: false });
    void reserved.result.then(cleanup, cleanup);
    return { id, redirectUri: reserved.redirectUri };
  }),
});

export const receiveConnectAuth = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECEIVE_CONNECT_AUTH_CHANNEL,
  payload: Schema.Struct({ id: Schema.String, authorizationUrl: request, issuer: request }),
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.connectAuth.receive")(function* (input, event) {
    const reservation = reservations.get(input.id);
    if (
      !reservation ||
      reservation.receiving ||
      reservation.renderer.isDestroyed() ||
      reservation.renderer.id !== event?.sender.id ||
      reservation.frame !== event.senderFrame ||
      reservation.renderer.mainFrame !== reservation.frame
    )
      return yield* error();
    reservation.receiving = true;
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const context = yield* Effect.context<ElectronShell.ElectronShell>();
    const runPromise = Effect.runPromiseWith(context);
    const callback = yield* Effect.tryPromise({
      try: () =>
        reservation.listener.receive(input.authorizationUrl, input.issuer, (url) =>
          runPromise(shell.openExternal(url)),
        ),
      catch: error,
    }).pipe(Effect.onInterrupt(() => Effect.sync(reservation.listener.cancel)));
    const window = yield* windows.currentMainOrFirst;
    if (Option.isSome(window)) yield* windows.reveal(window.value);
    return callback;
  }),
});

export const cancelConnectAuth = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CANCEL_CONNECT_AUTH_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: (id, event) =>
    Effect.sync(() => {
      const reservation = reservations.get(id);
      if (
        reservation &&
        !reservation.renderer.isDestroyed() &&
        reservation.renderer.id === event?.sender.id &&
        reservation.frame === event.senderFrame
      )
        reservation.listener.cancel();
    }),
});
