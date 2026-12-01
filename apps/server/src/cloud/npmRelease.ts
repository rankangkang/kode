import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts";
import {
  CLI_RELEASE_BASE_URL_ENV,
  CLI_RELEASE_METADATA_FILE,
  CliReleaseIndex,
  KODE_NPM_PACKAGE_NAME,
  cliReleaseAssetUrl,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  npmReleaseDatabaseMigration,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient, HttpClient } from "effect/http";

const Manifest = Schema.Struct({
  name: Schema.Literal(KODE_NPM_PACKAGE_NAME),
  version: Schema.String,
  t3code: Schema.Unknown,
});
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const decodeReleaseIndex = Schema.decodeUnknownOption(Schema.fromJsonString(CliReleaseIndex));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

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
  const releaseBaseUrl = environment[CLI_RELEASE_BASE_URL_ENV];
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
      if (version === spec) return null;
    }
    const url = yield* Effect.try({
      try: () => cliReleaseAssetUrl(version, CLI_RELEASE_METADATA_FILE, releaseBaseUrl),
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
  const cache = yield* Cache.make({
    capacity: 32,
    timeToLive: Duration.minutes(1),
    lookup: (spec: string) =>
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
  });
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make()).pipe(Layer.provide(FetchHttpClient.layer));
