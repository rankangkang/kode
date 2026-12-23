import * as Schema from "effect/Schema";
import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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

export const EditorPath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^(?![~/])(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\:\0]).+$/),
);
export type EditorPath = typeof EditorPath.Type;
export const isEditorPath = Schema.is(EditorPath);

// The host owns the catalog; paired clients must accept IDs added by newer hosts.
export const ReaderLanguageServerPresetId = Schema.String.check(
  Schema.isPattern(/^(?!custom-|host-|typescript$|constructor$|prototype$)[a-z][a-z0-9-]{0,63}$/),
);
export type ReaderLanguageServerPresetId = typeof ReaderLanguageServerPresetId.Type;
const isPreset = Schema.is(ReaderLanguageServerPresetId);
const customId = /^custom-[a-z0-9-]{1,64}$/;
const argument = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) => !/[\0\r\n]/.test(value)),
);
export const ReaderCustomLanguageServer = Schema.Struct({
  kind: Schema.Literal("custom"),
  enabled: Schema.Boolean,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  languageId: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_+.-]{1,64}$/)),
  extensions: Schema.Array(Schema.String.check(Schema.isPattern(/^\.[a-zA-Z0-9_+-]{1,32}$/))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.makeFilter((extensions) => {
      const normalized = extensions.map((extension) => extension.toLowerCase());
      return (
        new Set(normalized).size === normalized.length &&
        normalized.every((extension) => !isReaderTypeScriptPath(extension))
      );
    }),
  ),
  command: argument.check(Schema.isPattern(/^(?:\/|[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/])/)),
  args: Schema.Array(argument).check(
    Schema.isMaxLength(64),
    Schema.makeFilter((args) => args.reduce((length, arg) => length + arg.length, 0) <= 8192),
  ),
});
export type ReaderCustomLanguageServer = typeof ReaderCustomLanguageServer.Type;
const ReaderLanguageServerConfig = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("preset"), enabled: Schema.Boolean }),
  ReaderCustomLanguageServer,
]);
type ReaderLanguageServerConfig = typeof ReaderLanguageServerConfig.Type;
const validConfigKeys = (entries: Readonly<Record<string, ReaderLanguageServerConfig | null>>) =>
  Object.entries(entries).every(
    ([id, config]) =>
      (isPreset(id) || customId.test(id)) &&
      (config === null || (isPreset(id) ? config.kind === "preset" : config.kind === "custom")),
  );
export const ReaderLanguageServerSettings = Schema.Record(
  Schema.String,
  ReaderLanguageServerConfig,
).check(
  Schema.makeFilter((entries) => {
    if (
      Object.keys(entries).length > 64 ||
      !validConfigKeys(entries) ||
      JSON.stringify(entries).length > 128 * 1024
    )
      return false;
    const extensions = Object.values(entries).flatMap((config) =>
      config.kind === "custom" && config.enabled
        ? config.extensions.map((extension) => extension.toLowerCase())
        : [],
    );
    return new Set(extensions).size === extensions.length;
  }),
);
export const ReaderLanguageServerSettingsPatch = Schema.Record(
  Schema.String,
  Schema.NullOr(ReaderLanguageServerConfig),
).check(Schema.makeFilter(validConfigKeys));

export const ReaderLanguageServerStatus = Schema.Struct({
  // Optional so clients and environments can upgrade independently.
  id: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.Literals(["preset", "custom", "host", "bundled"])),
  name: Schema.String,
  extensions: Schema.Array(Schema.String),
  activeExtensions: Schema.optionalKey(Schema.Array(Schema.String)),
  source: Schema.Literals(["bundled", "path", "configured"]),
  available: Schema.Boolean,
  enabled: Schema.optionalKey(Schema.Boolean),
  managed: Schema.optionalKey(Schema.Boolean),
  executable: Schema.optionalKey(Schema.String),
  installCommand: Schema.optionalKey(Schema.String),
  documentation: Schema.optionalKey(Schema.String),
  npmPackage: Schema.optionalKey(Schema.String),
  setup: Schema.optionalKey(Schema.String),
});
export type ReaderLanguageServerStatus = typeof ReaderLanguageServerStatus.Type;
export const ReaderLanguageServers = Schema.Struct({
  servers: Schema.Array(ReaderLanguageServerStatus),
  navigationExtensions: Schema.optionalKey(Schema.Array(Schema.String)),
  npmAvailable: Schema.optionalKey(Schema.Boolean),
  configurationError: Schema.optionalKey(Schema.String),
});
export type ReaderLanguageServers = typeof ReaderLanguageServers.Type;
export const ReaderLanguageServerInstallInput = Schema.Struct({
  presetId: ReaderLanguageServerPresetId,
  action: Schema.Literals(["install", "remove"]),
});
export type ReaderLanguageServerInstallInput = typeof ReaderLanguageServerInstallInput.Type;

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

export const EditorOpenInput = Schema.Struct({
  /** Absolute host path. The CLI resolves relative arguments before calling the server. */
  path: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  line: Schema.optionalKey(position),
  column: Schema.optionalKey(position),
  /** The Kode thread whose Editor should open the file. */
  threadId: Schema.optionalKey(ThreadId),
});
export type EditorOpenInput = typeof EditorOpenInput.Type;

export const EditorOpenWorkspaceMatch = Schema.Struct({
  workspaceRoot: Schema.NonEmptyString,
  path: EditorPath,
});
export type EditorOpenWorkspaceMatch = typeof EditorOpenWorkspaceMatch.Type;

export const EditorOpenRequest = Schema.Struct({
  requestId: Schema.NonEmptyString,
  threadId: Schema.optionalKey(ThreadId),
  workspaceRoot: Schema.NonEmptyString,
  path: EditorPath,
  line: Schema.optionalKey(position),
  column: Schema.optionalKey(position),
  workspaceMatches: Schema.optionalKey(Schema.Array(EditorOpenWorkspaceMatch)),
});
export type EditorOpenRequest = typeof EditorOpenRequest.Type;

export const EditorOpenRequestErrorReason = Schema.Literals([
  "file_not_found",
  "invalid_path",
  "outside_workspace",
  "thread_not_found",
  "no_client",
  "workspace_unavailable",
]);
export type EditorOpenRequestErrorReason = typeof EditorOpenRequestErrorReason.Type;

export class EditorOpenRequestError extends Schema.TaggedError<EditorOpenRequestError>()(
  "EditorOpenRequestError",
  { reason: EditorOpenRequestErrorReason, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    switch (this.reason) {
      case "file_not_found":
        return "The file does not exist or cannot be read.";
      case "invalid_path":
        return "Only regular files inside the workspace can be opened in Editor.";
      case "outside_workspace":
        return "The file is not inside a Kode workspace.";
      case "thread_not_found":
        return "The Kode thread does not exist or is no longer open.";
      case "no_client":
        return "No connected Kode client can open Editor.";
      case "workspace_unavailable":
        return "The thread's workspace is not available on this Kode server.";
    }
  }
}
