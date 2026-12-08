import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { receiveOAuthCallback, cancelOAuthCallback } from "@t3tools/shared/codexAuthCallback";
import {
  MCP_SIGN_IN_TIMEOUT_MS,
  loopbackAuthorizationRequest,
  oauthCallbackUrl,
} from "@t3tools/shared/oauthCallback";
import {
  receiveCodexAuthCallback,
  cancelCodexAuthCallback,
  CodexAuthCallbackError,
} from "../../app/CodexAuthCallback.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const Request = Schema.String.check(Schema.isMaxLength(16_384));

class McpAuthCallbackError extends Schema.TaggedError<McpAuthCallbackError>()(
  "McpAuthCallbackError",
  {},
) {
  override get message() {
    return "Could not receive MCP sign-in on this computer. Try again or paste the redirect URL.";
  }
}

export const receiveMcpAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECEIVE_MCP_AUTH_CALLBACK_CHANNEL,
  payload: Schema.Struct({
    authorizationUrl: Request,
    openBrowser: Schema.Boolean,
    timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MCP_SIGN_IN_TIMEOUT_MS })),
  }),
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.mcpAuth.receive")(function* ({
    authorizationUrl,
    openBrowser,
    timeoutMs,
  }) {
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const context = yield* Effect.context<ElectronShell.ElectronShell>();
    const runPromise = Effect.runPromiseWith(context);
    const callbackUrl = yield* Effect.tryPromise({
      try: (signal) =>
        receiveOAuthCallback(
          loopbackAuthorizationRequest(authorizationUrl),
          (url) => (openBrowser ? runPromise(shell.openExternal(url)) : Promise.resolve(true)),
          undefined,
          signal,
          oauthCallbackUrl,
          { timeoutMs, openBrowserOnBindError: openBrowser },
        ),
      catch: () => new McpAuthCallbackError(),
    });
    const window = yield* windows.currentMainOrFirst;
    if (Option.isSome(window)) yield* windows.reveal(window.value);
    return callbackUrl;
  }),
});

export const cancelMcpAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CANCEL_MCP_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.Void,
  handler: (authorizationUrl) =>
    Effect.try({
      try: () => cancelOAuthCallback(loopbackAuthorizationRequest(authorizationUrl).state),
      catch: () => new McpAuthCallbackError(),
    }),
});

export const receiveProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.providerAuth.receive")(function* (authorizationUrl) {
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const context = yield* Effect.context<ElectronShell.ElectronShell>();
    const runPromise = Effect.runPromiseWith(context);
    const callbackUrl = yield* Effect.tryPromise({
      try: (signal) =>
        receiveCodexAuthCallback(
          authorizationUrl,
          (url) => runPromise(shell.openExternal(url)),
          undefined,
          signal,
        ),
      catch: () =>
        new CodexAuthCallbackError({
          detail:
            "Could not receive ChatGPT sign-in on this computer. Try again or paste the redirect URL.",
        }),
    });
    const window = yield* windows.currentMainOrFirst;
    if (Option.isSome(window)) yield* windows.reveal(window.value);
    return callbackUrl;
  }),
});

export const cancelProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.Void,
  handler: (authorizationUrl) =>
    Effect.try({
      try: () => cancelCodexAuthCallback(authorizationUrl),
      catch: () => new CodexAuthCallbackError({ detail: "Invalid ChatGPT sign-in request." }),
    }),
});
