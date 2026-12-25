#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";

import { vitePlusCommand } from "./check-changed-command.ts";

const TRANSLATION_CATALOG_GLOB = "apps/*/src/i18n/translations/*.json";

type Catalog = Readonly<Record<string, unknown>>;
type Stage = 1 | 2 | 3;

const ABSENT = Symbol("absent");

class I18nMergeError extends Schema.TaggedError<I18nMergeError>()("I18nMergeError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export function mergeCatalogs(base: Catalog, ours: Catalog, theirs: Catalog) {
  const keys = [
    ...Object.keys(theirs),
    ...Object.keys(ours).filter((key) => !Object.hasOwn(theirs, key)),
  ];
  const entries: Array<readonly [string, unknown]> = [];
  const conflicts: string[] = [];

  for (const key of keys) {
    const baseValue = Object.hasOwn(base, key) ? base[key] : ABSENT;
    const ourValue = Object.hasOwn(ours, key) ? ours[key] : ABSENT;
    const theirValue = Object.hasOwn(theirs, key) ? theirs[key] : ABSENT;

    let merged: unknown;
    if (Equal.equals(ourValue, theirValue)) {
      merged = ourValue;
    } else if (Equal.equals(ourValue, baseValue)) {
      merged = theirValue;
    } else if (Equal.equals(theirValue, baseValue)) {
      merged = ourValue;
    } else {
      conflicts.push(key);
      continue;
    }

    if (merged !== ABSENT) entries.push([key, merged]);
  }

  return { catalog: Object.fromEntries(entries), conflicts: conflicts.toSorted() };
}

const decodeCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeCatalog = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

const parseCatalog = (content: string, source: string) =>
  decodeCatalog(content).pipe(
    Effect.mapError(
      (cause) =>
        new I18nMergeError({ detail: `Could not parse ${source} as a JSON object.`, cause }),
    ),
  );

const collectText = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

const runProcess = Effect.fn("runProcess")(function* (
  cwd: string,
  executable: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner
    .spawn(ChildProcess.make(executable, [...args], { cwd }))
    .pipe(
      Effect.mapError(
        (cause) => new I18nMergeError({ detail: `Could not start ${executable}.`, cause }),
      ),
    );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [collectText(child.stdout), collectText(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.mapError(
      (cause) => new I18nMergeError({ detail: `Could not read output from ${executable}.`, cause }),
    ),
  );

  if (exitCode !== 0) {
    const command = [executable, ...args].join(" ");
    const detail = stderr.trim();
    return yield* new I18nMergeError({
      detail: `${command} exited with code ${exitCode}${detail ? `: ${detail}` : ""}`,
    });
  }

  return stdout;
});

const parseUnmergedCatalogs = Effect.fn("parseUnmergedCatalogs")(function* (stdout: string) {
  const byPath = new Map<string, Map<Stage, string>>();
  for (const record of stdout.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    const [mode, oid, stageText] = tab === -1 ? [] : record.slice(0, tab).split(" ");
    const stage = Number(stageText);
    const catalogPath = tab === -1 ? "" : record.slice(tab + 1);
    if (
      mode === undefined ||
      oid === undefined ||
      (stage !== 1 && stage !== 2 && stage !== 3) ||
      catalogPath.length === 0
    ) {
      return yield* new I18nMergeError({ detail: `Unexpected git ls-files entry: ${record}` });
    }
    const stages = byPath.get(catalogPath) ?? new Map<Stage, string>();
    stages.set(stage, oid);
    byPath.set(catalogPath, stages);
  }
  return [...byPath].map(([catalogPath, stages]) => ({ path: catalogPath, stages }));
});

const mergeI18nCatalogs = Effect.fn("mergeI18nCatalogs")(function* (repoRoot?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const startDir = path.resolve(repoRoot ?? ".");
  const cwd = (yield* runProcess(startDir, "git", ["rev-parse", "--show-toplevel"])).trim();
  const listed = yield* runProcess(cwd, "git", [
    "ls-files",
    "-u",
    "-z",
    "--",
    TRANSLATION_CATALOG_GLOB,
  ]);
  const catalogs = yield* parseUnmergedCatalogs(listed);

  if (catalogs.length === 0) {
    yield* Console.log("No unmerged i18n catalogs.");
    return;
  }

  const resolved: string[] = [];
  const unresolved: string[] = [];

  for (const catalog of catalogs) {
    const ourOid = catalog.stages.get(2);
    const theirOid = catalog.stages.get(3);
    if (ourOid === undefined || theirOid === undefined) {
      unresolved.push(
        `${catalog.path}: missing ours or theirs stage (resolve the modify/delete manually)`,
      );
      continue;
    }

    const baseOid = catalog.stages.get(1);
    const [baseContent, ourContent, theirContent] = yield* Effect.all([
      baseOid === undefined
        ? Effect.succeed("{}")
        : runProcess(cwd, "git", ["cat-file", "blob", baseOid]),
      runProcess(cwd, "git", ["cat-file", "blob", ourOid]),
      runProcess(cwd, "git", ["cat-file", "blob", theirOid]),
    ]);
    const [base, ours, theirs] = yield* Effect.all([
      parseCatalog(baseContent, `base ${catalog.path}`),
      parseCatalog(ourContent, `ours ${catalog.path}`),
      parseCatalog(theirContent, `theirs ${catalog.path}`),
    ]);

    const { catalog: merged, conflicts } = mergeCatalogs(base, ours, theirs);
    if (conflicts.length > 0) {
      unresolved.push(`${catalog.path}: conflicting keys ${conflicts.join(", ")}`);
      continue;
    }

    const encoded = yield* encodeCatalog(merged).pipe(
      Effect.mapError(
        (cause) => new I18nMergeError({ detail: `Could not encode ${catalog.path}.`, cause }),
      ),
    );
    yield* fs
      .writeFileString(path.join(cwd, catalog.path), `${encoded}\n`)
      .pipe(
        Effect.mapError(
          (cause) => new I18nMergeError({ detail: `Could not write ${catalog.path}.`, cause }),
        ),
      );
    resolved.push(catalog.path);
  }

  if (resolved.length > 0) {
    const [command, args] = vitePlusCommand(["fmt", ...resolved]);
    yield* runProcess(cwd, command, args);
    yield* runProcess(cwd, "git", ["add", "--", ...resolved]);
    yield* Console.log(
      `Resolved and staged ${resolved.length} i18n catalog(s):\n${resolved
        .map((file) => `  ${file}`)
        .join("\n")}`,
    );
  }

  if (unresolved.length > 0) {
    return yield* new I18nMergeError({
      detail: `Left ${unresolved.length} i18n catalog(s) unresolved:\n${unresolved
        .map((line) => `  ${line}`)
        .join("\n")}`,
    });
  }
});

const mergeI18nCatalogsCommand = Command.make("merge-i18n-catalogs", {}, () =>
  mergeI18nCatalogs(),
).pipe(
  Command.withDescription(
    "Merge unmerged GT translation catalogs by key, format them, and stage the results.",
  ),
);

if (import.meta.main) {
  Command.run(mergeI18nCatalogsCommand, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
