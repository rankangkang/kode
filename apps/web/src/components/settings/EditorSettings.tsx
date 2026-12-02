import { T, useGT } from "gt-react";
import { useEditorPreferences } from "~/editor/editorPreferences";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { Switch } from "../ui/switch";
import { LanguageServersSettings } from "./LanguageServersSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function EditorSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [preferences, storePreferences] = useEditorPreferences();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const languageEnvironments = environments
    .filter(
      (environment) =>
        environment.connection.phase !== "unsupported" &&
        (environment.environmentId === primaryEnvironmentId || environment.entry.enabled),
    )
    .toSorted(
      (left, right) =>
        Number(right.environmentId === primaryEnvironmentId) -
        Number(left.environmentId === primaryEnvironmentId),
    );
  const editing = [
    {
      key: "autoSave",
      label: gt("Auto save"),
      description: gt("Automatically save edits to the workspace."),
    },
    {
      key: "formatOnSave",
      label: gt("Format on save"),
      description: gt("Format supported files before saving."),
    },
    { key: "lineNumbers", label: gt("Line numbers") },
    { key: "wordWrap", label: gt("Word wrap") },
    { key: "gitBlame", label: gt("Git blame") },
    { key: "tabCompletion", label: gt("Tab completion") },
    {
      key: "languageTools",
      label: gt("Language tools"),
      description: gt("Enable language intelligence in Editor."),
    },
  ] as const;

  return (
    <SettingsPageContainer>
      <SettingsSection {...searchableSetting("editor-editing")}>
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          <T>Editing preferences are saved on this device.</T>
        </p>
        {editing.map((setting) => (
          <SettingsRow
            key={setting.key}
            title={setting.label}
            description={"description" in setting ? setting.description : undefined}
            control={
              <Switch
                aria-label={setting.label}
                checked={preferences[setting.key]}
                onCheckedChange={(checked) =>
                  storePreferences((current) => ({ ...current, [setting.key]: checked }))
                }
              />
            }
          />
        ))}
      </SettingsSection>
      <LanguageServersSettings environments={languageEnvironments} />
    </SettingsPageContainer>
  );
}
