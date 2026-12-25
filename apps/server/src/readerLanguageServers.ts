import {
  EditorRequestError,
  isReaderTypeScriptPath,
  type ReaderLanguageServerInstallInput,
  type ReaderLanguageServerPresetId,
  type ReaderLanguageServerStatus,
  type ReaderLanguageServers,
} from "@t3tools/contracts/editorWorkspace";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  resolveSpawnCommand,
  SpawnExecutableResolution,
  type ResolvedSpawnCommand,
} from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { ServerConfig } from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { installedReaderCompiler } from "./readerLanguageClient.ts";

export interface LanguageServer {
  readonly id: string;
  readonly kind: NonNullable<ReaderLanguageServerStatus["kind"]>;
  readonly enabled: boolean;
  readonly name: string;
  readonly languages: Readonly<Record<string, string>>;
  readonly command: string | undefined;
  readonly args: ReadonlyArray<string>;
  readonly source: ReaderLanguageServerStatus["source"];
  readonly setup: string;
  readonly initializationOptions?: unknown;
  readonly documentation?: string;
  readonly installCommand?: string;
  readonly npmPackage?: string;
  readonly workspaceData?: "java" | "php";
  readonly waitForInitialIndex?: boolean;
}

type Preset = LanguageServer & {
  readonly id: ReaderLanguageServerPresetId;
  readonly kind: "preset";
  readonly command: string;
};
const presets: readonly Preset[] = [
  {
    id: "python",
    kind: "preset",
    enabled: true,
    name: "Python · Pyright",
    npmPackage: "pyright",
    installCommand: "npm install -g pyright",
    documentation: "https://github.com/microsoft/pyright",
    languages: { ".py": "python", ".pyi": "python", ".pyw": "python" },
    command: "pyright-langserver",
    args: ["--stdio"],
    source: "path",
    setup: "Run npm install -g pyright on this host and add pyright-langserver to PATH.",
  },
  {
    id: "php",
    kind: "preset",
    enabled: true,
    name: "PHP · Intelephense",
    languages: { ".php": "php", ".phtml": "php" },
    command: "intelephense",
    args: ["--stdio"],
    source: "path",
    npmPackage: "intelephense",
    installCommand: "npm install -g intelephense",
    documentation: "https://intelephense.com/docs",
    setup: "Run npm install -g intelephense on this host and add intelephense to PATH.",
    waitForInitialIndex: true,
    workspaceData: "php",
  },
  {
    id: "go",
    kind: "preset",
    enabled: true,
    name: "Go · gopls",
    installCommand: "go install golang.org/x/tools/gopls@latest",
    documentation: "https://go.dev/gopls/",
    languages: { ".go": "go" },
    command: "gopls",
    args: [],
    source: "path",
    setup: "Run go install golang.org/x/tools/gopls@latest on this host and add gopls to PATH.",
  },
  {
    id: "rust",
    kind: "preset",
    enabled: true,
    name: "Rust · rust-analyzer",
    installCommand: "rustup component add rust-analyzer rust-src",
    documentation: "https://rust-analyzer.github.io/",
    languages: { ".rs": "rust" },
    command: "rust-analyzer",
    args: [],
    source: "path",
    setup:
      "Run rustup component add rust-analyzer rust-src on this host and add rust-analyzer to PATH.",
  },
  {
    id: "clangd",
    kind: "preset",
    enabled: true,
    name: "C / C++ · clangd",
    documentation: "https://clangd.llvm.org/installation.html",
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
    id: "swift",
    kind: "preset",
    enabled: true,
    name: "Swift · SourceKit-LSP",
    documentation: "https://github.com/swiftlang/sourcekit-lsp",
    languages: { ".swift": "swift" },
    command: "sourcekit-lsp",
    args: [],
    waitForInitialIndex: true,
    source: "path",
    setup:
      "Install a Swift toolchain with SourceKit-LSP on this host and add sourcekit-lsp to PATH.",
  },
  {
    id: "java",
    kind: "preset",
    enabled: true,
    name: "Java · Eclipse JDT LS",
    languages: { ".java": "java" },
    command: "jdtls",
    args: [],
    source: "path",
    documentation: "https://github.com/eclipse-jdtls/eclipse.jdt.ls",
    setup: "Install a supported JDK and the JDT LS command-line wrapper, then add jdtls to PATH.",
    waitForInitialIndex: true,
    workspaceData: "java",
  },
  {
    id: "kotlin",
    kind: "preset",
    enabled: true,
    name: "Kotlin · Kotlin Language Server",
    languages: { ".kt": "kotlin", ".kts": "kotlin" },
    command: "kotlin-language-server",
    args: [],
    source: "path",
    documentation: "https://github.com/fwcd/kotlin-language-server",
    setup:
      "Install Kotlin Language Server and its required JDK on this host and add kotlin-language-server to PATH.",
    waitForInitialIndex: true,
  },
  {
    id: "ruby",
    kind: "preset",
    enabled: true,
    name: "Ruby · Ruby LSP",
    languages: { ".rb": "ruby", ".rake": "ruby", ".gemspec": "ruby" },
    command: "ruby-lsp",
    args: [],
    source: "path",
    installCommand: "gem install ruby-lsp",
    documentation: "https://github.com/Shopify/ruby-lsp/blob/main/jekyll/editors.markdown",
    setup: "Install Ruby LSP for your project's Ruby version and add ruby-lsp to PATH.",
    waitForInitialIndex: true,
  },
  {
    id: "csharp",
    kind: "preset",
    enabled: true,
    name: "C# · csharp-ls",
    languages: { ".cs": "csharp" },
    command: "csharp-ls",
    args: [],
    source: "path",
    installCommand: "dotnet tool install --global csharp-ls",
    documentation: "https://github.com/razzmatazz/csharp-language-server",
    setup: "Install a supported .NET SDK and csharp-ls, then add the .NET tools directory to PATH.",
    waitForInitialIndex: true,
  },
  {
    id: "lua",
    kind: "preset",
    enabled: true,
    name: "Lua · LuaLS",
    languages: { ".lua": "lua" },
    command: "lua-language-server",
    args: [],
    source: "path",
    documentation: "https://github.com/LuaLS/lua-language-server",
    setup: "Install LuaLS on this host and add lua-language-server to PATH.",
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

type ResolvedLanguageServer = ResolvedSpawnCommand & {
  readonly managed: boolean;
  readonly executable: string;
};

export class ReaderLanguageRegistry extends Context.Service<
  ReaderLanguageRegistry,
  {
    readonly find: (
      file: string,
    ) => Effect.Effect<
      { readonly server: LanguageServer; readonly languageId: string } | null,
      EditorRequestError
    >;
    readonly resolve: (server: LanguageServer) => Effect.Effect<ResolvedLanguageServer | null>;
    readonly list: () => Effect.Effect<ReaderLanguageServers, EditorRequestError>;
    readonly manageInstallation: (
      input: ReaderLanguageServerInstallInput,
    ) => Effect.Effect<void, EditorRequestError>;
    readonly hostEnv: NodeJS.ProcessEnv;
    readonly platform: NodeJS.Platform;
  }
>()("t3/readerLanguageServers/ReaderLanguageRegistry") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig;
  const settings = yield* ServerSettingsService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const installLock = yield* Semaphore.make(1);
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
    id: "typescript",
    kind: "bundled",
    enabled: true,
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
  const hostConfigured: LanguageServer[] = [];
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
        hostConfigured.push({
          id: `host-${hostConfigured.length}`,
          kind: "host",
          enabled: true,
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
      hostConfigured.length = 0;
      customExtensions.clear();
    }
  }
  const getServers = Effect.fn("ReaderLanguage.getServers")(function* () {
    const saved = (yield* settings.getSettings.pipe(
      Effect.mapError(
        // oxlint-disable-next-line t3code/require-error-cause -- Settings errors may contain secrets and this error crosses the editor bridge.
        () => new EditorRequestError({ message: "Could not read language server settings." }),
      ),
    )).editorLanguageServers;
    return [
      typescript,
      ...presets.map((server) => ({ ...server, enabled: saved[server.id]?.enabled ?? true })),
      ...hostConfigured,
      ...Object.entries(saved).flatMap(([id, entry]): LanguageServer[] =>
        entry.kind === "custom"
          ? [
              {
                id,
                kind: "custom",
                enabled: entry.enabled,
                name: entry.name,
                languages: Object.fromEntries(
                  entry.extensions.map((extension) => [extension.toLowerCase(), entry.languageId]),
                ),
                command: entry.command,
                args: entry.args,
                source: "configured",
                setup: "Check the executable path in Settings → Editor on this environment.",
              },
            ]
          : [],
      ),
    ];
  });
  const activeMappings = (servers: readonly LanguageServer[]) => {
    // An enabled explicit mapping takes priority over a host variable or preset.
    const mappings = new Map<string, { server: LanguageServer; languageId: string }>();
    for (const server of servers) {
      if (!server.enabled) continue;
      for (const [extension, languageId] of Object.entries(server.languages)) {
        mappings.set(extension, { server, languageId });
      }
    }
    return mappings;
  };
  const find = Effect.fn("ReaderLanguage.find")(function* (file: string) {
    const extension = path.extname(file).toLowerCase();
    const builtin = typescript.languages[extension];
    if (builtin) return { server: typescript, languageId: builtin };
    return activeMappings(yield* getServers()).get(extension) ?? null;
  });

  const installRoot = path.join(config.stateDir, "editor-language-servers");
  const managedCommand = (preset: Preset, directory = path.join(installRoot, preset.id)) =>
    path.join(
      directory,
      "node_modules",
      ".bin",
      preset.command + (platform === "win32" ? ".cmd" : ""),
    );
  const findExecutable = Effect.fn("ReaderLanguage.findExecutable")(function* (command: string) {
    if (!path.isAbsolute(command) && !hostEnv.PATH) return null;
    const executable = yield* Effect.promise(async () =>
      resolveExecutable(command, platform, hostEnv),
    );
    return executable && path.isAbsolute(executable) ? executable : null;
  });
  const resolve = Effect.fn("ReaderLanguage.resolveServer")(function* (server: LanguageServer) {
    const preset = presets.find(
      (entry) => entry.id === server.id && entry.npmPackage !== undefined,
    );
    const managed = preset ? yield* findExecutable(managedCommand(preset)) : null;
    const command =
      server.source === "bundled" ? installedReaderCompiler(platform, arch) : server.command;
    if (!managed && (!command || (server.source !== "path" && !path.isAbsolute(command))))
      return null;
    const executable = managed ?? (yield* findExecutable(command!));
    if (!executable) return null;
    return {
      ...(yield* resolveSpawnCommand(executable, server.args, { env: hostEnv })),
      executable,
      managed: managed !== null,
    };
  });
  const list = Effect.fn("ReaderLanguage.listServers")(function* () {
    const servers = yield* getServers();
    const mappings = activeMappings(servers);
    const statuses = yield* Effect.forEach(
      servers,
      (server) =>
        resolve(server).pipe(
          Effect.map((command): ReaderLanguageServerStatus => ({
            id: server.id,
            kind: server.kind,
            name: server.name,
            extensions: Object.keys(server.languages),
            activeExtensions: Object.keys(server.languages).filter(
              (extension) => mappings.get(extension)?.server.id === server.id,
            ),
            source: server.source,
            available: command !== null,
            enabled: server.enabled,
            managed: command?.managed ?? false,
            ...(server.kind === "preset" && server.command ? { executable: server.command } : {}),
            ...(server.installCommand ? { installCommand: server.installCommand } : {}),
            ...(server.documentation ? { documentation: server.documentation } : {}),
            ...(server.npmPackage ? { npmPackage: server.npmPackage } : {}),
            setup: server.setup,
          })),
        ),
      { concurrency: 4 },
    );
    return {
      servers: statuses,
      navigationExtensions: [...mappings.keys()],
      npmAvailable:
        (yield* findExecutable("npm")) !== null && (yield* findExecutable("node")) !== null,
      ...(configurationError ? { configurationError } : {}),
    } satisfies ReaderLanguageServers;
  });

  const manageInstallation = Effect.fn("ReaderLanguage.manageInstallation")(
    function* ({ presetId, action }: ReaderLanguageServerInstallInput) {
      const preset = presets.find((entry) => entry.id === presetId);
      if (!preset?.npmPackage) {
        return yield* new EditorRequestError({
          message: "This language server requires manual installation.",
        });
      }
      if (isManagedSettingPath(settings.managedPolicy, `editorLanguageServers.${preset.id}`)) {
        return yield* new EditorRequestError({
          message: "This language server is managed by the environment's policy.",
        });
      }
      const destination = path.join(installRoot, preset.id);
      if (action === "remove") {
        yield* fs.remove(destination, { recursive: true, force: true });
        return;
      }
      if (yield* findExecutable(managedCommand(preset))) return;
      const npm = yield* findExecutable("npm");
      if (!npm || !(yield* findExecutable("node"))) {
        return yield* new EditorRequestError({
          message: "Install Node.js and npm on this environment first.",
        });
      }
      yield* fs.makeDirectory(installRoot, { recursive: true, mode: 0o700 });
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Install outside the workspace, without lifecycle scripts; only publish a complete installation.
          const staging = yield* fs.makeTempDirectoryScoped({
            directory: installRoot,
            prefix: "install-",
          });
          const launch = yield* resolveSpawnCommand(
            npm,
            [
              "install",
              "--prefix",
              staging,
              "--global=false",
              "--ignore-scripts",
              "--no-fund",
              "--no-audit",
              "--",
              preset.npmPackage!,
            ],
            { env: hostEnv },
          );
          const result = yield* spawner
            .exitCode(
              ChildProcess.make(launch.command, launch.args, {
                cwd: staging,
                env: hostEnv,
                extendEnv: false,
                shell: launch.shell,
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
              }),
            )
            .pipe(Effect.timeout("3 minutes"));
          if (result !== 0 || !(yield* findExecutable(managedCommand(preset, staging)))) {
            return yield* new EditorRequestError({
              message:
                "npm could not install the language server. Check the host's npm and network configuration, then retry.",
            });
          }
          yield* fs.remove(destination, { recursive: true, force: true });
          yield* fs.rename(staging, destination);
        }),
      );
    },
    (effect) =>
      installLock
        .withPermits(1)(effect)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "EditorPluginError"
              ? error
              : new EditorRequestError({
                  message: "Could not change the language server installation on this environment.",
                }),
          ),
        ),
  );
  return ReaderLanguageRegistry.of({ find, resolve, list, manageInstallation, hostEnv, platform });
});

export const layer = Layer.effect(ReaderLanguageRegistry, make);
