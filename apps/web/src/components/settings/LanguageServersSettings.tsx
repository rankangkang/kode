import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import type { EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const customExample = JSON.stringify(
  [
    {
      name: "Lua",
      languageId: "lua",
      extensions: [".lua"],
      command: "/absolute/path/to/lua-language-server",
      args: [],
    },
  ],
  null,
  2,
);

function LanguageServerInventory({
  environments,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const m = useMessages();
  const requestedEnvironment = useSearch({
    strict: false,
    select: (search) => search.machine,
  });
  const [selected, setSelected] = useState<string | undefined>(requestedEnvironment);
  const environment =
    environments.find((candidate) => candidate.environmentId === selected) ?? environments[0];
  const environmentId = environment?.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const connected = environment?.connection.phase === "connected";
  const supported =
    environment?.serverConfig?.environment.capabilities.editorLanguageServers === true;
  const status = useEnvironmentQuery(
    environmentId !== null && connected && supported && canRead
      ? serverEnvironment.readerLanguageServers({ environmentId, input: {} })
      : null,
    m,
  );
  return (
    <>
      <SettingsRow
        title={environment?.label ?? gt("Environment")}
        description={gt(
          "Language servers run on the machine that holds your files. Kode detects executables without starting them, and starts a server when you navigate code.",
        )}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {environments.length > 1 && (
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) setSelected(value);
                }}
              >
                <SelectTrigger size="sm" className="w-auto max-w-48" aria-label={gt("Environment")}>
                  <SelectValue>
                    {(value: EnvironmentId) =>
                      environments.find((candidate) => candidate.environmentId === value)?.label ??
                      null
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((candidate) => (
                    <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                      {candidate.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!connected || !supported || !canRead || status.isPending}
              onClick={status.refresh}
            >
              <T>Refresh</T>
            </Button>
          </div>
        }
      />
      {!connected || !supported || !canRead || !status.data ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4" role="status">
          {!connected
            ? gt("Reconnect this environment to check its language servers.")
            : !supported
              ? gt("Update the host to discover language servers.")
              : !canRead
                ? gt("This connection cannot read language server status.")
                : (status.error ?? gt("Checking language servers…"))}
        </p>
      ) : (
        <>
          {status.error && (
            <p className="px-3 py-2 text-xs text-destructive sm:px-4" role="alert">
              {status.error}
            </p>
          )}
          {!canRun && (
            <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              <T>Additional language servers require terminal access on this environment.</T>
            </p>
          )}
          {status.data.servers.map((server) => (
            <SettingsRow
              key={server.extensions.join(",")}
              title={server.name}
              description={
                <span className="block space-y-1">
                  <span className="block font-mono text-xs break-words">
                    {server.extensions.join("  ")}
                  </span>
                  {!server.available && server.setup ? (
                    <span className="block">{server.setup}</span>
                  ) : null}
                </span>
              }
              control={
                <Badge variant={server.available ? "success" : "secondary"}>
                  {!server.available
                    ? gt("Not found")
                    : server.source === "bundled"
                      ? gt("Bundled")
                      : server.source === "configured"
                        ? gt("Configured", { $context: "language server executable is detected" })
                        : gt("Detected", { $context: "language server executable is detected" })}
                </Badge>
              }
            />
          ))}
          <SettingsRow
            title={gt("Custom language servers")}
            description={gt(
              "To add a compatible stdio language server, set {variable} on the host to a JSON array like this one, then restart the Kode server. The executable must be an absolute path.",
              {
                variable: "KODE_LANGUAGE_SERVERS",
              },
            )}
          >
            {status.data.configurationError && (
              <p className="text-xs text-destructive" role="alert">
                {status.data.configurationError}
              </p>
            )}
            <pre className="my-2 overflow-x-auto rounded-lg border bg-muted/35 p-3 font-mono text-xs text-muted-foreground">
              {customExample}
            </pre>
          </SettingsRow>
        </>
      )}
    </>
  );
}

export function LanguageServersSettings({
  environments,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection {...searchableSetting("language-servers")}>
      {environments.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>Connect an environment to discover language servers.</T>
        </p>
      ) : (
        <LanguageServerInventory environments={environments} />
      )}
    </SettingsSection>
  );
}
