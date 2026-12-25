import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as ServerConfig from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import * as ReaderLanguageServers from "./readerLanguageServers.ts";
const layerTest = Layer.mergeAll(
  ServerConfig.layerTest(".", { prefix: "reader-language-servers-" }),
  Layer.mock(ServerSettingsService)({
    managedPolicy: undefined,
    getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

const registryService = ReaderLanguageServers.ReaderLanguageRegistry.pipe(
  Effect.provide(ReaderLanguageServers.layer),
);

it.live(
  "detects host executables, supplies language IDs, and prefers explicit custom mappings",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const executable = yield* HostProcess.ExecutablePath;
      const bin = yield* fs.makeTempDirectoryScoped();
      const gopls = path.join(bin, platform === "win32" ? "gopls.exe" : "gopls");
      yield* fs.writeFileString(gopls, "");
      yield* fs.chmod(gopls, 0o755);
      const registry = yield* registryService.pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: [".", "relative/bin", bin, ""].join(platform === "win32" ? ";" : ":"),
          KODE_LANGUAGE_SERVERS: JSON.stringify([
            {
              name: "Lua server",
              command: executable,
              extensions: [".lua", ".py"],
              languageId: "lua",
            },
          ]),
        }),
      );
      assert.strictEqual(registry.hostEnv.PATH, bin);
      assert.strictEqual(
        (yield* registry.find("src/Component.TSX"))?.languageId,
        "typescriptreact",
      );
      assert.strictEqual((yield* registry.find("src/view.jsx"))?.languageId, "javascriptreact");
      assert.strictEqual((yield* registry.find("src/header.hpp"))?.languageId, "cpp");
      assert.strictEqual((yield* registry.find("src/script.lua"))?.server.name, "Lua server");
      assert.strictEqual((yield* registry.find("src/script.py"))?.server.name, "Lua server");
      assert.isNull(yield* registry.find("README.md"));
      const statuses = yield* registry.list();
      assert.deepInclude(
        statuses.servers.find((s) => s.extensions.includes(".go")),
        {
          available: true,
          source: "path",
        },
      );
      assert.deepInclude(
        statuses.servers.find((s) => s.extensions.includes(".pyi")),
        {
          available: false,
        },
      );
      assert.deepInclude(
        statuses.servers.find((s) => s.kind === "host"),
        {
          available: true,
          source: "configured",
        },
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("keeps built-in support if the host custom configuration is invalid", () =>
  Effect.gen(function* () {
    const executable = yield* HostProcess.ExecutablePath;
    const base = { name: "custom", command: executable, extensions: [".py"], languageId: "python" };
    for (const invalid of [
      [{ ...base, command: "relative/server" }],
      [{ ...base, extensions: [".tsx"] }],
      [base, { ...base, extensions: [".PY"] }],
    ]) {
      const registry = yield* registryService.pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: "",
          KODE_LANGUAGE_SERVERS: JSON.stringify(invalid),
        }),
      );
      assert.strictEqual((yield* registry.find("entry.py"))?.server.name, "Python · Pyright");
      const statuses = yield* registry.list();
      assert.isString(statuses.configurationError);
      assert.deepInclude(
        statuses.servers.find((s) => s.extensions.includes(".py")),
        {
          available: false,
        },
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.live(
  "uses saved overrides immediately, restores presets and preserves the bundled compiler",
  () =>
    Effect.gen(function* () {
      const executable = yield* HostProcess.ExecutablePath;
      let current: ServerSettings = DEFAULT_SERVER_SETTINGS;
      const registry = yield* registryService.pipe(
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provide(
          Layer.mock(ServerSettingsService)({ getSettings: Effect.sync(() => current) }),
        ),
      );
      assert.strictEqual((yield* registry.find("a.php"))?.server.id, "php");
      assert.strictEqual((yield* registry.find("Main.java"))?.server.id, "java");
      assert.strictEqual((yield* registry.find("build.gradle.kts"))?.languageId, "kotlin");
      assert.strictEqual((yield* registry.find("Program.cs"))?.languageId, "csharp");
      assert.strictEqual((yield* registry.find("lib.rb"))?.languageId, "ruby");
      assert.strictEqual((yield* registry.find("init.lua"))?.languageId, "lua");
      current = {
        ...current,
        editorLanguageServers: {
          php: { kind: "preset", enabled: false },
          "custom-php": {
            kind: "custom",
            enabled: true,
            name: "Phpactor",
            languageId: "php",
            extensions: [".PHP", ".inc"],
            command: executable,
            args: ["language-server"],
          },
        },
      };
      assert.strictEqual((yield* registry.find("a.php"))?.server.id, "custom-php");
      assert.strictEqual((yield* registry.find("a.inc"))?.server.id, "custom-php");
      assert.isNull(yield* registry.find("a.phtml"));
      const status = yield* registry.list();
      assert.include(status.navigationExtensions ?? [], ".inc");
      assert.notInclude(status.navigationExtensions ?? [], ".phtml");
      assert.deepInclude(
        status.servers.find((s) => s.id === "php"),
        { enabled: false, activeExtensions: [] },
      );
      current = {
        ...current,
        editorLanguageServers: { php: { kind: "preset", enabled: false } },
      };
      assert.isNull(yield* registry.find("a.php"));
      assert.isNull(yield* registry.find("a.inc"));
      assert.strictEqual((yield* registry.find("a.ts"))?.server.id, "typescript");
      current = DEFAULT_SERVER_SETTINGS;
      assert.strictEqual((yield* registry.find("a.php"))?.server.id, "php");
    }).pipe(Effect.provide(layerTest)),
);

it.live("only publishes complete managed installs and removes just Kode's own copy", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const config = yield* ServerConfig.ServerConfig;
    const bin = yield* fs.makeTempDirectoryScoped();
    const executable = (name: string) =>
      path.join(bin, name + (platform === "win32" ? ".exe" : ""));
    const fakeExecutable = (name: string) =>
      fs.writeFileString(name, "").pipe(Effect.andThen(fs.chmod(name, 0o755)));
    yield* fakeExecutable(executable("npm"));
    yield* fakeExecutable(executable("node"));
    const installRoot = path.join(config.stateDir, "editor-language-servers");
    let installs = 0;
    let fail = true;
    let installing: Deferred.Deferred<void> | undefined;
    const registry = yield* registryService.pipe(
      Effect.provideService(HostProcess.Environment, { PATH: bin, PATHEXT: ".EXE;.CMD" }),
      Effect.provide(
        Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
          exitCode: (child) =>
            Effect.gen(function* () {
              if (!ChildProcess.isStandardCommand(child)) throw new Error("expected npm command");
              const { cwd } = child.options;
              if (!cwd) throw new Error("expected isolated install directory");
              assert.strictEqual(path.dirname(cwd), installRoot);
              assert.include(child.args, "--ignore-scripts");
              assert.include(child.args, "--global=false");
              assert.include(child.args, "pyright");
              installs++;
              const target = path.join(cwd, "node_modules", ".bin");
              yield* fs.makeDirectory(target, { recursive: true });
              yield* fakeExecutable(
                path.join(target, "pyright-langserver" + (platform === "win32" ? ".cmd" : "")),
              );
              if (installing) {
                yield* Deferred.succeed(installing, undefined);
                return yield* Effect.never;
              }
              return ChildProcessSpawner.ExitCode(fail ? 1 : 0);
            }).pipe(Effect.orDie),
        }),
      ),
    );
    const install = registry.manageInstallation({ presetId: "python", action: "install" });
    assert.isTrue((yield* registry.list()).npmAvailable);
    assert.include((yield* Effect.flip(install)).message, "npm could not install");
    assert.deepEqual(yield* fs.readDirectory(installRoot), []);
    assert.isFalse((yield* registry.list()).servers.find((s) => s.id === "python")!.managed);
    installing = yield* Deferred.make<void>();
    const canceled = yield* install.pipe(Effect.forkScoped);
    yield* Deferred.await(installing);
    yield* Fiber.interrupt(canceled);
    installing = undefined;
    assert.deepEqual(yield* fs.readDirectory(installRoot), []);
    fail = false;
    yield* Effect.all([install, install], { concurrency: 2 });
    assert.strictEqual(installs, 3);
    assert.deepInclude(
      (yield* registry.list()).servers.find((s) => s.id === "python"),
      { available: true, managed: true },
    );
    const selected = (yield* registry.find("entry.py"))!;
    assert.isTrue((yield* registry.resolve(selected.server))?.managed);
    yield* fakeExecutable(executable("pyright-langserver"));
    yield* registry.manageInstallation({ presetId: "python", action: "remove" });
    assert.isTrue(yield* fs.exists(executable("pyright-langserver")));
    assert.deepInclude(
      (yield* registry.list()).servers.find((s) => s.id === "python"),
      { available: true, managed: false },
    );
    assert.include(
      (yield* Effect.flip(registry.manageInstallation({ presetId: "java", action: "install" })))
        .message,
      "manual installation",
    );
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("enforces managed locks per installation and rejects unknown preset commands", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const installRoot = path.join(config.stateDir, "editor-language-servers");
    const python = path.join(installRoot, "python");
    const php = path.join(installRoot, "php");
    yield* fs.makeDirectory(python, { recursive: true });
    yield* fs.makeDirectory(php);
    const registry = yield* registryService.pipe(
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
      Effect.provide(
        ServerSettingsService.layerTest(
          {},
          {
            organization: "Example",
            lockedSettings: ["editorLanguageServers.python"],
          },
        ),
      ),
    );
    for (const action of ["install", "remove"] as const) {
      assert.include(
        (yield* Effect.flip(registry.manageInstallation({ presetId: "python", action }))).message,
        "managed by",
      );
    }
    assert.isTrue(yield* fs.exists(python));
    yield* registry.manageInstallation({ presetId: "php", action: "remove" });
    assert.isFalse(yield* fs.exists(php));
    assert.include(
      (yield* Effect.flip(
        registry.manageInstallation({ presetId: "future-lsp", action: "install" }),
      )).message,
      "manual installation",
    );
  }).pipe(Effect.provide(layerTest)),
);
