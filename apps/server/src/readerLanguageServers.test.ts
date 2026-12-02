import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeReaderLanguageRegistry } from "./readerLanguageServers.ts";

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
      const registry = yield* makeReaderLanguageRegistry().pipe(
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
      assert.strictEqual(registry.find("src/Component.TSX")?.languageId, "typescriptreact");
      assert.strictEqual(registry.find("src/view.jsx")?.languageId, "javascriptreact");
      assert.strictEqual(registry.find("src/header.hpp")?.languageId, "cpp");
      assert.strictEqual(registry.find("src/script.lua")?.server.name, "Lua server");
      assert.strictEqual(registry.find("src/script.py")?.server.name, "Lua server");
      assert.isNull(registry.find("README.md"));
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
        statuses.servers.find((s) => s.extensions.includes(".lua")),
        {
          available: true,
          source: "configured",
        },
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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
      const registry = yield* makeReaderLanguageRegistry().pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: "",
          KODE_LANGUAGE_SERVERS: JSON.stringify(invalid),
        }),
      );
      assert.strictEqual(registry.find("entry.py")?.server.name, "Python · Pyright");
      const statuses = yield* registry.list();
      assert.isString(statuses.configurationError);
      assert.deepInclude(
        statuses.servers.find((s) => s.extensions.includes(".py")),
        {
          available: false,
        },
      );
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
