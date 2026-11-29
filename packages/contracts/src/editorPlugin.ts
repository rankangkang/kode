import * as Schema from "effect/Schema";
import { IsoDateTime } from "./baseSchemas.ts";

export const EditorPluginId = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/),
);

export const ReaderQueryKind = Schema.Literals([
  "definition",
  "typeDefinition",
  "implementation",
  "references",
  "callers",
]);
export type ReaderQueryKind = typeof ReaderQueryKind.Type;

export const EditorPluginManifest = Schema.Struct({
  id: EditorPluginId,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  version: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  apiVersion: Schema.Literals([1, 2]),
  languages: Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(64))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
  commands: Schema.optionalKey(Schema.Array(ReaderQueryKind).check(Schema.isMaxLength(5))),
  capabilities: Schema.Array(
    Schema.Literals(["document.read", "document.edit", "language.query"]),
  ).check(Schema.isMaxLength(3)),
});

export type EditorPluginManifest = typeof EditorPluginManifest.Type;
export const EditorPluginPackage = Schema.Struct({
  manifest: EditorPluginManifest,
  html: Schema.NonEmptyString,
});
export type EditorPluginPackage = typeof EditorPluginPackage.Type;

export class EditorPluginError extends Schema.TaggedError<EditorPluginError>()(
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
  contentHash: Schema.optionalKey(Schema.Int),
  includeDeclaration: Schema.optionalKey(Schema.Boolean),
  line: position,
  column: position,
  kind: ReaderQueryKind,
  revision: Schema.optionalKey(ReaderRevision),
});
export type ReaderQuery = typeof ReaderQuery.Type;
