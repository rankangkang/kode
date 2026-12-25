import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import rootPackageJson from "../package.json" with { type: "json" };
import {
  awaitCliNotarization,
  signMacArchiveContents,
  stageRuntimeExternals,
  verifyBuiltExecutableVersion,
} from "./build-cli-archive.ts";

const signedEnv = {
  T3CODE_CLI_MAC_SIGN_IDENTITY: "Developer ID Application: Test (TEAM)",
  APPLE_API_KEY: "/tmp/AuthKey_TEST.p8",
  APPLE_API_KEY_ID: "TEST",
  APPLE_API_ISSUER: "issuer",
};

type NotaryReply = { readonly exitCode: number; readonly stdout?: string };

/** Stands in for `xcrun notarytool`, codesign and ditto; records each invocation. */
function stubSpawner(notary: (subcommand: string) => NotaryReply) {
  const calls: Array<ReadonlyArray<string>> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    const argv = ChildProcess.isStandardCommand(command)
      ? [command.command, ...command.args.map(String)]
      : [];
    calls.push(argv);
    const reply = argv[1] === "notarytool" ? notary(argv[2] ?? "") : { exitCode: 0 };
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(reply.exitCode)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(reply.exitCode),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: reply.stdout ? Stream.make(new TextEncoder().encode(reply.stdout)) : Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  return { calls, spawner };
}

const withStubs = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  stub: ReturnType<typeof stubSpawner>,
  env: Record<string, string> = signedEnv,
) =>
  effect.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, stub.spawner),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );

const makeContent = Effect.fn("test.makeContent")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-notary-" });
  const contentDir = path.join(root, "content");
  yield* fs.makeDirectory(contentDir);
  const executablePath = path.join(contentDir, "t3");
  yield* fs.writeFileString(executablePath, "t3");
  return { root, contentDir, executablePath, submissionFile: path.join(root, "submission") };
});

const notarySubcommands = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter((argv) => argv[1] === "notarytool").map((argv) => argv.slice(2));

it.layer(NodeServices.layer)("CLI archive language tools", (it) => {
  it.effect.each([
    { platform: "mac", arch: "arm64", nativePackage: "@effect/tsgo-darwin-arm64", binary: "tsc" },
    { platform: "linux", arch: "x64", nativePackage: "@effect/tsgo-linux-x64", binary: "tsc" },
    {
      platform: "win",
      arch: "arm64",
      nativePackage: "@effect/tsgo-win32-arm64",
      binary: "tsc.exe",
    },
  ] as const)("includes only the runtime compiler for $platform $arch", (fixture) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stageDir = yield* fs.makeTempDirectoryScoped({ prefix: "kode-cli-compiler-" });
      const compiler = path.join(stageDir, "node_modules", fixture.nativePackage);
      const files = [
        ["package.json", "{}"],
        ["LICENSE", "license"],
        [`lib/${fixture.binary}`, "compiler"],
        ["lib/lib.d.ts", "standard library"],
        ["artifacts/tsrs", "build tool"],
      ] as const;
      const install = stubSpawner(() => ({ exitCode: 0 }));
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          const manifest = JSON.parse(
            yield* fs.readFileString(path.join(stageDir, "package.json")),
          );
          assert.equal(
            manifest.dependencies[fixture.nativePackage],
            rootPackageJson.devDependencies["@effect/tsgo"],
          );
          yield* fs.makeDirectory(
            path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6"),
            { recursive: true },
          );
          yield* fs.makeDirectory(path.join(stageDir, "node_modules/@cursor/sdk/dist"), {
            recursive: true,
          });
          for (const [file, contents] of files) {
            const destination = path.join(compiler, file);
            yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
            yield* fs.writeFileString(destination, contents, { mode: 0o755 });
          }
          return yield* install.spawner.spawn(command);
        }),
      );
      yield* stageRuntimeExternals({
        repoRoot: path.resolve(import.meta.dirname, ".."),
        stageDir,
        platform: fixture.platform,
        arch: fixture.arch,
        version: "0.0.0",
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      for (const [file, contents] of files.slice(0, -1)) {
        assert.equal(yield* fs.readFileString(path.join(compiler, file)), contents);
      }
      assert.isFalse(yield* fs.exists(path.join(compiler, "artifacts")));
    }).pipe(Effect.scoped),
  );
});

