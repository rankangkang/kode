import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { findEnvironmentUpdate } from "./environment-maintenance";
import {
  isKodeEnvironment,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import type { ServerNpmRelease } from "@t3tools/contracts/server";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";

export interface EnvironmentReleaseCheck {
  readonly fromVersion: string;
  readonly targetVersion: string | null;
}

export class EnvironmentUpdateCheckError extends Schema.TaggedError<EnvironmentUpdateCheckError>()(
  "EnvironmentUpdateCheckError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

interface ReleaseCheckRequest {
  readonly readEnvironment: () => Promise<
    Pick<ExecutionEnvironmentDescriptor, "serverVersion" | "product">
  >;
  readonly lookupRelease?: (
    spec: "latest" | "nightly",
    signal: AbortSignal,
  ) => Promise<ServerNpmRelease | null>;
}

const asError = (cause: unknown) =>
  new EnvironmentUpdateCheckError({
    message:
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : m(msg("Could not check for updates.")),
    cause,
  });

/**
 * Looks up the newest T3 Code release for one environment. The atom is not
 * kept alive, so leaving the screen interrupts the lookup and aborts its fetch.
 * The argument reads the server version, which an outdated server only
 * reports through a separate description request.
 */
export const environmentReleaseCheckAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.fn((request: ReleaseCheckRequest) =>
    Effect.gen(function* () {
      const environment = yield* Effect.tryPromise({
        try: request.readEnvironment,
        catch: asError,
      });
      const fromVersion = environment.serverVersion;
      const channel = cliReleaseChannelOf(fromVersion);
      if (!isKodeEnvironment(environment)) {
        return yield* new EnvironmentUpdateCheckError({
          message: m(
            msg("This environment does not identify itself as Kode. Update it on its own machine."),
          ),
        });
      }
      if (channel === "preview") {
        return yield* new EnvironmentUpdateCheckError({
          message: m(msg("Preview builds must be updated manually.")),
        });
      }
      const targetVersion = yield* Effect.tryPromise({
        try: async (signal) => {
          if (request.lookupRelease === undefined)
            return findEnvironmentUpdate(environment, signal);
          const release = await request.lookupRelease(
            channel === "nightly" ? "nightly" : "latest",
            signal,
          );
          if (release === null || cliReleaseChannelOf(release.version) !== channel) {
            throw new Error(m(msg`No ${{ channel }} release was found.`));
          }
          return compareSemverVersions(release.version, fromVersion) > 0 ? release.version : null;
        },
        catch: asError,
      }).pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () =>
            Effect.fail(
              new EnvironmentUpdateCheckError({
                message: m(msg("Checking for updates timed out. Try again.")),
              }),
            ),
        }),
      );
      return { fromVersion, targetVersion } satisfies EnvironmentReleaseCheck;
    }),
  ).pipe(Atom.withLabel(`mobile:environment-release-check:${environmentId}`)),
);

export function releaseCheckValue(
  result: AsyncResult.AsyncResult<EnvironmentReleaseCheck, Error>,
): EnvironmentReleaseCheck | null {
  return AsyncResult.getOrElse(result, () => null);
}

export function releaseCheckError(
  result: AsyncResult.AsyncResult<EnvironmentReleaseCheck, Error>,
): string | null {
  if (!AsyncResult.isFailure(result) || result.waiting) return null;
  return Option.getOrNull(AsyncResult.error(result))?.message ?? null;
}
