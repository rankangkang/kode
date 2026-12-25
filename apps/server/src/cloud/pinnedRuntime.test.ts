// oxlint-disable-next-line effecttsgo/node-builtin-import -- only Node can create the NTFS junction this test needs.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import {
  ensurePinnedRuntimeInstalled,
  findPosixLaunchers,
  pinnedRuntimeCommand,
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  removeServiceRuntimeFromPath,
  posixLauncherScript,
  type PinnedRuntimeProgress,
  prunePinnedRuntimes,
  resolveLauncherPath,
} from "./pinnedRuntime.ts";
import { SERVICE_LAUNCHER_CONTEXT_ENV, SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

const version = "1.2.3";
const archiveName = `t3-${version}-linux-x64.tar.gz`;
const archiveBytes = new TextEncoder().encode("not really a tarball");
const archiveHex = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );
const validChecksums = archiveHex(archiveBytes).pipe(
  Effect.map((hex) => `${hex}  ${archiveName}\n`),
);
const releaseHttpClient = (checksums: string, requests: string[] = []) =>
  HttpClient.make((request) => {
    requests.push(request.url);
    const body = new URL(request.url).pathname.endsWith("/SHA256SUMS") ? checksums : archiveBytes;
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body)));
  });
const extractingRunner = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  commands: string[] = [],
  product = version,
) =>
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        commands.push(input.command);
        const targetIndex = input.args.indexOf("-C");
        const stagingDir = input.args[targetIndex + 1];
        if (input.command !== "tar" || stagingDir === undefined) {
          return yield* Effect.die(`unexpected command ${input.command}`);
        }
        yield* fs.writeFileString(path.join(stagingDir, "t3"), "#!/bin/sh\n").pipe(Effect.orDie);
        yield* fs
          .writeFileString(path.join(stagingDir, ".kode-runtime"), product)
          .pipe(Effect.orDie);
        return {
          stdout: "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });

it.layer(NodeServices.layer)("ensurePinnedRuntimeInstalled", (it) => {
  it.effect("leaves the original T3 runtime untouched when the selected home overlaps it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "kode-pinned-home-" });
      const baseDir = path.join(home, ".t3");
      const cached = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(cached.versionDir, { recursive: true });
      yield* fs.writeFileString(cached.entryPath, "original runtime");
      yield* fs.writeFileString(cached.sentinelPath, version);
      const requests: string[] = [];
      const rejected = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums, requests),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
      assert.include(rejected.message, "separate from ~/.t3");
      assert.deepEqual(requests, []);
      assert.equal(yield* fs.readFileString(cached.entryPath), "original runtime");
      assert.isFalse(yield* fs.exists(cached.productPath));
    }),
  );

  it.effect("installs the verified release archive as the runtime executable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-archive-" });
      const requests: string[] = [];
      const commands: string[] = [];
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums, requests),
        releaseBaseUrl: "https://releases.example/download",
        runner: extractingRunner(fs, path, commands),
        validate: (staging) =>
          fs.exists(staging.entryPath).pipe(
            Effect.flatMap((exists) => (exists ? Effect.void : Effect.die("missing runtime"))),
            Effect.orDie,
          ),
      });
      assert.equal(paths.entryPath, path.join(paths.versionDir, "t3"));
      assert.deepEqual(pinnedRuntimeCommand(paths), { command: paths.entryPath, args: [] });
      assert.deepEqual(requests, [
        `https://releases.example/download/v${version}/SHA256SUMS`,
        `https://releases.example/download/v${version}/${archiveName}`,
      ]);
      assert.deepEqual(commands, ["tar"]);
      assert.equal(yield* fs.readFileString(paths.sentinelPath), `${version}\n`);
      assert.isFalse(yield* fs.exists(path.join(paths.versionDir, "t3-runtime-archive")));
    }),
  );

  it.effect("does not validate an unmarked cache or an archive for another product version", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "kode-runtime-marker-" });
      const cached = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(cached.versionDir, { recursive: true });
      yield* fs.writeFileString(cached.entryPath, "legacy runtime");
      yield* fs.writeFileString(cached.sentinelPath, version);
      const error = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path, [], "different-version"),
        validate: () => Effect.die("must not execute an unverified runtime"),
      }).pipe(Effect.flip);
      assert.instanceOf(error, PinnedRuntimeInstallError);
      assert.equal(error.step, "verifying the Kode runtime product marker");
      assert.equal(yield* fs.readFileString(cached.entryPath), "legacy runtime");
      const repaired = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
      });
      assert.equal(yield* fs.readFileString(repaired.productPath), version);
    }),
  );

  it.effect.each([
    { name: "body fails after the host answered", first: "body fails", honorsRange: true },
    {
      name: "body stalls and its resume ends early",
      first: "body stalls",
      honorsRange: true,
      shortResume: true,
    },
    { name: "body stalls on a host that ignores Range", first: "body stalls", honorsRange: false },
    { name: "response headers stall", first: "headers stall", honorsRange: true },
    { name: "host cannot be reached", first: "transport fails", honorsRange: true },
    {
      name: "whole body arrives and then stalls",
      first: "body stalls",
      honorsRange: true,
      wholeArchive: true,
    },
  ] as const)("resumes a release archive download when its $name", (row) =>
    Effect.gen(function* () {
      const { first, honorsRange } = row;
      const shortResume = "shortResume" in row;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-retry-body-" });
      const checksums = yield* validChecksums;
      const ranges: Array<string | undefined> = [];
      const checksumRanges: Array<string | undefined> = [];
      const progress: PinnedRuntimeProgress[] = [];
      const checksumsRequested = yield* Deferred.make<void>();
      const archiveRequested = yield* Deferred.make<void>();
      const shortResumeRequested = yield* Deferred.make<void>();
      const total = archiveBytes.length;
      const heldBytes = "wholeArchive" in row ? archiveBytes : archiveBytes.slice(0, 4);
      const install = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: HttpClient.make((request) => {
          if (request.url.endsWith("/SHA256SUMS")) {
            checksumRanges.push(request.headers["range"]);
            const response = HttpClientResponse.fromWeb(request, new Response(checksums));
            if (checksumRanges.length > 1) return Effect.succeed(response);
            Deferred.doneUnsafe(checksumsRequested, Effect.void);
            // The checksums fail once after a prefix, which their retry must not resume from.
            const failingBody = Stream.concat(
              Stream.make(new TextEncoder().encode(checksums).slice(0, 8)),
              Stream.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.DecodeError({ request, response }),
                }),
              ),
            );
            return Effect.sleep("1 second").pipe(
              Effect.as<HttpClientResponse.HttpClientResponse>(
                Object.create(response, { stream: { value: failingBody } }),
              ),
            );
          }
          const range = request.headers["range"];
          ranges.push(range);
          if (ranges.length > 1) {
            const start = honorsRange ? Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0) : 0;
            // A short resume stops one byte early; the next retry asks for that byte.
            const end = shortResume && ranges.length === 2 ? total - 1 : total;
            const response = HttpClientResponse.fromWeb(
              request,
              start >= total
                ? new Response("", {
                    status: 416,
                    headers: { "content-range": `bytes */${total}` },
                  })
                : start > 0
                  ? new Response(archiveBytes.slice(start, end), {
                      status: 206,
                      headers: { "content-range": `bytes ${start}-${end - 1}/${total}` },
                    })
                  : new Response(archiveBytes, { headers: { "content-length": `${total}` } }),
            );
            if (end === total) return Effect.succeed(response);
            Deferred.doneUnsafe(shortResumeRequested, Effect.void);
            // An Effect stream keeps the body, and so the retry wait after it, on the test clock.
            const body = Stream.make(archiveBytes.slice(start, end));
            return Effect.sleep("1 second").pipe(
              Effect.as<HttpClientResponse.HttpClientResponse>(
                Object.create(response, { stream: { value: body } }),
              ),
            );
          }
          Deferred.doneUnsafe(archiveRequested, Effect.void);
          if (first === "headers stall") return Effect.never;
          if (first === "transport fails") {
            return Effect.sleep("1 second").pipe(
              Effect.andThen(
                Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request }),
                  }),
                ),
              ),
            );
          }
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(archiveBytes, { headers: { "content-length": `${total}` } }),
          );
          const failingBody = Stream.concat(
            Stream.make(heldBytes),
            first === "body stalls"
              ? Stream.never
              : Stream.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.DecodeError({ request, response }),
                  }),
                ),
          );
          // TestClock follows the work a woken sleep starts, so one adjust reaches the retry wait.
          return Effect.sleep("1 second").pipe(
            Effect.as<HttpClientResponse.HttpClientResponse>(
              Object.create(response, { stream: { value: failingBody } }),
            ),
          );
        }),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
        onProgress: (event) => progress.push(event),
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(checksumsRequested);
      yield* TestClock.adjust(Duration.seconds(3));
      yield* Deferred.await(archiveRequested);
      // The one-minute stall bound, then the first two-second retry backoff.
      yield* TestClock.adjust(
        Duration.seconds(first === "body fails" || first === "transport fails" ? 3 : 63),
      );
      if (shortResume) {
        yield* Deferred.await(shortResumeRequested);
        // Its one-second delay, then the second, four-second backoff.
        yield* TestClock.adjust(Duration.seconds(5));
      }
      const paths = yield* Fiber.join(install);
      assert.deepEqual(checksumRanges, [undefined, undefined]);
      assert.deepEqual(ranges, [
        undefined,
        first === "headers stall" || first === "transport fails"
          ? undefined
          : `bytes=${heldBytes.length}-`,
        ...(shortResume ? [`bytes=${total - 1}-`] : []),
      ]);
      assert.equal(yield* fs.readFileString(paths.sentinelPath), `${version}\n`);
      assert.deepEqual(
        progress.findLast((event) => event.stage === "download"),
        {
          stage: "download",
          received: total,
          total,
        },
      );
    }),
  );

  it.effect("reconnects a trickling archive and resumes it past the retry budget", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-trickle-" });
      const slice = 128 * 1024;
      const archive = new Uint8Array(32 * slice);
      const total = archive.length;
      const ranges: Array<string | undefined> = [];
      const requested = yield* Deferred.make<void>();
      const install = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: HttpClient.make((request) => {
          if (request.url.endsWith("/SHA256SUMS")) {
            return archiveHex(archive).pipe(
              Effect.map((hex) =>
                HttpClientResponse.fromWeb(request, new Response(`${hex}  ${archiveName}\n`)),
              ),
            );
          }
          ranges.push(request.headers["range"]);
          Deferred.doneUnsafe(requested, Effect.void);
          const start = Number(/^bytes=(\d+)-$/.exec(request.headers["range"] ?? "")?.[1] ?? 0);
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              status: start > 0 ? 206 : 200,
              headers:
                start > 0
                  ? { "content-range": `bytes ${start}-${total - 1}/${total}` }
                  : { "content-length": `${total}` },
            }),
          );
          // Every connection is slow: one 128 KiB slice each 20 seconds, never stalling.
          const slices = Array.from({ length: (total - start) / slice }, (_, index) =>
            archive.slice(start + index * slice, start + (index + 1) * slice),
          );
          const trickle = Stream.fromIterable(slices).pipe(
            Stream.mapEffect((bytes) => Effect.sleep("20 seconds").pipe(Effect.as(bytes))),
          );
          return Effect.succeed(Object.create(response, { stream: { value: trickle } }));
        }),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(requested);
      yield* TestClock.adjust(Duration.minutes(15));
      const installed = yield* Fiber.join(install);
      assert.equal(yield* fs.readFileString(installed.sentinelPath), `${version}\n`);
      // Four slices per one-minute window, so eight connections, each resuming the last.
      assert.deepEqual(
        ranges,
        Array.from({ length: 8 }, (_, index) =>
          index === 0 ? undefined : `bytes=${index * 4 * slice}-`,
        ),
      );
    }),
  );

  it.effect("keeps a lengthless archive whose last window is slow", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-lengthless-" });
      const unit = 256 * 1024;
      const archive = new Uint8Array(32 * unit);
      const checksums = yield* archiveHex(archive).pipe(
        Effect.map((hex) => `${hex}  ${archiveName}\n`),
      );
      // A mirror without a length: 7.5 MiB in the first window, then 0.5 MiB across the
      // second one, which ends the stream right after it closes.
      const body = Stream.concat(
        Stream.make(archive.slice(0, 26 * unit)),
        Stream.concat(
          Stream.fromEffect(
            Effect.sleep("30 seconds").pipe(Effect.as(archive.slice(26 * unit, 28 * unit))),
          ),
          Stream.concat(
            Stream.fromEffect(
              Effect.sleep("30 seconds").pipe(Effect.as(archive.slice(28 * unit, 30 * unit))),
            ),
            Stream.concat(
              Stream.fromEffect(
                Effect.sleep("30 seconds").pipe(Effect.as(archive.slice(30 * unit, 31 * unit))),
              ),
              Stream.fromEffect(
                Effect.sleep("30 seconds").pipe(Effect.as(archive.slice(31 * unit))),
              ),
            ),
          ),
        ),
      );
      const requested = yield* Deferred.make<void>();
      const progress: PinnedRuntimeProgress[] = [];
      let downloads = 0;
      const install = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: HttpClient.make((request) => {
          if (request.url.endsWith("/SHA256SUMS")) {
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(checksums)));
          }
          downloads += 1;
          Deferred.doneUnsafe(requested, Effect.void);
          const response = HttpClientResponse.fromWeb(request, new Response(null));
          return Effect.succeed(Object.create(response, { stream: { value: body } }));
        }),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
        onProgress: (event) => progress.push(event),
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(requested);
      yield* TestClock.adjust(Duration.seconds(30));
      yield* TestClock.adjust(Duration.minutes(4));
      const installed = yield* Fiber.join(install);
      assert.equal(yield* fs.readFileString(installed.sentinelPath), `${version}\n`);
      // A complete archive must not be thrown away and fetched again.
      assert.equal(downloads, 1);
      assert.deepEqual(
        progress.findLast((event) => event.stage === "download"),
        {
          stage: "download",
          received: archive.length,
          total: archive.length,
        },
      );
    }),
  );

  it.effect("refuses an archive whose checksum does not match the release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-archive-bad-" });
      const commands: string[] = [];
      const error = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(`${"0".repeat(64)}  ${archiveName}\n`),
        runner: extractingRunner(fs, path, commands),
        validate: () => Effect.die("must not validate an unverified archive"),
      }).pipe(Effect.flip);
      assert.instanceOf(error, PinnedRuntimeInstallError);
      assert.equal(error.step, "verifying the t3 release archive checksum");
      assert.deepEqual(commands, []);
      assert.deepEqual(yield* fs.readDirectory(path.join(baseDir, "runtime", "versions")), []);
    }),
  );

  it.effect("validates a staging tree before atomically publishing it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-test-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, version, "linux");
      let validatedDirectory = "";

      const installed = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: (staging) =>
          Effect.gen(function* () {
            validatedDirectory = staging.versionDir;
            assert.isFalse(yield* fs.exists(finalPaths.versionDir));
            assert.isTrue(yield* fs.exists(staging.entryPath));
          }).pipe(Effect.orDie),
      });

      assert.notEqual(validatedDirectory, finalPaths.versionDir);
      assert.deepEqual(installed, finalPaths);
      assert.isTrue(yield* fs.exists(finalPaths.entryPath));
      assert.equal(yield* fs.readFileString(finalPaths.sentinelPath), `${version}\n`);
    }),
  );

  it.effect("keeps a completed peer that appears after the final readiness check starts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "kode-runtime-peer-" });
      const final = pinnedRuntimePaths(path, baseDir, version, "linux");
      let staged = false;
      let peerPublished = false;
      const observedFs = {
        ...fs,
        stat: (file: string) =>
          fs.stat(file).pipe(
            Effect.tapError(() => {
              if (file !== final.entryPath || !staged || peerPublished) return Effect.void;
              peerPublished = true;
              return Effect.gen(function* () {
                yield* fs.makeDirectory(final.versionDir);
                yield* fs.writeFileString(final.entryPath, "peer");
                yield* fs.writeFileString(final.sentinelPath, version);
                yield* fs.writeFileString(final.productPath, version);
                yield* fs.writeFileString(path.join(final.versionDir, "peer-sidecar"), "keep");
              }).pipe(Effect.orDie);
            }),
          ),
      };
      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs: observedFs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: (runtime) =>
          Effect.sync(() => {
            if (runtime.versionDir !== final.versionDir) staged = true;
          }),
      });
      assert.isTrue(peerPublished);
      assert.equal(yield* fs.readFileString(final.entryPath), "peer");
      assert.equal(yield* fs.readFileString(path.join(final.versionDir, "peer-sidecar")), "keep");
      assert.deepEqual(yield* fs.readDirectory(path.dirname(final.versionDir)), [version]);
    }),
  );

  it.effect("removes staging and leaves no final runtime when validation fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-test-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, version, "linux");

      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: () =>
          Effect.fail(new PinnedRuntimeInstallError({ step: "validating the staged runtime" })),
      }).pipe(Effect.flip);

      assert.isFalse(yield* fs.exists(finalPaths.versionDir));
      assert.deepEqual(
        (yield* fs.readDirectory(path.dirname(finalPaths.versionDir))).filter((entry) =>
          entry.startsWith(".staging-"),
        ),
        [],
      );
    }),
  );

  it.effect("replaces an incomplete pinned runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-repair-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(finalPaths.versionDir, { recursive: true });
      yield* fs.writeFileString(path.join(finalPaths.versionDir, "partial"), "incomplete\n");

      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: () => Effect.void,
      });

      assert.isFalse(yield* fs.exists(path.join(finalPaths.versionDir, "partial")));
      assert.isTrue(yield* fs.exists(finalPaths.entryPath));
    }),
  );

  it.effect("restores the incomplete runtime if publishing its verified replacement fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "kode-runtime-rollback-" });
      const final = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(final.versionDir, { recursive: true });
      yield* fs.writeFileString(final.entryPath, "legacy runtime");
      let stagingDir = "";
      const failingFs = {
        ...fs,
        rename: (from: string, to: string) =>
          fs.rename(
            from === stagingDir && to === final.versionDir ? path.join(from, "missing") : from,
            to,
          ),
      };
      const error = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs: failingFs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: releaseHttpClient(yield* validChecksums),
        runner: extractingRunner(fs, path),
        validate: (runtime) =>
          Effect.sync(() => {
            stagingDir = runtime.versionDir;
          }),
      }).pipe(Effect.flip);
      assert.instanceOf(error, PinnedRuntimeInstallError);
      assert.equal(error.step, "publishing the pinned runtime");
      assert.equal(yield* fs.readFileString(final.entryPath), "legacy runtime");
      assert.deepEqual(yield* fs.readDirectory(path.dirname(final.versionDir)), [version]);
    }),
  );
});

