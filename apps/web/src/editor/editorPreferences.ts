import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const EditorPreferences = Schema.Struct({
  lineNumbers: Schema.Boolean,
  wordWrap: Schema.Boolean,
  languageTools: Schema.Boolean,
  gitBlame: Schema.Boolean,
  autoSave: Schema.Boolean,
  formatOnSave: Schema.Boolean,
  tabCompletion: Schema.Boolean,
});

export type EditorPreferences = typeof EditorPreferences.Type;

const defaultEditorPreferences: EditorPreferences = {
  lineNumbers: true,
  wordWrap: false,
  languageTools: true,
  gitBlame: true,
  autoSave: false,
  formatOnSave: false,
  tabCompletion: true,
};

export function useEditorPreferences() {
  return useLocalStorage(
    "kode:code-editor:preferences:v1",
    defaultEditorPreferences,
    EditorPreferences,
  );
}
