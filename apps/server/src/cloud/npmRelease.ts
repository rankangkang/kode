import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import { npmReleaseDatabaseMigration } from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import {
  CLI_RELEASE_BASE_URL_ENV,
  CLI_RELEASE_DEFAULT_BASE_URL,
  CLI_RELEASE_METADATA_FILE,
  CliReleaseIndex,
  KODE_NPM_PACKAGE_NAME,
  cliReleaseAssetUrl,
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  releaseAssetUrl,
  updateFeedFileName,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import { isExactServiceVersion } from "./serviceProtocol.ts";

const Manifest = Schema.Struct({
  name: Schema.Literal(KODE_NPM_PACKAGE_NAME),
  version: Schema.String,
  t3code: Schema.Unknown,
});
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const decodeReleaseIndex = Schema.decodeUnknownOption(Schema.fromJsonString(CliReleaseIndex));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

export function configuredReleaseMirror(
  document: ManagedPolicyDocument | undefined,
  baseUrl: string | undefined,
) {
  const policyMirror = managedUpdateMirror(document);
  if (policyMirror !== undefined) return policyMirror;
  const feedUrl = baseUrl?.trim().replace(/\/+$/u, "");
  return !feedUrl || feedUrl === CLI_RELEASE_DEFAULT_BASE_URL
    ? undefined
    : { organization: "Configured Kode release", feedUrl };
}

/** The version offered by the selected source's platform-specific updater feed. */
export const resolveMirrorVersion = Effect.fn("NpmRelease.resolveMirrorVersion")(function* (
  mirror: { readonly organization: string; readonly feedUrl: string },
  channel: CliReleaseChannel,
) {
  if (channel === "preview") {
    return yield* new ServerNpmReleaseError({
      reason: `${mirror.organization}'s update mirror has no preview builds.`,
    });
  }
  const http = yield* HttpClient.HttpClient;
  const fileName = updateFeedFileName(
    channel === "nightly" ? "nightly" : "latest",
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  const unreadable = new ServerNpmReleaseError({
    reason: `Could not read ${fileName} from ${mirror.organization}'s update mirror.`,
  });
  const url = yield* Effect.try({
    try: () => releaseAssetUrl(mirror.feedUrl, fileName),
    catch: () => unreadable,
  });
  const body = yield* http.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.mapError(() => unreadable),
    Effect.timeoutOrElse({ duration: Duration.seconds(30), orElse: () => Effect.fail(unreadable) }),
  );
  const { fromYaml } = yield* Effect.promise(() => import("@t3tools/shared/schemaYaml"));
  const { version } = yield* Schema.decodeEffect(
    fromYaml(Schema.Struct({ version: Schema.String })),
  )(body).pipe(Effect.mapError(() => unreadable));
  if (!isExactServiceVersion(version) || cliReleaseChannelOf(version) !== channel) {
    return yield* unreadable;
  }
  return version;
});

// Keep the existing RPC name for compatibility; Kode publishes this metadata with its GitHub releases.
export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const environment = yield* HostProcess.Environment;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const mirror = configuredReleaseMirror(policy.document, environment[CLI_RELEASE_BASE_URL_ENV]);
  const fetchText = Effect.fn("NpmRelease.fetchText")(function* (url: string) {
    const unavailable = new ServerNpmReleaseError({
      reason: "Could not read Kode release metadata.",
    });
    const response = yield* http.get(url).pipe(Effect.mapError(() => unavailable));
    if (response.status === 404) return null;
    if (response.status < 200 || response.status >= 300) return yield* unavailable;
    return yield* response.text.pipe(Effect.mapError(() => unavailable));
  });
  const lookup = Effect.fn("NpmRelease.lookup")(function* (spec: string) {
    let version = spec;
    if (spec === "latest" || spec === "nightly") {
      const channel = spec === "latest" ? "stable" : "nightly";
      if (mirror !== undefined) {
        version = yield* resolveMirrorVersion(mirror, channel).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
      } else {
        for (let page = 1; page <= 10; page++) {
          const body = yield* fetchText(cliReleaseIndexPageUrl(page));
          const releases =
            body === null ? undefined : Option.getOrUndefined(decodeReleaseIndex(body));
          if (releases === undefined) {
            return yield* new ServerNpmReleaseError({
              reason: "Kode returned an invalid release index.",
            });
          }
          const found = newestCliReleaseVersion(releases, channel);
          if (found !== undefined) {
            version = found;
            break;
          }
          if (releases.length === 0) break;
        }
      }
      if (version === spec) return null;
    }
    const url = yield* Effect.try({
      try: () => cliReleaseAssetUrl(version, CLI_RELEASE_METADATA_FILE, mirror?.feedUrl),
      catch: () => new ServerNpmReleaseError({ reason: "Invalid Kode release mirror URL." }),
    });
    const body = yield* fetchText(url);
    if (body === null) {
      if (version === spec) return null;
      return yield* new ServerNpmReleaseError({
        reason: "The published Kode release has no migration metadata.",
      });
    }
    const manifest = Option.getOrUndefined(decodeManifest(body));
    const databaseMigration =
      manifest === undefined ? undefined : npmReleaseDatabaseMigration(manifest);
    if (manifest?.version !== version || databaseMigration === undefined || databaseMigration < 0) {
      return yield* new ServerNpmReleaseError({
        reason: "Kode returned invalid release metadata.",
      });
    }
    return { version, databaseMigration };
  });

  const permits = yield* Semaphore.make(2);
  const cache = yield* Cache.makeWith(
    (spec: string) =>
      permits
        .withPermits(1)(lookup(spec))
        .pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(30),
            orElse: () =>
              Effect.fail(
                new ServerNpmReleaseError({ reason: "Timed out checking Kode releases." }),
              ),
          }),
        ),
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    },
  );
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      const denial = managedUpdateRefusal(
        policy.document,
        spec === "latest" ? "stable" : spec === "nightly" ? "nightly" : cliReleaseChannelOf(spec),
      );
      if (denial !== undefined) return yield* new ServerNpmReleaseError({ reason: denial });
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make()).pipe(Layer.provide(FetchHttpClient.layer));
