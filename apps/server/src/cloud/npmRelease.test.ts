import * as Queue from "effect/Queue";

import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as NpmRelease from "./npmRelease.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Deferred from "effect/Deferred";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import {
  cliReleaseAssetUrl,
  cliReleaseIndexPageUrl,
  CLI_RELEASE_METADATA_FILE,
  CLI_RELEASE_DEFAULT_BASE_URL,
} from "@t3tools/shared/cliRelease";

const version = "0.1.5-nightly.20261030.1";
const stable = "0.1.4";
const metadata = (version: string, databaseMigration = 42) => ({
  name: "@rankangkang/kode",
  version,
  t3code: { databaseMigration },
});
const asset = (version: string, baseUrl?: string) =>
  cliReleaseAssetUrl(version, CLI_RELEASE_METADATA_FILE, baseUrl);

const makeService = (
  response: (url: string) => Effect.Effect<Response>,
  environment: Record<string, string> = {},
  policy?: ManagedPolicyDocument,
) =>
  NpmRelease.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        response(request.url).pipe(Effect.map((body) => HttpClientResponse.fromWeb(request, body))),
      ),
    ),
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provide(ManagedPolicy.layerTest(policy)),
  );

it.effect(
  "reads published Kode metadata from the same release as the selected channel and caches it",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const service = yield* makeService((url) => {
        calls.push(url);
        const body =
          url === cliReleaseIndexPageUrl(1)
            ? [
                { tag_name: "v0.1.6", draft: true },
                { tag_name: "v0.1.6-preview.20261030.2" },
                { tag_name: `v${version}` },
              ]
            : url === cliReleaseIndexPageUrl(2)
              ? [{ tag_name: `v${stable}` }]
              : url === asset(version)
                ? metadata(version)
                : url === asset(stable)
                  ? metadata(stable, 41)
                  : undefined;
        return Effect.succeed(
          body === undefined ? new Response(null, { status: 404 }) : Response.json(body),
        );
      });
      expect(yield* service.get({ spec: "nightly" })).toEqual({ version, databaseMigration: 42 });
      expect(yield* service.get({ spec: "latest" })).toEqual({
        version: stable,
        databaseMigration: 41,
      });
      expect(yield* service.get({ spec: "latest" })).toEqual({
        version: stable,
        databaseMigration: 41,
      });
      expect(calls).toEqual([
        cliReleaseIndexPageUrl(1),
        asset(version),
        cliReleaseIndexPageUrl(1),
        cliReleaseIndexPageUrl(2),
        asset(stable),
      ]);
    }),
);

it.effect("reads exact release metadata from the configured archive mirror", () =>
  Effect.gen(function* () {
    const mirror = "https://mirror.example/download?token=fixture";
    const service = yield* makeService(
      (url) => {
        expect(url).toBe(asset(version, mirror));
        return Effect.succeed(Response.json(metadata(version)));
      },
      { T3CODE_RELEASE_BASE_URL: mirror },
    );
    expect(yield* service.get({ spec: version })).toEqual({ version, databaseMigration: 42 });
  }),
);

it.effect("resolves a track and its metadata from the same mirror without contacting GitHub", () =>
  Effect.gen(function* () {
    const mirror = "https://mirror.example/download?token=fixture";
    const calls: string[] = [];
    const service = yield* makeService(
      (url) => {
        calls.push(url);
        return Effect.succeed(
          url === "https://mirror.example/download/latest-linux.yml?token=fixture"
            ? new Response(`version: ${stable}\n`)
            : url === asset(stable, mirror)
              ? Response.json(metadata(stable))
              : new Response(null, { status: 403 }),
        );
      },
      { T3CODE_RELEASE_BASE_URL: mirror },
    );
    expect(yield* service.get({ spec: "latest" })).toEqual({
      version: stable,
      databaseMigration: 42,
    });
    expect(calls).toEqual([
      "https://mirror.example/download/latest-linux.yml?token=fixture",
      asset(stable, mirror),
    ]);
  }),
);

it.effect("honors the administrator's mirror over an environment override", () =>
  Effect.gen(function* () {
    const mirror = "https://managed.example/releases";
    const calls: string[] = [];
    const service = yield* makeService(
      (url) => {
        calls.push(url);
        return Effect.succeed(
          url === mirror + "/nightly-linux.yml"
            ? new Response(`version: '${version}'\n`)
            : url === asset(version, mirror)
              ? Response.json(metadata(version))
              : new Response(null, { status: 403 }),
        );
      },
      { T3CODE_RELEASE_BASE_URL: "https://other.example/releases" },
      {
        schemaVersion: 1,
        organization: "Fixture",
        limits: { updates: { mode: "auto", feedUrl: mirror } },
      },
    );
    expect(yield* service.get({ spec: "nightly" })).toEqual({ version, databaseMigration: 42 });
    expect(calls).toEqual([mirror + "/nightly-linux.yml", asset(version, mirror)]);
  }),
);

