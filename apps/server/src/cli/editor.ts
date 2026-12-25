import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { PositiveInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import { EditorOpenRequestError, type EditorOpenInput } from "@t3tools/contracts/editorWorkspace";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as CliError from "effect/cli/CliError";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

const fileArgument = Argument.String("file").pipe(
  Argument.withDescription(
    "The file to open, optionally as file[:line[:column]]. Relative paths resolve from the current directory.",
  ),
);
const lineFlag = Flag.Int("line").pipe(
  Flag.withSchema(PositiveInt),
  Flag.withDescription("The 1-based line to reveal."),
  Flag.optional,
);
const columnFlag = Flag.Int("column").pipe(
  Flag.withSchema(PositiveInt),
  Flag.withDescription("The 1-based column to reveal. Requires --line."),
  Flag.optional,
);
const threadFlag = Flag.String("thread").pipe(
  Flag.withSchema(ThreadId),
  Flag.withDescription(
    "The Kode thread to open in. Overrides T3CODE_THREAD_ID; inside a Kode terminal or agent shell the thread is detected automatically.",
  ),
  Flag.optional,
);

type EditorOpenFlags = CliAuthLocationFlags & {
  readonly file: string;
  readonly line: Option.Option<number>;
  readonly column: Option.Option<number>;
  readonly thread: Option.Option<ThreadId>;
};

const isEditorOpenRequestError = Schema.is(EditorOpenRequestError);
const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);

const parsePositiveInteger = (value: string): number | null => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
};

const parseFileLocation = (
  value: string,
): { readonly file: string; readonly line: number; readonly column?: number } | null => {
  const withColumn = /^(.*):(\d+):(\d+)$/.exec(value);
  if (withColumn !== null) {
    const [, base = "", lineText = "", columnText = ""] = withColumn;
    const line = parsePositiveInteger(lineText);
    const column = parsePositiveInteger(columnText);
    if (base.length === 0 || /^[A-Za-z]:?$/.test(base) || line === null || column === null) {
      return null;
    }
    return { file: base, line, column };
  }

  const withLine = /^(.*):(\d+)$/.exec(value);
  if (withLine !== null) {
    const [, base = "", lineText = ""] = withLine;
    const line = parsePositiveInteger(lineText);
    if (base.length === 0 || /^[A-Za-z]:?$/.test(base) || line === null) {
      return null;
    }
    return { file: base, line };
  }
  return null;
};

export const resolveEditorOpenInput = Effect.fn("cli.editor.resolveInput")(function* (
  flags: Pick<EditorOpenFlags, "file" | "line" | "column" | "thread">,
) {
  const line = Option.getOrUndefined(flags.line);
  const column = Option.getOrUndefined(flags.column);
  if (column !== undefined && line === undefined) {
    const message = "--column requires --line.";
    return yield* new CliError.UserError({ cause: message, userMessage: message });
  }
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const envThreadId = Option.fromUndefinedOr(env[AGENT_THREAD_ENV]?.trim()).pipe(
    Option.filter((value) => value.length > 0),
    Option.map(ThreadId.make),
  );
  const threadId = Option.orElse(flags.thread, () => envThreadId);

  let file = flags.file;
  let resolvedLine = line;
  let resolvedColumn = column;
  if (line === undefined && column === undefined) {
    const literalPath = path.resolve(cwd, flags.file);
    const literalExists = yield* fileSystem
      .exists(literalPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (!literalExists) {
      const parsed = parseFileLocation(flags.file);
      if (parsed !== null) {
        file = parsed.file;
        resolvedLine = parsed.line;
        resolvedColumn = parsed.column;
      }
    }
  }

  return {
    path: path.resolve(cwd, file),
    ...(resolvedLine === undefined ? {} : { line: resolvedLine }),
    ...(resolvedColumn === undefined ? {} : { column: resolvedColumn }),
    ...(Option.isSome(threadId) ? { threadId: threadId.value } : {}),
  } satisfies EditorOpenInput;
});

const openEditor = Effect.fn("cli.editor.open")(function* (flags: EditorOpenFlags) {
  const input = yield* resolveEditorOpenInput(flags);
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, {
    quietLogs: true,
    prepareDirectories: false,
  });
  const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );
  if (Option.isNone(runtimeState)) {
    const message = `No running Kode server uses ${config.baseDir}. Start the Kode server, then retry.`;
    return yield* new CliError.UserError({
      cause: message,
      userMessage: message,
    });
  }

  const url = new URL("/ws", runtimeState.value.origin);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const request = yield* Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* Effect.acquireUseRelease(
      auth.issueSession({
        scopes: [AuthOrchestrationOperateScope],
        subject: "cli",
        label: "Kode editor CLI",
        ttl: Duration.minutes(1),
      }),
      (session) =>
        Effect.gen(function* () {
          const protocolLayer = RpcClient.layerProtocolSocket().pipe(
            Layer.provide(
              Socket.layerWebSocket(url.toString(), {
                headers: { authorization: `Bearer ${session.token}` },
              }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
            ),
            Layer.provide(RpcSerialization.layerJson),
          );
          return yield* Effect.gen(function* () {
            const client = yield* RpcClient.make(WsRpcGroup);
            return yield* client[WS_METHODS.editorOpen](input);
          }).pipe(
            Effect.scoped,
            Effect.provide(protocolLayer),
            Effect.timeout("30 seconds"),
            Effect.mapError((cause) =>
              isEditorOpenRequestError(cause) || isEnvironmentAuthorizationError(cause)
                ? new CliError.UserError({ cause, userMessage: cause.message })
                : new CliError.UserError({
                    cause,
                    userMessage:
                      "Could not reach the running Kode server. Make sure it is running and up to date.",
                  }),
            ),
          );
        }),
      (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );

  const location =
    request.line === undefined
      ? ""
      : `:${request.line}${request.column === undefined ? "" : `:${request.column}`}`;
  yield* Console.log(`Requested ${request.path}${location} in Kode Editor.`);
});

const editorOpenCommand = Command.make("open", {
  ...authLocationFlags,
  file: fileArgument,
  line: lineFlag,
  column: columnFlag,
  thread: threadFlag,
}).pipe(
  Command.withDescription(
    "Open a file in the running Kode Editor. Inside a Kode terminal or agent shell the thread is detected automatically; otherwise it opens in the currently viewed thread when its workspace matches. Pass --thread to choose one.",
  ),
  Command.withHandler((flags) => openEditor(flags)),
);

export const editorCommand = Command.make("editor").pipe(
  Command.withDescription("Open files in the running Kode Editor."),
  Command.withSubcommands([editorOpenCommand]),
);
