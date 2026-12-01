import { useAtomValue } from "@effect/atom-react";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type EnvironmentId,
  type ProjectId,
  type T3SettingsImportCategory,
  type T3SettingsImportDesktopAppearance,
  type T3SettingsImportPreview,
  type T3SettingsImportResult,
} from "@t3tools/contracts";
import { DownloadIcon, FolderOpenIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { persistClientSettingsUpdate } from "../../hooks/useSettings";
import { setAppearanceMode, setTheme, setThemeHalf } from "../../hooks/useTheme";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironment, useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  importStoredCustomThemes,
  isKnownThemePreference,
  parseThemeHalves,
} from "../../themePalette";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";

const projectImportSelection = { directory: "~/.t3", categories: ["projects"] } as const;
const importPermissions = environmentAtomList("t3-settings-import", (id) =>
  serverEnvironment.importT3Settings.permissionAtom(id),
);
const projectImportPermissions = environmentAtomList("t3-project-import", (id) =>
  serverEnvironment.importT3Settings.permissionAtom(id, projectImportSelection),
);

function useImportEnvironments() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.t3SettingsImport === true,
  );
  const key = environmentIdsKey(supported.map(({ environmentId }) => environmentId));
  const settingsAllowed = useAtomValue(importPermissions(key));
  const projectsAllowed = useAtomValue(projectImportPermissions(key));
  return supported.map((environment, index) => {
    const primary = environment.environmentId === primaryEnvironmentId;
    const label = settingsScopeEnvironmentLabel(environment, supported);
    return {
      environmentId: environment.environmentId,
      label: primary ? gt("{environment} (primary)", { environment: label }) : label,
      primary,
      canImport: (primary ? settingsAllowed[index] : projectsAllowed[index]) === true,
      canImportProjects: projectsAllowed[index] === true,
    };
  });
}

type ImportEnvironment = ReturnType<typeof useImportEnvironments>[number];

function importDesktopAppearance(source: T3SettingsImportDesktopAppearance) {
  const result =
    source.customThemes === undefined
      ? { count: 0, skipped: 0 }
      : importStoredCustomThemes(source.customThemes);
  let { count, skipped } = result;
  if (source.theme !== undefined) {
    if (isKnownThemePreference(source.theme)) {
      if (!setTheme(source.theme)) throw new Error("Could not save theme");
      count++;
    } else skipped++;
  }
  if (source.appearance !== undefined) {
    if (!setAppearanceMode(source.appearance)) throw new Error("Could not save appearance");
    count++;
  }
  if (source.halves !== undefined) {
    const halves = parseThemeHalves(source.halves);
    for (const mode of ["light", "dark"] as const) {
      if (halves?.[mode] === undefined) continue;
      if (!setThemeHalf(mode, halves[mode])) throw new Error("Could not save theme");
      count++;
    }
  }
  return { count, skipped };
}

