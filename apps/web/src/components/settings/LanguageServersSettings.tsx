import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  ReaderCustomLanguageServer,
  ReaderLanguageServerPresetId,
  isManagedSettingPath,
  type EnvironmentId,
  type ReaderLanguageServerStatus,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useSearch } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";

const isCustomServer = Schema.is(ReaderCustomLanguageServer);
const isPresetId = Schema.is(ReaderLanguageServerPresetId);
type SettingsPatch = NonNullable<ServerSettingsPatch["editorLanguageServers"]>;

function CustomLanguageServerDialog({
  environmentLabel,
  id,
  initial,
  saved,
  busy,
  onSave,
  onClose,
}: {
  readonly environmentLabel: string;
  readonly id: string;
  readonly initial: ReaderCustomLanguageServer | undefined;
  readonly saved: NonNullable<
    EnvironmentPresentation["serverConfig"]
  >["settings"]["editorLanguageServers"];
  readonly busy: boolean;
  readonly onSave: (patch: SettingsPatch) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [languageId, setLanguageId] = useState(initial?.languageId ?? "");
  const [extensions, setExtensions] = useState(initial?.extensions.join(", ") ?? "");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [argumentsText, setArgumentsText] = useState(initial?.args.join("\n") ?? "");
  const entry = {
    kind: "custom" as const,
    enabled: initial?.enabled ?? true,
    name: name.trim(),
    languageId: languageId.trim(),
    extensions: extensions
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((extension) => (extension.startsWith(".") ? extension : "." + extension).toLowerCase()),
    command: command.trim(),
    args: argumentsText.split(/\r?\n/).filter((argument) => argument.length > 0),
  };
  const valid = isCustomServer(entry);
  const conflict = entry.enabled
    ? Object.entries(saved).find(
        ([key, server]) =>
          key !== id &&
          server.kind === "custom" &&
          server.enabled &&
          server.extensions.some((extension) => entry.extensions.includes(extension.toLowerCase())),
      )?.[1]
    : undefined;
  const duplicate = conflict?.kind === "custom" ? conflict.name : undefined;
  const canSave = valid && duplicate === undefined && !busy;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {initial ? <T>Edit language server</T> : <T>Add language server</T>}
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Run a stdio language server on {environment}. It can replace a preset for the same file extensions.",
              {
                environment: environmentLabel,
              },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave) onSave({ [id]: entry });
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={formId + "-name"}>
                <T>Display name</T>
              </Label>
              <Input
                id={formId + "-name"}
                value={name}
                onChange={(event) => setName(event.target.value)}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- example language and server names
                placeholder="PHP · Phpactor"
                maxLength={100}
                autoFocus
                disabled={busy}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
              <div className="grid gap-1.5">
                <Label htmlFor={formId + "-language"}>
                  <T>Language ID</T>
                </Label>
                <Input
                  id={formId + "-language"}
                  value={languageId}
                  onChange={(event) => setLanguageId(event.target.value)}
                  placeholder="php"
                  maxLength={64}
                  disabled={busy}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={formId + "-extensions"}>
                  <T>File extensions</T>
                </Label>
                <Input
                  id={formId + "-extensions"}
                  value={extensions}
                  onChange={(event) => setExtensions(event.target.value)}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- literal file extensions
                  placeholder=".php, .phtml"
                  disabled={busy}
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={formId + "-command"}>
                <T>Executable path</T>
              </Label>
              <Input
                id={formId + "-command"}
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="/absolute/path/to/phpactor"
                maxLength={4096}
                disabled={busy}
              />
              <p className="text-xs text-muted-foreground">
                <T>Use an absolute path on the selected machine, not a path in your browser.</T>
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={formId + "-arguments"}>
                <T>Arguments (optional)</T>
              </Label>
              <Textarea
                id={formId + "-arguments"}
                value={argumentsText}
                onChange={(event) => setArgumentsText(event.target.value)}
                placeholder="language-server"
                rows={3}
                disabled={busy}
              />
              <p className="text-xs text-muted-foreground">
                <T>
                  One argument per line. No shell quoting or secrets; these values are saved in
                  environment settings.
                </T>
              </p>
            </div>
            {duplicate !== undefined ? (
              <p role="alert" className="text-xs text-destructive">
                {gt("These extensions overlap with {name}. Disable or edit that server first.", {
                  name: duplicate,
                })}
              </p>
            ) : !valid &&
              name.trim() &&
              languageId.trim() &&
              extensions.trim() &&
              command.trim() ? (
              <p role="alert" className="text-xs text-destructive">
                <T>
                  Enter a valid language ID, unique non-TypeScript/JavaScript extensions, and an
                  absolute executable path.
                </T>
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            <T>Cancel</T>
          </Button>
          <Button form={formId} type="submit" disabled={!canSave}>
            {busy && <Spinner />}
            {initial ? <T>Save changes</T> : <T>Add server</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LanguageServerSetupDialog({
  server,
  environmentLabel,
  npmAvailable,
  canManage,
  installing,
  error,
  onInstall,
  onClose,
}: {
  readonly server: ReaderLanguageServerStatus;
  readonly environmentLabel: string;
  readonly npmAvailable: boolean;
  readonly canManage: boolean;
  readonly installing: boolean;
  readonly error: string | null;
  readonly onInstall: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const managedInstall = server.npmPackage !== undefined && npmAvailable && canManage;
  const url = server.documentation ? URL.parse(server.documentation) : null;
  const documentation = url?.protocol === "https:" ? url.href : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{server.name}</DialogTitle>
          <DialogDescription>
            {managedInstall
              ? gt("Install this language server on {environment}.", {
                  environment: environmentLabel,
                })
              : gt("Set up this language server on {environment}.", {
                  environment: environmentLabel,
                })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {managedInstall ? (
            <>
              <div className="rounded-lg border bg-muted/30 px-3 py-2.5">
                <p className="text-xs text-muted-foreground">
                  <T>npm package</T>
                </p>
                <p className="mt-1 font-mono text-sm">{server.npmPackage}</p>
              </div>
              <p className="text-sm text-muted-foreground">
                <T>
                  Kode installs the package in its own directory, without changing global packages
                  or running npm lifecycle scripts.
                </T>
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {server.executable
                  ? gt(
                      "Install the required runtime and add {executable} to the Kode server's PATH. Then refresh the list.",
                      { executable: server.executable },
                    )
                  : server.setup}
              </p>
              {server.npmPackage && !npmAvailable && (
                <p className="text-sm text-muted-foreground">
                  <T>Install Node.js and npm on this machine to enable automatic installation.</T>
                </p>
              )}
              {server.installCommand && (
                <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border bg-muted/30 p-3 font-mono text-xs">
                  {server.installCommand}
                </pre>
              )}
            </>
          )}
          {server.id === "php" && (
            <p className="text-xs text-muted-foreground">
              <T>
                Intelephense has free definition and reference navigation. Type definitions and
                implementations require a separate commercial license.
              </T>
            </p>
          )}
          {documentation && (
            <a
              href={documentation}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1.5 text-sm text-primary hover:underline"
            >
              <T>Installation guide</T>
              <ExternalLinkIcon className="size-3.5" />
            </a>
          )}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            {managedInstall ? <T>Cancel</T> : <T>Close</T>}
          </Button>
          {managedInstall && (
            <Button disabled={installing} onClick={onInstall}>
              {installing ? (
                <>
                  <Spinner />
                  <T>Installing…</T>
                </>
              ) : (
                <>
                  <DownloadIcon />
                  <T>Install</T>
                </>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LanguageServerRow({
  server,
  npmAvailable,
  canManage,
  busy,
  onSetup,
  onToggle,
  onEdit,
  onRemove,
}: {
  readonly server: ReaderLanguageServerStatus;
  readonly npmAvailable: boolean;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onSetup: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const enabled = server.enabled !== false;
  const overridden = enabled && server.activeExtensions?.length === 0;
  const editable = server.kind === "custom";
  const configurable = editable || (server.kind === "preset" && (server.available || !enabled));
  const installable = npmAvailable && server.npmPackage !== undefined && canManage;
  const status = !enabled
    ? gt("Disabled")
    : overridden
      ? gt("Overridden")
      : !server.available
        ? gt("Not found")
        : server.managed
          ? gt("Installed by Kode")
          : server.source === "bundled"
            ? gt("Bundled")
            : server.source === "configured"
              ? gt("Configured", { $context: "language server executable is detected" })
              : gt("Detected", { $context: "language server executable is detected" });
  return (
    <SettingsRow
      title={server.name}
      description={
        <span className="block space-y-1">
          <span className="block font-mono text-xs break-words">
            {server.extensions.join("  ")}
          </span>
          {server.kind === "host" ? (
            <span className="block">{gt("Defined by a host environment variable.")}</span>
          ) : server.kind === undefined && !server.available && server.setup ? (
            <span className="block">{server.setup}</span>
          ) : server.id === "php" ? (
            <span className="block">
              <T>Free and premium features</T>
            </span>
          ) : null}
          {enabled &&
            server.activeExtensions &&
            server.activeExtensions.length < server.extensions.length && (
              <span className="block">
                <T>A custom server takes priority for overlapping extensions.</T>
              </span>
            )}
        </span>
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Badge variant={enabled && !overridden && server.available ? "success" : "secondary"}>
            {status}
          </Badge>
          {!server.available && server.kind === "preset" && (
            <Button variant="outline" size="sm" onClick={onSetup} disabled={busy}>
              {installable && <DownloadIcon />}
              {installable ? <T>Install</T> : <T>Setup</T>}
            </Button>
          )}
          {!server.available && server.kind === "host" && server.setup && (
            <Button variant="outline" size="sm" onClick={onSetup} disabled={busy}>
              <T>Setup</T>
            </Button>
          )}
          {configurable && (
            <Switch
              size="sm"
              checked={enabled}
              onCheckedChange={onToggle}
              disabled={!canManage || busy}
              aria-label={gt("Enable {name}", { name: server.name })}
            />
          )}
          {(editable || server.managed) && (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={!canManage || busy}
                    aria-label={gt("Manage {name}", { name: server.name })}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {editable && (
                  <MenuItem onClick={onEdit}>
                    <PencilIcon />
                    <T>Edit server</T>
                  </MenuItem>
                )}
                <MenuItem variant="destructive" onClick={onRemove}>
                  <Trash2Icon />
                  {editable ? <T>Remove server</T> : <T>Uninstall</T>}
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
        </div>
      }
    />
  );
}

function LanguageServerInventory({
  environments,
  requestedEnvironment,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly requestedEnvironment: string | undefined;
}) {
  const [selected, setSelected] = useState<string | undefined>(requestedEnvironment);
  const environment =
    environments.find((candidate) => candidate.environmentId === selected) ?? environments[0]!;
  return (
    <EnvironmentLanguageServers
      key={environment.environmentId}
      environment={environment}
      environments={environments}
      onSelect={setSelected}
    />
  );
}

function EnvironmentLanguageServers({
  environment,
  environments,
  onSelect,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly onSelect: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = environment.environmentId;
  const environmentLabel = settingsScopeEnvironmentLabel(environment, environments);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const connected = environment.connection.phase === "connected";
  const supported =
    environment.serverConfig?.environment.capabilities.editorLanguageServers === true;
  const managementSupported =
    environment.serverConfig?.environment.capabilities.editorLanguageServerManagement === true;
  const canInstall = useAtomValue(
    serverEnvironment.manageReaderLanguageServerInstallation.permissionAtom(environmentId),
  );
  const policy = environment.serverConfig?.managedPolicy;
  const canManage =
    connected &&
    managementSupported &&
    canWrite &&
    canRun &&
    !policy?.lockedSettings.includes("editorLanguageServers");
  const saved = environment.serverConfig?.settings.editorLanguageServers ?? {};
  const status = useEnvironmentQuery(
    connected && supported && canRead
      ? serverEnvironment.readerLanguageServers({ environmentId, input: {} })
      : null,
    m,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const manageInstallation = useAtomCommand(
    serverEnvironment.manageReaderLanguageServerInstallation,
    { reportFailure: false },
  );
  const [busy, setBusy] = useState(false);
  const [installAbort, setInstallAbort] = useState<AbortController | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [setup, setSetup] = useState<ReaderLanguageServerStatus | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const write = (patch: SettingsPatch, onSaved?: () => void) => {
    if (
      !canManage ||
      busy ||
      Object.keys(patch).some((id) => isManagedSettingPath(policy, "editorLanguageServers." + id))
    )
      return;
    setOperationError(null);
    setBusy(true);
    updateSettings(
      { editorLanguageServers: patch },
      {
        onFailed: () => setBusy(false),
        onSaved: () => {
          setBusy(false);
          status.refresh();
          onSaved?.();
        },
      },
    );
  };
  const changeInstallation = async (
    server: ReaderLanguageServerStatus,
    action: "install" | "remove",
  ) => {
    if (
      !canManage ||
      !canInstall ||
      busy ||
      !isPresetId(server.id) ||
      isManagedSettingPath(policy, "editorLanguageServers." + server.id)
    )
      return;
    setOperationError(null);
    setBusy(true);
    const controller = new AbortController();
    if (action === "install") setInstallAbort(controller);
    const result = await manageInstallation(
      {
        environmentId,
        input: { presetId: server.id, action },
      },
      { signal: controller.signal },
    );
    if (result._tag === "Failure" && !controller.signal.aborted) {
      setOperationError(formatEnvironmentQueryError(result.cause, m));
    } else {
      setSetup(null);
    }
    setBusy(false);
    setInstallAbort(null);
  };
  const remove = async (server: ReaderLanguageServerStatus) => {
    const confirmed = await requestConfirmDialog(
      server.kind === "custom"
        ? gt("Remove {name} from {environment}? The executable itself will not be deleted.", {
            name: server.name,
            environment: environmentLabel,
          })
        : gt(
            "Uninstall Kode's copy of {name} from {environment}? Other installations will not be affected.",
            { name: server.name, environment: environmentLabel },
          ),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    if (server.kind === "custom" && server.id) write({ [server.id]: null });
    else if (server.managed) void changeInstallation(server, "remove");
  };
  const row = (server: ReaderLanguageServerStatus) => {
    const unlocked = !policy || !isManagedSettingPath(policy, "editorLanguageServers." + server.id);
    return (
      <LanguageServerRow
        key={server.id ?? server.extensions.join(",")}
        server={server}
        npmAvailable={status.data?.npmAvailable === true}
        canManage={canManage && unlocked}
        busy={busy || status.isPending}
        onSetup={() => {
          setOperationError(null);
          setSetup(server);
        }}
        onToggle={(enabled) => {
          if (!server.id) return;
          const current = saved[server.id];
          if (server.kind === "custom" && current?.kind === "custom") {
            write({ [server.id]: { ...current, enabled } });
          } else if (server.kind === "preset" && isPresetId(server.id)) {
            write({ [server.id]: enabled ? null : { kind: "preset", enabled: false } });
          }
        }}
        onEdit={() => {
          if (server.id) setEditing(server.id);
        }}
        onRemove={() => void remove(server)}
      />
    );
  };
  const all = status.data?.servers ?? [];
  const availablePresets = all.filter(
    (server) => server.kind === "preset" && !server.available && server.enabled !== false,
  );
  const configured = all.filter((server) => !availablePresets.includes(server));
  const editingConfig = editing ? saved[editing] : undefined;

  return (
    <>
      <SettingsRow
        title={environmentLabel}
        description={gt(
          "Language servers run on the machine that holds your files. Configure each environment independently.",
        )}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {environments.length > 1 && (
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) {
                    onSelect(value);
                  }
                }}
                disabled={busy}
              >
                <SelectTrigger size="sm" className="w-auto max-w-48" aria-label={gt("Environment")}>
                  <SelectValue>{environmentLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((candidate) => (
                    <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                      {settingsScopeEnvironmentLabel(candidate, environments)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!connected || !supported || !canRead || status.isPending || busy}
              onClick={status.refresh}
            >
              <RefreshCwIcon />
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
          {!managementSupported ? (
            <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              <T>Update this host to manage language servers in the app.</T>
            </p>
          ) : !canRun ? (
            <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              <T>Additional language servers require terminal access on this environment.</T>
            </p>
          ) : !canManage ? (
            <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              <T>This connection cannot change language server settings.</T>
            </p>
          ) : null}
          {(status.error || status.data.configurationError || (!setup && operationError)) && (
            <p className="px-3 py-2 text-xs text-destructive sm:px-4" role="alert">
              {status.error ?? status.data.configurationError ?? operationError}
            </p>
          )}
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4">
            <h3 className="text-xs font-medium text-muted-foreground">
              <T>Configured servers</T>
            </h3>
            {managementSupported && (
              <Button
                variant="outline"
                size="sm"
                disabled={!canManage || busy || status.isPending}
                onClick={() => setEditing("custom-" + randomUUID())}
              >
                <PlusIcon />
                <T>Add custom server</T>
              </Button>
            )}
          </div>
          {configured.map(row)}
          {availablePresets.length > 0 && (
            <>
              <div className="px-3 pt-3 pb-2 sm:px-4">
                <h3 className="text-xs font-medium text-muted-foreground">
                  <T>Available presets</T>
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  <T>
                    Install a language server here or use an existing executable on this machine.
                  </T>
                </p>
              </div>
              {availablePresets.map(row)}
            </>
          )}
        </>
      )}
      {editing &&
        canManage &&
        !isManagedSettingPath(policy, "editorLanguageServers." + editing) && (
          <CustomLanguageServerDialog
            key={editing}
            id={editing}
            initial={editingConfig?.kind === "custom" ? editingConfig : undefined}
            saved={saved}
            busy={busy}
            environmentLabel={environmentLabel}
            onSave={(patch) => write(patch, () => setEditing(null))}
            onClose={() => setEditing(null)}
          />
        )}
      {setup && (
        <LanguageServerSetupDialog
          key={setup.id ?? setup.name}
          server={setup}
          environmentLabel={environmentLabel}
          npmAvailable={status.data?.npmAvailable === true}
          canManage={
            canManage &&
            canInstall &&
            (!policy || !isManagedSettingPath(policy, "editorLanguageServers." + setup.id))
          }
          installing={busy}
          error={operationError}
          onInstall={() => void changeInstallation(setup, "install")}
          onClose={() => {
            if (installAbort) {
              installAbort.abort();
              return;
            }
            setSetup(null);
            setOperationError(null);
          }}
        />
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
  const requestedEnvironment = useSearch({
    strict: false,
    select: (search) => search.machine,
  });
  return (
    <SettingsSection {...searchableSetting("language-servers")}>
      {environments.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>Connect an environment to discover language servers.</T>
        </p>
      ) : (
        <LanguageServerInventory
          key={requestedEnvironment ?? ""}
          environments={environments}
          requestedEnvironment={requestedEnvironment}
        />
      )}
    </SettingsSection>
  );
}
