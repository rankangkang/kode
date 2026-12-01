import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ClientSettingsPatch } from "./settings.ts";

export const T3SettingsImportCategory = Schema.Literals([
  "providers",
  "preferences",
  "client",
  "keybindings",
  "themes",
  "projects",
]);
export type T3SettingsImportCategory = typeof T3SettingsImportCategory.Type;

export const T3SettingsImportSource = Schema.Struct({
  directory: Schema.optionalKey(TrimmedNonEmptyString),
  includeProjects: Schema.optionalKey(Schema.Boolean),
});

export const T3SettingsImportSelection = Schema.Struct({
  directory: TrimmedNonEmptyString,
  categories: Schema.Array(T3SettingsImportCategory).check(Schema.isMaxLength(6)),
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
});
export type T3SettingsImportSelection = typeof T3SettingsImportSelection.Type;

const T3SettingsImportCategorySummary = Schema.Struct({
  category: T3SettingsImportCategory,
  count: NonNegativeInt,
  skipped: NonNegativeInt,
});

const T3SettingsImportProject = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  isScratch: Schema.Boolean,
  unavailableReason: Schema.optionalKey(
    Schema.Literals(["already-added", "folder-unavailable", "scratch-unavailable"]),
  ),
});
export type T3SettingsImportProject = typeof T3SettingsImportProject.Type;

export const T3SettingsImportPreview = Schema.Struct({
  directory: TrimmedNonEmptyString,
  hasHistory: Schema.Boolean,
  categories: Schema.Array(T3SettingsImportCategorySummary),
  projects: Schema.optionalKey(Schema.Array(T3SettingsImportProject)),
});
export type T3SettingsImportPreview = typeof T3SettingsImportPreview.Type;

export const T3SettingsImportResult = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({
      ...T3SettingsImportCategorySummary.fields,
      failed: Schema.Boolean,
    }),
  ),
  clientSettings: ClientSettingsPatch,
});
export type T3SettingsImportResult = typeof T3SettingsImportResult.Type;

export class T3SettingsImportError extends Schema.TaggedError<T3SettingsImportError>()(
  "T3SettingsImportError",
  {
    reason: Schema.Literals(["unreadable", "same-directory", "not-found"]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "same-directory":
        return "This directory is already used by Kode.";
      case "not-found":
        return "No T3 Code settings were found in this directory.";
      case "unreadable":
        return "The T3 Code settings directory could not be read.";
    }
  }
}

/** Only visual preferences, never the source Chromium profile or its other storage keys. */
export const T3SettingsImportDesktopAppearance = Schema.Struct({
  theme: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  appearance: Schema.optionalKey(Schema.Literals(["light", "dark", "system"])),
  halves: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  customThemes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024))),
});
export type T3SettingsImportDesktopAppearance = typeof T3SettingsImportDesktopAppearance.Type;