it.layer(NodeServices.layer)("prunePinnedRuntimes", (it) => {
  const lsofRunner = (stdout: string) =>
    ProcessRunner.ProcessRunner.of({
      run: () =>
        Effect.succeed({
          stdout,
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        }),
    });

  const setup = Effect.fn(function* (versions: ReadonlyArray<string>) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-prune-" });
    const versionsDir = path.join(baseDir, "runtime", "versions");
    const now = Duration.toMillis(Duration.days(1));
    yield* TestClock.setTime(now);
    const install = Effect.fn(function* (
      version: string,
      completed: "long ago" | "just now" | "never" = "long ago",
    ) {
      const directory = path.join(versionsDir, version);
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(path.join(directory, "t3"), "");
      if (completed === "never") return;
      const sentinel = path.join(directory, ".install-complete");
      yield* fs.writeFileString(sentinel, `${version}\n`);
      yield* fs.writeFileString(path.join(directory, ".kode-runtime"), `${version}\n`);
      const at = completed === "just now" ? now : 0;
      yield* fs.utimes(sentinel, at, at);
    });
    for (const version of versions) yield* install(version);
    return { baseDir, versionsDir, install };
  });

  it.effect("keeps a reused runtime between preflight and launcher handoff", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir } = yield* setup([version]);
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        runner: extractingRunner(fs, path),
        httpClient: releaseHttpClient(""),
        validate: () => Effect.void,
      });
      yield* prunePinnedRuntimes({ baseDir, keep: ["1.2.4"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("p42\nftxt\nn/bin/sh\n")),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.isTrue(yield* fs.exists(paths.entryPath));
    }),
  );

  it.effect("removes only completed runtimes nothing references", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir, install } = yield* setup([
        "1.0.0",
        "1.1.0",
        "1.2.0",
        "1.2.5",
        "1.3.0",
        "1.3.5",
        "1.4.0",
        "1.5.0",
        "2.0.0",
        "2.1.0",
      ]);
      // A downgrade another process installed but has not pointed anything at yet.
      yield* install("0.5.0", "just now");
      yield* install("1.0.1", "never");
      yield* install(".staging-abc", "never");
      yield* install(".pruned-0.8.0");
      yield* install("other", "never");
      yield* fs.symlink(path.join(versionsDir, "other"), path.join(versionsDir, "0.9.0"));
      const binDir = path.join(baseDir, "bin");
      const customBinDir = path.join(baseDir, "custom-bin");
      yield* fs.makeDirectory(binDir);
      yield* fs.makeDirectory(customBinDir);
      // Chained: the launcher reaches its runtime through a second link.
      yield* fs.symlink(path.join(versionsDir, "1.2.0", "t3"), path.join(baseDir, "alias-t3"));
      yield* fs.symlink(path.join(baseDir, "alias-t3"), path.join(binDir, "kode"));
      yield* fs.symlink(path.join(versionsDir, "1.2.5", "t3"), path.join(customBinDir, "t3"));
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "launchers"),
        `${path.join(customBinDir, "t3")}\n`,
      );
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "service-state.json"),
        JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.4.0",
          update: { id: "u", fromVersion: "1.4.0", targetVersion: "1.5.0", status: "rolled-back" },
        }),
      );

      const removed = yield* prunePinnedRuntimes({
        baseDir,
        keep: ["2.0.0"],
        references: [`ExecStart=${path.join(versionsDir, "1.3.5", "t3")} __service-launcher`],
      }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner(`p42\nftxt\nn${path.join(versionsDir, "1.3.0", "t3")}\n`),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { T3CODE_INSTALL_BIN_DIR: binDir }),
      );

      // 1.2.0 is the default launcher, 1.2.5 a recorded one, 1.3.0 running, 1.3.5 in the unit,
      // 1.4.0 active, 1.5.0 the rolled-back target, 2.0.0 the caller's, 0.5.0 just installed.
      // Being newer than the caller's version does not keep 2.1.0.
      assert.deepEqual(removed.toSorted(), ["0.8.0", "1.0.0", "1.1.0", "2.1.0"]);
      // The launcher found on PATH is remembered for a service that cannot see it.
      assert.equal(
        yield* fs.readFileString(path.join(baseDir, "runtime", "launchers")),
        `${path.join(customBinDir, "t3")}\n\n${path.join(binDir, "kode")}\n`,
      );
      assert.deepEqual((yield* fs.readDirectory(versionsDir)).toSorted(), [
        ".staging-abc",
        "0.5.0",
        "0.9.0",
        "1.0.1",
        "1.2.0",
        "1.2.5",
        "1.3.0",
        "1.3.5",
        "1.4.0",
        "1.5.0",
        "2.0.0",
        "other",
      ]);
    }),
  );

  it.effect("keeps a recorded Windows shim target reached through a junction", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const root = yield* fs.makeTempDirectoryScoped();
      const alias = path.join(root, "alias");
      yield* Effect.promise(() => NodeFSP.symlink(baseDir, alias, "junction"));
      const shim = path.join(root, "t3.cmd");
      const target = path.join(alias, "runtime", "versions", "1.0.0", "t3.exe");
      yield* fs.writeFileString(path.join(versionsDir, "1.0.0", "t3.exe"), "");
      yield* fs.writeFileString(shim, `@echo off\r\n"${target}" %*`);
      yield* fs.writeFileString(path.join(baseDir, "runtime", "launchers"), `${shim}\r\n`);
      assert.isTrue(yield* fs.exists(target));

      yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("explorer.exe\n")),
        Effect.provideService(HostProcess.Environment, { USERPROFILE: root }),
        Effect.provideService(HostProcess.HomeDirectory, root),
      );
      assert.isFalse(yield* fs.exists(path.join(versionsDir, "1.1.0")));
      assert.isTrue(yield* fs.exists(target));
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect("matches a Windows shim whatever its casing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const shim = path.join(baseDir, "kode.cmd");
      yield* fs.writeFileString(
        shim,
        `@echo off\r\n"${path.join(versionsDir, "1.0.0", "t3.exe").toUpperCase()}" %*`,
      );
      yield* fs.writeFileString(path.join(baseDir, "runtime", "launchers"), `${shim}\n`);

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner("C:\\Windows\\explorer.exe\n"),
        ),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.deepEqual(removed, ["1.1.0"]);
    }),
  );

  it.effect("prunes Kode runtimes without recording or changing an upstream t3.cmd", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const binDir = path.join(root, ".local", "bin");
      const upstreamExe = path.join(root, ".t3", "runtime", "versions", "0.1.15", "t3.exe");
      const upstreamShim = path.join(binDir, "t3.cmd");
      const kodeShim = path.join(binDir, "kode.cmd");
      yield* fs.makeDirectory(path.dirname(upstreamExe), { recursive: true });
      yield* fs.makeDirectory(binDir, { recursive: true });
      yield* fs.writeFileString(upstreamExe, "upstream t3\n");
      const upstreamContents = `@echo off\r\n"${upstreamExe}" %*`;
      yield* fs.writeFileString(upstreamShim, upstreamContents);
      yield* fs.writeFileString(
        kodeShim,
        `@echo off\r\n"${path.join(versionsDir, "1.0.0", "t3.exe")}" %*`,
      );

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("no references\n")),
        Effect.provideService(HostProcess.Environment, {
          PATH: binDir,
          T3CODE_INSTALL_BIN_DIR: binDir,
        }),
        Effect.provideService(HostProcess.HomeDirectory, root),
      );

      assert.deepEqual(removed, ["1.1.0"]);
      const recorded = yield* fs
        .readFileString(path.join(baseDir, "runtime", "launchers"))
        .pipe(Effect.orElseSucceed(() => ""));
      assert.include(recorded, kodeShim);
      assert.notInclude(recorded, upstreamShim);
      assert.equal(yield* fs.readFileString(upstreamShim), upstreamContents);
      assert.equal(yield* fs.readFileString(upstreamExe), "upstream t3\n");
    }).pipe(Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.each([
    { name: "the process list is unavailable", state: undefined, lsof: "" },
    { name: "the service state is unparseable", state: "{", lsof: "p1\nftxt\nn/sbin/launchd\n" },
  ])("keeps everything when $name", ({ state, lsof }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0"]);
      const statePath = path.join(baseDir, "runtime", "service-state.json");
      if (state === null) yield* fs.makeDirectory(statePath);
      else if (state !== undefined) yield* fs.writeFileString(statePath, state);

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner(lsof)),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { T3CODE_INSTALL_BIN_DIR: baseDir }),
      );
      assert.deepEqual(removed, []);
      assert.deepEqual(yield* fs.readDirectory(versionsDir), ["1.0.0"]);
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps a runtime a process runs through a symlink",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
        const entry = path.join(versionsDir, "1.0.0", "t3");
        // Multicall coreutils (Ubuntu's uutils) refuse to run renamed, so copy Node instead.
        yield* fs.copyFile(process.execPath, entry);
        yield* fs.chmod(entry, 0o755);
        const link = path.join(baseDir, "t3");
        yield* fs.symlink(entry, link);
        // Its argv names only the link, as with `kode serve` run from PATH. Removing the link after
        // spawning leaves the process's executable as the only reference.
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* spawner.spawn(ChildProcess.make(link, ["-e", "setTimeout(() => {}, 30_000)"]));
        yield* fs.remove(link);

        const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.Environment, { T3CODE_INSTALL_BIN_DIR: baseDir }),
          Effect.provide(ProcessRunner.layer),
        );
        assert.deepEqual(removed, ["1.1.0"]);
      }),
  );
});