export function T3SettingsImportAction({ firstRun = false }: { readonly firstRun?: boolean }) {
  const gt = useGT();
  const environments = useImportEnvironments();
  const environment =
    environments.find((target) => target.primary && target.canImport) ??
    environments.find((target) => target.canImport);
  const environmentId = environment?.environmentId ?? null;
  const inspect = useAtomCommand(serverEnvironment.inspectT3Settings, { reportFailure: false });
  const [detected, setDetected] = useState<T3SettingsImportPreview | null>(null);
  const [openEnvironmentId, setOpenEnvironmentId] = useState<EnvironmentId | null>(null);
  const inspectDefault = useStableCallback(async (id: EnvironmentId, signal: AbortSignal) => {
    const result = await inspect({ environmentId: id, input: {} }, { signal });
    if (result._tag === "Success" && !signal.aborted) setDetected(result.value);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovers a read-only source on the first-run machine once its session is ready
  useEffect(() => {
    if (!firstRun || environmentId === null) return;
    const controller = new AbortController();
    void inspectDefault(environmentId, controller.signal);
    return () => controller.abort();
  }, [firstRun, environmentId, inspectDefault]);

  if (environments.length === 0 && openEnvironmentId === null) return null;
  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={environmentId === null}
      onClick={() => setOpenEnvironmentId(environmentId)}
    >
      <DownloadIcon />
      {gt("Import")}
    </Button>
  );
  return (
    <>
      {firstRun ? (
        <section className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-sm text-foreground">
              {detected === null ? gt("Import from T3 Code") : gt("T3 Code data found")}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              <T>
                Bring your existing projects and preferences to Kode. Your original app and history
                stay untouched.
              </T>
            </p>
          </div>
          {button}
        </section>
      ) : (
        <SettingsSection title={gt("Import projects and settings")}>
          <SettingsRow
            id="import-t3-code-settings"
            title={gt("Import from T3 Code")}
            description={<T>Copy projects and settings from T3 Code on a connected environment.</T>}
            control={button}
          />
        </SettingsSection>
      )}
      {openEnvironmentId !== null ? (
        <T3SettingsImportDialog
          initialEnvironmentId={openEnvironmentId}
          onClose={() => setOpenEnvironmentId(null)}
        />
      ) : null}
    </>
  );
}

/** Discover old projects once after adding a machine, without importing anything automatically. */
export function T3RemoteSettingsImportPrompt({
  environmentId,
  onDismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const canImport = useAtomValue(
    serverEnvironment.importT3Settings.permissionAtom(environmentId, projectImportSelection),
  );
  const ready =
    canImport &&
    environment?.connection.phase === "connected" &&
    environment.serverConfig?.t3SettingsImport === true;
  const inspect = useAtomCommand(serverEnvironment.inspectT3Settings, { reportFailure: false });
  const [count, setCount] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const discover = useStableCallback(async (signal: AbortSignal) => {
    const response = await inspect({ environmentId, input: { includeProjects: true } }, { signal });
    if (signal.aborted) return;
    setCount(
      response._tag === "Success"
        ? (response.value?.categories.find((category) => category.category === "projects")?.count ??
            0)
        : 0,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scan the newly connected host after its session becomes ready
  useEffect(() => {
    if (!ready || count !== null) return;
    const controller = new AbortController();
    void discover(controller.signal);
    return () => controller.abort();
  }, [ready, count, discover]);

  return (
    <>
      {ready && count !== null && count > 0 ? (
        <SettingsRow
          title={gt("T3 Code data found on {environment}", { environment: environment.label })}
          description={gt(
            "{count, plural, one {{count} project} other {{count} projects}} available to import.",
            {
              count,
            },
          )}
          control={
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                <T>Not now</T>
              </Button>
              <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                <DownloadIcon />
                <T>Import</T>
              </Button>
            </div>
          }
        />
      ) : null}
      {open ? (
        <T3SettingsImportDialog initialEnvironmentId={environmentId} onClose={onDismiss} />
      ) : null}
    </>
  );
}

function T3SettingsImportDialog({
  initialEnvironmentId,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const environments = useImportEnvironments();
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  return (
    <T3SettingsImportSession
      key={environmentId}
      environmentId={environmentId}
      environments={environments}
      onSelectEnvironment={setEnvironmentId}
      onClose={onClose}
    />
  );
}

function T3SettingsImportSession({
  environmentId,
  environments,
  onSelectEnvironment,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environments: readonly ImportEnvironment[];
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const environment = environments.find((target) => target.environmentId === environmentId);
  const canImport = environment?.canImport === true;
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const canImportProjects = environment?.canImportProjects === true;
  const inspect = useAtomCommand(serverEnvironment.inspectT3Settings, { reportFailure: false });
  const apply = useAtomCommand(serverEnvironment.importT3Settings, { reportFailure: false });
  const [directory, setDirectory] = useState("");
  const [defaultDirectory, setDefaultDirectory] = useState<string | null>(null);
  const [preview, setPreview] = useState<T3SettingsImportPreview | null>(null);
  const [desktopAppearance, setDesktopAppearance] =
    useState<T3SettingsImportDesktopAppearance | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<T3SettingsImportCategory>>(new Set());
  const [selectedProjects, setSelectedProjects] = useState<ReadonlySet<ProjectId>>(new Set());
  const [busy, setBusy] = useState<"scan" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<T3SettingsImportResult["categories"] | null>(null);
  const [appearanceReadFailed, setAppearanceReadFailed] = useState(false);
  const scanned = useRef(false);
  const activeScan = useRef<AbortController | null>(null);
  const labels: Record<T3SettingsImportCategory, string> = {
    projects: gt("Projects"),
    providers: gt("Providers and models"),
    preferences: gt("General and worktree preferences"),
    client: gt("Interface and chat preferences"),
    keybindings: gt("Keyboard shortcuts"),
    themes: gt("Appearance and themes"),
  };

  async function scan(requested?: string) {
    if (!canImport || busy === "import") return;
    activeScan.current?.abort();
    const controller = new AbortController();
    activeScan.current = controller;
    const { signal } = controller;
    setBusy("scan");
    setError(null);
    setResult(null);
    setAppearanceReadFailed(false);
    const appearancePromise =
      isPrimary &&
      (requested === undefined || requested === defaultDirectory) &&
      window.desktopBridge?.readT3CodeAppearance
        ? window.desktopBridge
            .readT3CodeAppearance()
            .then((value) => ({ value, failed: false }))
            .catch(() => ({ value: null, failed: true }))
        : Promise.resolve({ value: null, failed: false });
    const [response, localAppearance] = await Promise.all([
      inspect(
        {
          environmentId,
          input: {
            includeProjects: true,
            ...(requested === undefined ? {} : { directory: requested }),
          },
        },
        { signal },
      ),
      appearancePromise,
    ]);
    if (signal.aborted) return;
    activeScan.current = null;
    scanned.current = true;
    setBusy(null);
    const found = response._tag === "Success" ? response.value : null;
    setPreview(found);
    setDesktopAppearance(localAppearance.value);
    setAppearanceReadFailed(localAppearance.failed);
    if (found) {
      setDirectory(found.directory);
      if (requested === undefined) setDefaultDirectory(found.directory);
    }
    const available = new Set(
      found?.categories
        .filter(
          (item) =>
            item.count > 0 &&
            (isPrimary || item.category === "projects") &&
            (item.category !== "projects" || (canImportProjects && found?.projects === undefined)),
        )
        .map((item) => item.category),
    );
    setSelectedProjects(
      new Set(
        canImportProjects
          ? found?.projects
              ?.filter((project) => !project.isScratch && project.unavailableReason === undefined)
              .map((project) => project.id)
          : [],
      ),
    );
    if (localAppearance.value) available.add("themes");
    setSelected(available);
    if (response._tag === "Failure")
      setError(gt("The settings directory could not be read or is already used by Kode."));
    else if (found === null && localAppearance.value === null)
      setError(gt("No T3 Code data found. Choose a different directory."));
  }

  const scanDefault = useStableCallback(() => scan());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the selected source after the first scan, including across reconnections
  useEffect(() => {
    if (canImport && !scanned.current) void scanDefault();
  }, [scanDefault, canImport]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the outstanding RPC when the dialog unmounts
  useEffect(() => () => activeScan.current?.abort(), []);

  const categories = (Object.keys(labels) as T3SettingsImportCategory[])
    .filter(
      (category) =>
        (isPrimary || category === "projects") &&
        (category !== "projects" ||
          preview?.categories.some((entry) => entry.category === category)),
    )
    .map((category) => {
      const summary = preview?.categories.find((entry) => entry.category === category);
      return {
        category,
        count: (summary?.count ?? 0) + Number(category === "themes" && desktopAppearance !== null),
        skipped: summary?.skipped ?? 0,
      };
    });
  const projectCandidates = preview?.projects;
  const chosen = [...selected].filter(
    (category) =>
      (isPrimary || category === "projects") &&
      (category !== "projects" || (canImportProjects && projectCandidates === undefined)),
  );
  if (projectCandidates !== undefined && canImportProjects && selectedProjects.size > 0) {
    chosen.push("projects");
  }
  const nativeBackend =
    isPrimary &&
    window.desktopBridge
      ?.getLocalEnvironmentBootstraps()
      .find(({ id }) => id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.runningDistro === null;
  async function browse() {
    const path = await window.desktopBridge
      ?.pickFolder({ initialPath: directory || "~" })
      .catch(() => null);
    if (path) {
      setDirectory(path);
      await scan(path);
    }
  }

  async function runImport() {
    if (!canImport || busy !== null) return;
    setBusy("import");
    setError(null);
    const serverCategories = chosen.filter(
      (category) =>
        (isPrimary || category === "projects") &&
        preview?.categories.some((entry) => entry.category === category && entry.count > 0),
    );
    const response =
      preview && serverCategories.length > 0
        ? await apply({
            environmentId,
            input: {
              directory: preview.directory,
              categories: serverCategories,
              ...(projectCandidates !== undefined && serverCategories.includes("projects")
                ? { projectIds: [...selectedProjects] }
                : {}),
            },
          })
        : null;
    if (response?._tag === "Failure") {
      setError(gt("Import failed. Check the source and try again."));
      setBusy(null);
      return;
    }
    const imported = response?._tag === "Success" ? response.value : null;
    const results = (imported?.categories ?? []).map((entry) => ({ ...entry }));
    if (isPrimary && imported && Object.keys(imported.clientSettings).length > 0) {
      const saved = await persistClientSettingsUpdate((current) => ({
        ...current,
        ...imported.clientSettings,
      }))
        .then(() => true)
        .catch(() => false);
      if (!saved) {
        const client = results.find(({ category }) => category === "client");
        if (client) {
          client.failed = true;
          client.count = 0;
        }
      }
    }
    if (isPrimary && chosen.includes("themes") && desktopAppearance) {
      const local = await Promise.resolve()
        .then(() => importDesktopAppearance(desktopAppearance))
        .then((value) => ({ ...value, failed: false }))
        .catch(() => ({ count: 0, skipped: 0, failed: true }));
      const themes = results.find(({ category }) => category === "themes");
      if (themes) {
        themes.count += local.count;
        themes.skipped += local.skipped;
        themes.failed = themes.failed || local.failed;
      } else results.push({ category: "themes", ...local });
    }
    setResult(results);
    setBusy(null);
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && busy !== "import") onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl" showCloseButton={busy !== "import"}>
        <DialogHeader>
          <DialogTitle>{gt("Import from T3 Code")}</DialogTitle>
          <DialogDescription>
            {isPrimary ? (
              <T>
                Choose what to copy into Kode. Existing projects are kept, while selected settings
                may be replaced.
              </T>
            ) : (
              <T>
                Import projects into the selected environment without changing this app's settings.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="t3-import-environment" className="text-sm font-medium">
                <T>Environment</T>
              </label>
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) onSelectEnvironment(value);
                }}
                disabled={busy === "import"}
              >
                <SelectTrigger id="t3-import-environment">
                  <SelectValue>{environment?.label ?? gt("Unavailable environment")}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {environments.map((target) => (
                    <SelectItem
                      key={target.environmentId}
                      value={target.environmentId}
                      disabled={!target.canImport}
                    >
                      {target.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {!canImport ? (
                <p role="status" className="text-xs text-muted-foreground">
                  <T>Choose a connected environment with permission to import.</T>
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <label htmlFor="t3-settings-source" className="text-sm font-medium">
                <T>Source directory</T>
              </label>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    id="t3-settings-source"
                    placeholder="~/.t3"
                    value={directory}
                    disabled={busy !== null || !canImport}
                    onChange={(event) => {
                      setDirectory(event.target.value);
                      setPreview(null);
                      setDesktopAppearance(null);
                      setSelected(new Set());
                      setSelectedProjects(new Set());
                      setError(null);
                      setResult(null);
                    }}
                  />
                </div>
                {nativeBackend ? (
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label={gt("Choose source directory")}
                    disabled={busy !== null || !canImport}
                    onClick={() => void browse()}
                  >
                    <FolderOpenIcon />
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  disabled={busy !== null || !canImport}
                  onClick={() => void scan(directory.trim() || undefined)}
                >
                  {busy === "scan" ? gt("Scanning…") : gt("Scan")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {isPrimary ? (
                  <T>Use the T3 Code home directory or its userdata folder.</T>
                ) : (
                  <T>
                    Enter a T3 Code home directory or userdata folder on the selected environment.
                  </T>
                )}
              </p>
            </div>
            {error ? (
              <p role="status" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {appearanceReadFailed ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Desktop themes could not be read. Close T3 Code and scan again to include them.
                </T>
              </p>
            ) : null}
            {preview !== null || desktopAppearance !== null ? (
              <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                {categories.map(({ category, count, skipped }) => {
                  const projectList = category === "projects" ? projectCandidates : undefined;
                  const availableProjects = projectList?.filter(
                    ({ unavailableReason }) => unavailableReason === undefined,
                  );
                  const selectedCount =
                    projectList === undefined || !canImportProjects ? 0 : selectedProjects.size;
                  return (
                    <div key={category}>
                      <label className="flex items-center gap-3 px-3 py-3">
                        <Checkbox
                          aria-label={labels[category]}
                          checked={
                            projectList === undefined || result !== null
                              ? chosen.includes(category)
                              : canImportProjects &&
                                (availableProjects?.length ?? 0) > 0 &&
                                selectedCount === availableProjects?.length
                          }
                          indeterminate={
                            result === null &&
                            projectList !== undefined &&
                            canImportProjects &&
                            selectedCount > 0 &&
                            selectedCount < (availableProjects?.length ?? 0)
                          }
                          disabled={
                            busy !== null ||
                            count === 0 ||
                            result !== null ||
                            (category === "projects" && !canImportProjects)
                          }
                          onCheckedChange={(checked) => {
                            if (projectList !== undefined) {
                              setSelectedProjects(
                                new Set(checked ? availableProjects?.map(({ id }) => id) : []),
                              );
                              return;
                            }
                            setSelected((current) => {
                              const next = new Set(current);
                              if (checked) next.add(category);
                              else next.delete(category);
                              return next;
                            });
                          }}
                        />
                        <span className="min-w-0 flex-1 text-sm font-medium">
                          {labels[category]}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {result
                            ? (() => {
                                const row = result.find((entry) => entry.category === category);
                                return row
                                  ? [
                                      ...(row.count > 0 || !row.failed
                                        ? [gt("{count} imported", { count: row.count })]
                                        : []),
                                      ...(row.skipped > 0
                                        ? [gt("{count} skipped", { count: row.skipped })]
                                        : []),
                                      ...(row.failed ? [gt("Could not import")] : []),
                                    ].join(" · ")
                                  : gt("Not selected");
                              })()
                            : projectList !== undefined
                              ? [
                                  gt("{count} available", { count }),
                                  ...(selectedCount !== count
                                    ? [gt("{count} selected", { count: selectedCount })]
                                    : []),
                                ].join(" · ")
                              : count > 0
                                ? gt("{count} found", { count })
                                : skipped > 0
                                  ? gt("Not compatible")
                                  : gt("Not found")}
                        </span>
                      </label>
                      {projectList !== undefined && projectList.length > 0 && result === null ? (
                        <div className="divide-y divide-border/40 border-t border-border/60 bg-muted/20">
                          {[...projectList]
                            .sort((left, right) => Number(right.isScratch) - Number(left.isScratch))
                            .map((project) => {
                              const title = project.isScratch ? gt("No project") : project.title;
                              const unavailable = project.unavailableReason;
                              const unavailableLabel =
                                unavailable === "already-added"
                                  ? gt("Already added")
                                  : unavailable === "folder-unavailable"
                                    ? gt("Folder not available on this environment")
                                    : unavailable === "scratch-unavailable"
                                      ? gt("No project is unavailable on this environment")
                                      : null;
                              return (
                                <label
                                  key={project.id}
                                  className="flex items-center gap-3 py-2 pl-9 pr-3"
                                >
                                  <Checkbox
                                    aria-label={title}
                                    checked={
                                      canImportProjects &&
                                      unavailable === undefined &&
                                      selectedProjects.has(project.id)
                                    }
                                    disabled={
                                      busy !== null ||
                                      !canImportProjects ||
                                      unavailable !== undefined
                                    }
                                    onCheckedChange={(checked) =>
                                      setSelectedProjects((current) => {
                                        const next = new Set(current);
                                        if (checked) next.add(project.id);
                                        else next.delete(project.id);
                                        return next;
                                      })
                                    }
                                  />
                                  <span className="min-w-0 flex-1">
                                    <span className="block wrap-anywhere text-sm">{title}</span>
                                    <span className="block wrap-anywhere text-xs text-muted-foreground">
                                      {project.isScratch
                                        ? gt(
                                            "Use Kode's own workspace; files and chats are not copied.",
                                          )
                                        : project.workspaceRoot}
                                    </span>
                                    {unavailableLabel !== null ? (
                                      <span className="block text-xs text-muted-foreground">
                                        {unavailableLabel}
                                      </span>
                                    ) : null}
                                  </span>
                                </label>
                              );
                            })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {result ? (
              <p role="status" className="text-sm font-medium">
                {result.some(({ failed, skipped }) => failed || skipped > 0)
                  ? gt("Import finished with some items skipped.")
                  : gt("Import completed successfully.")}
              </p>
            ) : null}
            <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
              <p>
                <T>
                  Projects use their existing folders. Already added projects and missing folders
                  are skipped.
                </T>
              </p>
              <p>
                <T>
                  Project-specific settings, saved API keys, account authorizations, and
                  conversation history are not copied. Existing CLI sign-ins can still be used.
                </T>
              </p>
              {preview?.hasHistory ? (
                <p>
                  <T>
                    Existing conversations remain in T3 Code. To access them from Kode, connect your
                    existing T3 Code environment in Settings.
                  </T>
                </p>
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy === "import"} onClick={onClose}>
            {result ? gt("Done") : gt("Cancel")}
          </Button>
          {result === null ? (
            <Button
              disabled={busy !== null || chosen.length === 0 || !canImport}
              onClick={() => void runImport()}
            >
              {busy === "import" ? gt("Importing…") : gt("Import selected items")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
