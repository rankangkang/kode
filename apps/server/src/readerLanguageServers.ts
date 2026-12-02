import {
  isReaderTypeScriptPath,
  type ReaderLanguageServerStatus,
  type ReaderLanguageServers,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { installedReaderCompiler } from "./readerLanguageClient.ts";

export interface LanguageServer {
  readonly name: string;
  readonly languages: Readonly<Record<string, string>>;
  readonly command: string | undefined;
  readonly args: ReadonlyArray<string>;
  readonly source: ReaderLanguageServerStatus["source"];
  readonly setup: string;
  readonly initializationOptions?: unknown;
  readonly waitForInitialIndex?: boolean;
}

const presets: readonly LanguageServer[] = [
  {
    name: "Python · Pyright",
    languages: { ".py": "python", ".pyi": "python", ".pyw": "python" },
    command: "pyright-langserver",
    args: ["--stdio"],
    source: "path",
    setup: "Run npm install -g pyright on this host and add pyright-langserver to PATH.",
  },
  {
    name: "Go · gopls",
    languages: { ".go": "go" },
    command: "gopls",
    args: [],
    source: "path",
    setup: "Run go install golang.org/x/tools/gopls@latest on this host and add gopls to PATH.",
  },
  {
    name: "Rust · rust-analyzer",
    languages: { ".rs": "rust" },
    command: "rust-analyzer",
    args: [],
    source: "path",
    setup:
      "Run rustup component add rust-analyzer rust-src on this host and add rust-analyzer to PATH.",
  },
  {
    name: "C / C++ · clangd",
    languages: {
      ".c": "c",
      ".h": "c",
      ".cc": "cpp",
      ".cpp": "cpp",
      ".cxx": "cpp",
      ".c++": "cpp",
      ".hh": "cpp",
      ".hpp": "cpp",
      ".hxx": "cpp",
      ".h++": "cpp",
      ".m": "objective-c",
      ".mm": "objective-cpp",
    },
    command: "clangd",
    args: ["--background-index"],
    waitForInitialIndex: true,
    source: "path",
    setup: "Install clangd (LLVM) on this host and add clangd to PATH.",
  },
  {
    name: "Swift · SourceKit-LSP",
    languages: { ".swift": "swift" },
    command: "sourcekit-lsp",
    args: [],
    waitForInitialIndex: true,
    source: "path",
    setup:
      "Install a Swift toolchain with SourceKit-LSP on this host and add sourcekit-lsp to PATH.",
  },
];

const CustomLanguageServer = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  languageId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  extensions: Schema.Array(Schema.String.check(Schema.isPattern(/^\.[a-zA-Z0-9_+-]{1,32}$/))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(64))),
  initializationOptions: Schema.optionalKey(Schema.Unknown),
});
const decodeCustomServers = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(CustomLanguageServer).check(Schema.isMaxLength(32))),
);

export const makeReaderLanguageRegistry = Effect.fn("ReaderLanguage.makeRegistry")(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const delimiter = platform === "win32" ? ";" : ":";
  // Resolve on the host, not in the worktree where the child will start.
  const hostEnv: NodeJS.ProcessEnv = {
    ...env,
    PATH: (env.PATH ?? env.Path ?? env.path ?? "")
      .split(delimiter)
      .map((entry) => (platform === "win32" ? entry.trim().replace(/^"+|"+$/g, "") : entry))
      .filter((entry) => path.isAbsolute(entry))
      .join(delimiter),
  };
  if (platform === "win32") {
    for (const key of Object.keys(hostEnv)) {
      if (key !== "PATH" && key.toUpperCase() === "PATH") delete hostEnv[key];
    }
  }
  const typescript: LanguageServer = {
    name: "TypeScript / JavaScript · TypeScript-Go",
    languages: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    command: env.KODE_TYPESCRIPT_LSP,
    args: ["--lsp", "--stdio"],
    source: env.KODE_TYPESCRIPT_LSP === undefined ? "bundled" : "configured",
    setup:
      "Update Kode on this host or set KODE_TYPESCRIPT_LSP to an absolute path to a TypeScript compiler supporting --lsp --stdio.",
  };
  const custom: LanguageServer[] = [];
  const customExtensions = new Set<string>();
  let configurationError: string | undefined;
  if (env.KODE_LANGUAGE_SERVERS) {
    const configured = decodeCustomServers(env.KODE_LANGUAGE_SERVERS);
    if (Option.isNone(configured)) {
      configurationError =
        "KODE_LANGUAGE_SERVERS must be a JSON array of language server definitions.";
    } else {
      for (const entry of configured.value) {
        const extensions = entry.extensions.map((extension) => extension.toLowerCase());
        if (
          !path.isAbsolute(entry.command) ||
          [entry.command, ...(entry.args ?? [])].some((arg) => arg.includes("\0")) ||
          new Set(extensions).size !== extensions.length ||
          extensions.some(
            (extension) => isReaderTypeScriptPath(extension) || customExtensions.has(extension),
          )
        ) {
          configurationError =
            "KODE_LANGUAGE_SERVERS requires absolute executable paths and unique non-TypeScript/JavaScript extensions.";
          break;
        }
        for (const extension of extensions) customExtensions.add(extension);
        custom.push({
          name: entry.name,
          languages: Object.fromEntries(
            extensions.map((extension) => [extension, entry.languageId]),
          ),
          command: entry.command,
          args: entry.args ?? [],
          source: "configured",
          setup: "Check the absolute executable path in KODE_LANGUAGE_SERVERS on this host.",
          initializationOptions: entry.initializationOptions,
        });
      }
    }
    if (configurationError) {
      custom.length = 0;
      customExtensions.clear();
    }
  }
  const servers = [
    typescript,
    ...presets
      .map((server) => ({
        ...server,
        languages: Object.fromEntries(
          Object.entries(server.languages).filter(
            ([extension]) => !customExtensions.has(extension),
          ),
        ),
      }))
      .filter((server) => Object.keys(server.languages).length > 0),
    ...custom,
  ];
  const find = (file: string) => {
    const extension = path.extname(file).toLowerCase();
    const server = servers.find((candidate) => Object.hasOwn(candidate.languages, extension));
    return server ? { server, languageId: server.languages[extension]! } : null;
  };
  const resolve = Effect.fn("ReaderLanguage.resolveServer")(function* (server: LanguageServer) {
    const command =
      server.source === "bundled" ? installedReaderCompiler(platform, arch) : server.command;
    if (!command || (server.source !== "path" && !path.isAbsolute(command))) return null;
    // An empty PATH must not be interpreted as the process's current directory.
    if (server.source === "path" && !hostEnv.PATH) return null;
    const executable = yield* Effect.promise(async () =>
      resolveExecutable(command, platform, hostEnv),
    );
    if (!executable || !path.isAbsolute(executable)) return null;
    return yield* resolveSpawnCommand(executable, server.args, { env: hostEnv });
  });
  const list = Effect.fn("ReaderLanguage.listServers")(function* () {
    const statuses = yield* Effect.forEach(
      servers,
      (server) =>
        resolve(server).pipe(
          Effect.map((command): ReaderLanguageServerStatus => ({
            name: server.name,
            extensions: Object.keys(server.languages),
            source: server.source,
            available: command !== null,
            setup: server.setup,
          })),
        ),
      { concurrency: 4 },
    );
    return {
      servers: statuses,
      ...(configurationError ? { configurationError } : {}),
    } satisfies ReaderLanguageServers;
  });
  return { find, resolve, list, hostEnv, platform };
});