it.layer(NodeServices.layer)("removeServiceRuntimeFromPath", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "removes only Kode's runtime from a service child's PATH",
    () =>
      Effect.gen(function* () {
        const upstream = "/home/user/.t3/runtime/versions/0.1.15";
        const installedPath = `/home/user/.kode/runtime/versions/1.0.0:${upstream}:/usr/bin:/bin`;
        const service = { PATH: installedPath, [SERVICE_LAUNCHER_CONTEXT_ENV]: "{}" };
        const foreground = { PATH: installedPath };
        for (const environment of [service, foreground]) {
          yield* removeServiceRuntimeFromPath("/home/user/.kode").pipe(
            Effect.provideService(HostProcess.Platform, "darwin"),
            Effect.provideService(HostProcess.Environment, environment),
          );
        }
        assert.equal(service.PATH, `${upstream}:/usr/bin:/bin`);
        assert.equal(foreground.PATH, installedPath);
      }),
  );
});

it.layer(NodeServices.layer)("Kode launcher ownership", (it) => {
  it.effect("resolves legacy Windows shims with a differently cased Kode target", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const kodeExe = path.join(root, ".kode", "runtime", "versions", "1.0.0", "t3.exe");
      const upstreamExe = path.join(root, ".t3", "runtime", "versions", "0.1.15", "t3.exe");
      const kodeShim = path.join(root, "kode-bin", "t3.cmd");
      const upstreamShim = path.join(root, "upstream-bin", "t3.cmd");
      for (const file of [kodeExe, upstreamExe, kodeShim, upstreamShim]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      yield* fs.writeFileString(kodeShim, `@echo off\r\n"${kodeExe.toUpperCase()}" %*`);
      yield* fs.writeFileString(upstreamShim, `@echo off\r\n"${upstreamExe}" %*`);
      const resolve = (PATH: string) =>
        resolveLauncherPath.pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.InvokedAs, "t3.cmd"),
          Effect.provideService(HostProcess.ExecutablePath, kodeExe),
          Effect.provideService(HostProcess.Environment, { PATH }),
          Effect.provideService(HostProcess.WorkingDirectory, root),
        );
      assert.equal(yield* resolve(path.dirname(kodeShim)), kodeShim);
      assert.isUndefined(yield* resolve(`${path.dirname(upstreamShim)};${path.dirname(kodeShim)}`));
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "only claims a legacy t3 launcher that points into Kode's own runtime",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "kode-t3-coexist-" }),
        );
        const kodeHome = path.join(root, ".kode");
        const kodeVersions = path.join(kodeHome, "runtime", "versions");
        const kodeExe = path.join(kodeVersions, "1.0.0", "t3");
        const upstreamExe = path.join(root, ".t3", "runtime", "versions", "0.1.15", "t3");
        for (const file of [kodeExe, upstreamExe]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "", { mode: 0o755 });
        }
        const binDir = path.join(root, ".local", "bin");
        const upstreamBin = path.join(root, "upstream-bin");
        yield* fs.makeDirectory(binDir, { recursive: true });
        yield* fs.makeDirectory(upstreamBin);
        const kodeLauncher = path.join(binDir, "kode");
        yield* fs.writeFileString(kodeLauncher, posixLauncherScript(kodeExe), { mode: 0o755 });
        const upstreamLauncher = path.join(upstreamBin, "t3");
        yield* fs.writeFileString(upstreamLauncher, posixLauncherScript(upstreamExe), {
          mode: 0o755,
        });
        yield* fs.writeFileString(
          path.join(kodeHome, "runtime", "launchers"),
          `${upstreamLauncher}\n`,
        );
        const resolve = (invokedAs: string, PATH: string) =>
          resolveLauncherPath.pipe(
            Effect.provideService(HostProcess.InvokedAs, invokedAs),
            Effect.provideService(HostProcess.ExecutablePath, kodeExe),
            Effect.provideService(HostProcess.Environment, { PATH }),
            Effect.provideService(HostProcess.WorkingDirectory, root),
          );

        assert.equal(yield* resolve("kode", `${binDir}:${upstreamBin}`), kodeLauncher);
        assert.isUndefined(yield* resolve("t3", `${upstreamBin}:${binDir}`));

        const legacyKodeT3 = path.join(binDir, "t3");
        yield* fs.symlink(kodeExe, legacyKodeT3);
        assert.equal(yield* resolve("t3", binDir), legacyKodeT3);
        const legacyScriptBin = path.join(root, "legacy-script-bin");
        yield* fs.makeDirectory(legacyScriptBin);
        const legacyKodeT3Script = path.join(legacyScriptBin, "t3");
        yield* fs.writeFileString(legacyKodeT3Script, posixLauncherScript(kodeExe), {
          mode: 0o755,
        });
        assert.equal(yield* resolve("t3", legacyScriptBin), legacyKodeT3Script);

        const launchers = yield* findPosixLaunchers({
          launchedAs: kodeExe,
          versionsDir: kodeVersions,
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            PATH: `${upstreamBin}:${binDir}:${legacyScriptBin}`,
            T3CODE_INSTALL_BIN_DIR: binDir,
          }),
          Effect.provideService(HostProcess.HomeDirectory, root),
        );
        assert.deepEqual(launchers, [kodeLauncher, legacyKodeT3, legacyKodeT3Script]);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "finds a legacy Kode t3 launcher in the default bin dir when it is off PATH",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "kode-t3-off-path-" }),
        );
        const kodeHome = path.join(root, ".kode");
        const kodeVersions = path.join(kodeHome, "runtime/versions");
        const kodeExe = path.join(kodeVersions, "1.0.0/t3");
        const legacyLauncher = path.join(root, ".local/bin/t3");
        yield* fs.makeDirectory(path.dirname(kodeExe), { recursive: true });
        yield* fs.writeFileString(kodeExe, "", { mode: 0o755 });
        yield* fs.makeDirectory(path.dirname(legacyLauncher), { recursive: true });
        yield* fs.symlink(kodeExe, legacyLauncher);

        const launchers = yield* findPosixLaunchers({
          launchedAs: kodeExe,
          versionsDir: kodeVersions,
        }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: "/usr/bin" }),
          Effect.provideService(HostProcess.HomeDirectory, root),
        );

        assert.deepEqual(launchers, [legacyLauncher]);
      }),
  );
});