it.effect("keeps a default SSH release URL on the normal public index", () =>
  Effect.gen(function* () {
    const service = yield* makeService(
      (url) =>
        Effect.succeed(
          url === cliReleaseIndexPageUrl(1)
            ? Response.json([{ tag_name: `v${stable}` }])
            : url === asset(stable)
              ? Response.json(metadata(stable))
              : new Response(null, { status: 404 }),
        ),
      { T3CODE_RELEASE_BASE_URL: CLI_RELEASE_DEFAULT_BASE_URL },
    );
    expect(yield* service.get({ spec: "latest" })).toEqual({
      version: stable,
      databaseMigration: 42,
    });
  }),
);

it.effect("distinguishes an unpublished version from a published release without metadata", () =>
  Effect.gen(function* () {
    const service = yield* makeService((url) =>
      Effect.succeed(
        url === cliReleaseIndexPageUrl(1)
          ? Response.json([{ tag_name: `v${stable}` }])
          : new Response(null, { status: 404 }),
      ),
    );
    expect(yield* service.get({ spec: version })).toBeNull();
    expect(Result.isFailure(yield* service.get({ spec: "latest" }).pipe(Effect.result))).toBe(true);
  }),
);

it.effect.each([
  "not json",
  JSON.stringify(metadata("9.9.9")),
  JSON.stringify({ name: "t3", version, t3code: { databaseMigration: 42 } }),
  JSON.stringify(metadata(version, -1)),
  JSON.stringify({ name: "@rankangkang/kode", version }),
])("rejects invalid or unrelated release metadata: %s", (body) =>
  Effect.gen(function* () {
    const service = yield* makeService(() => Effect.succeed(new Response(body)));
    const found = yield* service.get({ spec: version }).pipe(Effect.result);
    expect(Result.isFailure(found)).toBe(true);
    if (Result.isFailure(found)) expect(found.failure).toBeInstanceOf(ServerNpmReleaseError);
  }),
);

it.effect("reports HTTP errors and bounds a stalled request", () =>
  Effect.gen(function* () {
    const service = yield* makeService((url) =>
      Effect.succeed(
        url === asset(version)
          ? new Response(null, { status: 503 })
          : new Response(new ReadableStream()),
      ),
    );
    expect(Result.isFailure(yield* service.get({ spec: version }).pipe(Effect.result))).toBe(true);
    const stalled = yield* service.get({ spec: stable }).pipe(Effect.result, Effect.forkChild);
    yield* TestClock.adjust("30 seconds");
    expect(Result.isFailure(yield* Fiber.join(stalled))).toBe(true);
  }),
);

it.effect("runs at most two release lookups at once", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const release = yield* Deferred.make<void>();
    let running = 0;
    let peak = 0;
    const service = yield* makeService(() =>
      Effect.gen(function* () {
        peak = Math.max(peak, ++running);
        yield* Queue.offer(started, undefined);
        yield* Deferred.await(release);
        running--;
        return new Response(null, { status: 404 });
      }),
    );
    const lookups = yield* Effect.forEach(
      ["1.0.0", "1.0.1", "1.0.2"],
      (spec) => service.get({ spec }),
      { concurrency: "unbounded" },
    ).pipe(Effect.forkChild);
    yield* Queue.take(started);
    yield* Queue.take(started);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(lookups)).toEqual([null, null, null]);
    expect(peak).toBe(2);
  }),
);

it.effect("retries a failed lookup instead of caching the failure", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService(() => {
      calls += 1;
      return Effect.succeed(
        calls === 1 ? new Response(null, { status: 503 }) : Response.json(metadata(stable)),
      );
    });
    const first = yield* service.get({ spec: stable }).pipe(Effect.result);
    expect(Result.isFailure(first)).toBe(true);
    expect(yield* service.get({ spec: stable })).toEqual({
      version: stable,
      databaseMigration: 42,
    });
    expect(calls).toBe(2);
  }),
);

it.effect.each(["--registry=https://example.com", "../other", "other-package@latest", "*", ""])(
  "rejects invalid release specs before requesting metadata: %s",
  (spec) =>
    Effect.gen(function* () {
      const service = yield* makeService(() =>
        Effect.die("invalid spec must not request release metadata"),
      );
      expect(Result.isFailure(yield* service.get({ spec }).pipe(Effect.result))).toBe(true);
    }),
);