it.layer(NodeServices.layer)("build-cli-archive notarization", (it) => {
  it.effect("records a deferred submission without waiting, then gates on Accepted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // Apple documents id and path for an unwaited submit; a pending status must not fail it.
      for (const submitted of [
        '{"id":"new-id","message":"Successfully uploaded file","path":"t3.zip"}',
        '{"id":"new-id","status":"In Progress"}',
      ]) {
        const content = yield* makeContent();
        const compiler = path.join(
          content.contentDir,
          "node_modules/@effect/tsgo-darwin-arm64/lib/tsc",
        );
        yield* fs.makeDirectory(path.dirname(compiler), { recursive: true });
        yield* fs.writeFileString(compiler, "test compiler");
        yield* fs.writeFileString(content.submissionFile, "stale-id");
        const stub = stubSpawner((subcommand) =>
          subcommand === "submit"
            ? { exitCode: 0, stdout: submitted }
            : { exitCode: 0, stdout: '{"id":"new-id","status":"Accepted"}' },
        );

        yield* withStubs(
          signMacArchiveContents({
            repoRoot: content.root,
            contentDir: content.contentDir,
            executablePath: content.executablePath,
            notarySubmissionFile: Option.some(content.submissionFile),
          }),
          stub,
        );
        assert.isTrue(
          stub.calls.some((argv) => argv[0] === "codesign" && argv.at(-1) === compiler),
        );
        assert.equal(yield* fs.readFileString(content.submissionFile), "new-id");
        const [submit] = notarySubcommands(stub.calls);
        assert.equal(submit?.[0], "submit");
        assert.isFalse(submit?.includes("--wait"));

        yield* withStubs(awaitCliNotarization(content.submissionFile), stub);
        assert.deepEqual(notarySubcommands(stub.calls)[1]?.slice(0, 2), ["wait", "new-id"]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("fails the gate unless Apple accepted the submission", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cases: ReadonlyArray<{
        readonly name: string;
        readonly wait: NotaryReply;
        readonly submitted?: boolean;
        readonly env?: Record<string, string>;
        readonly error: string | undefined;
        readonly fetchesLog?: boolean;
      }> = [
        {
          name: "invalid",
          wait: { exitCode: 0, stdout: '{"id":"sub","status":"Invalid"}' },
          error: "CliArchiveNotarizationRejectedError",
          fetchesLog: true,
        },
        {
          name: "rejected with a non-zero exit",
          wait: { exitCode: 1, stdout: '{"id":"sub","status":"Rejected"}' },
          error: "CliArchiveNotarizationRejectedError",
          fetchesLog: true,
        },
        {
          name: "still in progress",
          wait: { exitCode: 0, stdout: '{"id":"sub","status":"In Progress"}' },
          error: "CliArchiveNotarizationRejectedError",
        },
        {
          name: "still in progress with a non-zero exit",
          wait: { exitCode: 1, stdout: '{"id":"sub","status":"In Progress"}' },
          error: "CliArchiveCommandFailedError",
        },
        {
          name: "notarytool failed",
          wait: { exitCode: 69 },
          error: "CliArchiveCommandFailedError",
        },
        {
          name: "no status",
          wait: { exitCode: 0, stdout: '{"id":"sub"}' },
          error: "CliArchiveNotarizationRejectedError",
        },
        {
          name: "accepted with a non-zero exit",
          wait: { exitCode: 1, stdout: '{"id":"sub","status":"Accepted"}' },
          error: "CliArchiveCommandFailedError",
        },
        {
          name: "submission missing",
          wait: { exitCode: 0, stdout: '{"id":"sub","status":"Accepted"}' },
          submitted: false,
          error: "CliArchiveInputMissingError",
        },
        {
          name: "submission without credentials",
          wait: { exitCode: 0, stdout: '{"id":"sub","status":"Accepted"}' },
          env: { T3CODE_CLI_MAC_SIGN_IDENTITY: signedEnv.T3CODE_CLI_MAC_SIGN_IDENTITY },
          error: "CliArchiveInputMissingError",
        },
        {
          name: "notarization not configured",
          wait: { exitCode: 0 },
          submitted: false,
          env: {},
          error: undefined,
        },
      ];
      for (const testCase of cases) {
        const content = yield* makeContent();
        if (testCase.submitted !== false) yield* fs.writeFileString(content.submissionFile, "sub");
        const stub = stubSpawner(() => testCase.wait);
        const exit = yield* withStubs(
          awaitCliNotarization(content.submissionFile),
          stub,
          testCase.env,
        ).pipe(Effect.flip, Effect.option);
        assert.equal(Option.getOrUndefined(exit)?._tag, testCase.error, testCase.name);
        assert.equal(
          notarySubcommands(stub.calls).some((argv) => argv[0] === "log"),
          testCase.fetchesLog ?? false,
          testCase.name,
        );
      }
    }).pipe(Effect.scoped),
  );

  it.effect("fails a standalone build whose waited submission is not Accepted", () =>
    Effect.gen(function* () {
      const content = yield* makeContent();
      const stub = stubSpawner(() => ({ exitCode: 0, stdout: '{"id":"sub","status":"Invalid"}' }));
      const error = yield* withStubs(
        signMacArchiveContents({
          repoRoot: content.root,
          contentDir: content.contentDir,
          executablePath: content.executablePath,
          notarySubmissionFile: Option.none(),
        }),
        stub,
      ).pipe(Effect.flip);
      assert.equal(error._tag, "CliArchiveNotarizationRejectedError");
      assert.isTrue(notarySubcommands(stub.calls)[0]?.includes("--wait"));
    }).pipe(Effect.scoped),
  );
});

it.layer(NodeServices.layer)("build-cli-archive executable version verification", (it) => {
  const versionSpawner = (reply: NotaryReply & { readonly stderr?: string }) =>
    ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(reply.exitCode)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(reply.exitCode),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: reply.stdout ? Stream.make(new TextEncoder().encode(reply.stdout)) : Stream.empty,
          stderr: reply.stderr ? Stream.make(new TextEncoder().encode(reply.stderr)) : Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );

  it.effect("accepts a host executable whose --version output matches", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const content = yield* makeContent();
      yield* fs.writeFileString(`${content.executablePath}.version`, "0.1.13-kode.20261203\n");
      yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "darwin-arm64",
        isHostTarget: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner({ exitCode: 0, stdout: "t3 v0.1.13-kode.20261203\n" }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("rejects a host executable reporting a mismatched version", () =>
    Effect.gen(function* () {
      const content = yield* makeContent();
      const error = yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "darwin-arm64",
        isHostTarget: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner({ exitCode: 0, stdout: "t3 v0.1.13\n" }),
        ),
        Effect.flip,
      );
      assert.equal(error._tag, "CliArchiveVersionMismatchError");
      assert.include(error.message, "t3 v0.1.13");
      assert.include(error.message, "--version 0.1.13-kode.20261203");
    }).pipe(Effect.scoped),
  );

  it.effect("reports probe exit code and stderr when host --version fails", () =>
    Effect.gen(function* () {
      const content = yield* makeContent();
      const error = yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "darwin-arm64",
        isHostTarget: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner({ exitCode: 137, stderr: "dyld: code signature invalid" }),
        ),
        Effect.flip,
      );
      assert.equal(error._tag, "CliArchiveVersionMismatchError");
      assert.include(error.message, "exited with code 137");
      assert.include(error.message, "dyld: code signature invalid");
      assert.notInclude(error.message, "missing .version metadata");
    }).pipe(Effect.scoped),
  );

  it.effect("accepts a cross-target executable with matching .version metadata", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const content = yield* makeContent();
      yield* fs.writeFileString(`${content.executablePath}.version`, "0.1.13-kode.20261203\n");
      yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "linux-x64",
        isHostTarget: false,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("rejects a cross-target executable when .version metadata is missing or stale", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const content = yield* makeContent();
      const missingError = yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "linux-x64",
        isHostTarget: false,
      }).pipe(Effect.flip);
      assert.equal(missingError._tag, "CliArchiveVersionMismatchError");
      assert.include(missingError.message, "--target linux-x64 --version 0.1.13-kode.20261203");

      yield* fs.writeFileString(`${content.executablePath}.version`, "0.1.13\n");
      const staleError = yield* verifyBuiltExecutableVersion({
        executablePath: content.executablePath,
        expectedVersion: "0.1.13-kode.20261203",
        targetKey: "linux-x64",
        isHostTarget: false,
      }).pipe(Effect.flip);
      assert.equal(staleError._tag, "CliArchiveVersionMismatchError");
      assert.include(staleError.message, '"0.1.13"');
      assert.include(staleError.message, '"0.1.13-kode.20261203"');
    }).pipe(Effect.scoped),
  );
});
