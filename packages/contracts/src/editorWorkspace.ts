import * as Schema from "effect/Schema";
import { IsoDateTime } from "./baseSchemas.ts";

export const ReaderQueryKind = Schema.Literals([
  "definition",
  "typeDefinition",
  "implementation",
  "references",
  "callers",
]);
export type ReaderQueryKind = typeof ReaderQueryKind.Type;

export function isReaderTypeScriptPath(path: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
}

export const ReaderLanguageServerStatus = Schema.Struct({
  name: Schema.String,
  extensions: Schema.Array(Schema.String),
  source: Schema.Literals(["bundled", "path", "configured"]),
  available: Schema.Boolean,
  setup: Schema.optionalKey(Schema.String),
});
export type ReaderLanguageServerStatus = typeof ReaderLanguageServerStatus.Type;
export const ReaderLanguageServers = Schema.Struct({
  servers: Schema.Array(ReaderLanguageServerStatus),
  configurationError: Schema.optionalKey(Schema.String),
});
export type ReaderLanguageServers = typeof ReaderLanguageServers.Type;

// The existing error tag is kept for previously paired Kode servers.
export class EditorRequestError extends Schema.TaggedError<EditorRequestError>()(
  "EditorPluginError",
  { message: Schema.String },
) {}

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export const ReaderLocation = Schema.Struct({
  path: Schema.NonEmptyString,
  line: position,
  column: position,
  /** The language service's symbol range, when it knows the target's full width. */
  endLine: Schema.optionalKey(position),
  endColumn: Schema.optionalKey(position),
  label: Schema.String,
});
export type ReaderLocation = typeof ReaderLocation.Type;
export const ReaderRevision = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
);
export const ReaderDocumentInput = Schema.Struct({
  cwd: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  revision: Schema.Union([
    Schema.Literal("HEAD"),
    Schema.String.check(
      Schema.isPattern(
        /^refs\/t3\/orchestration-v2\/checkpoints\/[A-Za-z0-9_-]+\/ordinal\/[0-9]+$/,
      ),
    ),
    ReaderRevision,
  ]),
});
export type ReaderDocumentInput = typeof ReaderDocumentInput.Type;
export const ReaderDocument = Schema.Struct({ revision: ReaderRevision, contents: Schema.String });
export const ReaderBlameInput = Schema.Struct({
  cwd: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  line: position,
  // Only an object id is accepted; symbolic refs and option-like values are not.
  revision: Schema.optionalKey(ReaderRevision),
});
export type ReaderBlameInput = typeof ReaderBlameInput.Type;
export const ReaderBlame = Schema.Struct({
  author: Schema.String.check(Schema.isMaxLength(256)),
  date: Schema.NullOr(IsoDateTime),
  commit: Schema.NullOr(ReaderRevision),
  summary: Schema.String.check(Schema.isMaxLength(1024)),
  uncommitted: Schema.Boolean,
});
export type ReaderBlame = typeof ReaderBlame.Type;
export const ReaderQuery = Schema.Struct({
  cwd: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  contents: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024 * 1024))),
  /** Omitted when refreshing results against the current saved file. */
  contentHash: Schema.optionalKey(Schema.Int),
  includeDeclaration: Schema.optionalKey(Schema.Boolean),
  line: position,
  column: position,
  kind: ReaderQueryKind,
  revision: Schema.optionalKey(ReaderRevision),
});
export type ReaderQuery = typeof ReaderQuery.Type;
