import { verifyReader } from "~/editorPlugins/runtime";
import { useReaderPreference } from "~/editorPlugins/readerPreference";
import { useAtomValue } from "@effect/atom-react";
import { EditorPluginPackage, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { useEnvironments } from "~/state/environments";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const decodePackage = Schema.decodeUnknownSync(Schema.fromJsonString(EditorPluginPackage));

export function EditorPluginSettings() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.editorPlugins,
  );
  if (supported.length === 0) return null;
  return (
    <SettingsSection id="code-editor-plugins" title={gt("Code Editor plugins")}>
      {supported.map((environment) => (
        <PluginManager
          key={environment.environmentId}
          environmentId={environment.environmentId}
          label={environment.label}
        />
      ))}
    </SettingsSection>
  );
}

function PluginManager({ environmentId, label }: { environmentId: EnvironmentId; label: string }) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preferred, select] = useReaderPreference(environmentId);
  const canManage = useAtomValue(
    serverEnvironment.installEditorPlugin.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(serverEnvironment.editorPlugins({ environmentId, input: {} }));
  const install = useAtomCommand(serverEnvironment.installEditorPlugin);
  const uninstall = useAtomCommand(serverEnvironment.uninstallEditorPlugin);

  const installFile = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const pkg = decodePackage(await file.text());
      await verifyReader(pkg);
      const result = await install({ environmentId, input: pkg });
      if (result._tag !== "Success") setError(gt("Could not install the editor plugin."));
    } catch {
      setError(gt("Invalid editor plugin package."));
    }
    setBusy(false);
  };
  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    const result = await uninstall({ environmentId, input: { id } });
    if (result._tag === "Success") {
      if (preferred === id) select(null);
    } else setError(gt("Could not uninstall the editor plugin."));
    setBusy(false);
  };
  return (
    <>
      <SettingsRow
        title={gt("Install from package")}
        description={label}
        control={
          <Button disabled={!canManage || busy} onClick={() => input.current?.click()}>
            {gt("Choose file")}
          </Button>
        }
      />
      <input
        hidden
        type="file"
        accept=".json,application/json"
        ref={input}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void installFile(file);
        }}
      />
      {query.data?.map((plugin) => (
        <SettingsRow
          key={plugin.id}
          title={plugin.name}
          description={`${plugin.id} · ${plugin.version}`}
          control={
            <div className="flex gap-2">
              <Button
                disabled={busy}
                aria-pressed={preferred === plugin.id}
                onClick={() => select(preferred === plugin.id ? null : plugin.id)}
              >
                {preferred === plugin.id ? gt("Disable") : gt("Enable")}
              </Button>
              <Button disabled={!canManage || busy} onClick={() => void remove(plugin.id)}>
                {gt("Uninstall")}
              </Button>
            </div>
          }
        />
      ))}
      {(error || query.error) && <p role="alert">{error ?? query.error}</p>}
    </>
  );
}
