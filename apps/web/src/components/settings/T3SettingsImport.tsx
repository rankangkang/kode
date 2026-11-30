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
import { T, Var, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { persistClientSettingsUpdate } from "../../hooks/useSettings";
import { setAppearanceMode, setTheme, setThemeHalf } from "../../hooks/useTheme";
import { usePrimaryEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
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
import { SettingsRow, SettingsSection } from "./settingsLayout";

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
  const environmentId = usePrimaryEnvironmentId();
  const environment = usePrimaryEnvironment();
  const canImport = useAtomValue(serverEnvironment.importT3Settings.permissionAtom(environmentId));
  const supported = environment?.serverConfig?.t3SettingsImport === true;
  const inspect = useAtomCommand(serverEnvironment.inspectT3Settings, { reportFailure: false });
  const [detected, setDetected] = useState<T3SettingsImportPreview | null>(null);
  const [open, setOpen] = useState(false);
  const inspectDefault = useStableCallback(async (id: EnvironmentId, signal: AbortSignal) => {
    const result = await inspect({ environmentId: id, input: {} }, { signal });
    if (result._tag === "Success" && !signal.aborted) setDetected(result.value);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovers a read-only source on the first-run machine once its session is ready
  useEffect(() => {
    if (!firstRun || !supported || !canImport || environmentId === null) return;
    const controller = new AbortController();
    void inspectDefault(environmentId, controller.signal);
    return () => controller.abort();
  }, [firstRun, supported, canImport, environmentId, inspectDefault]);

  if (!supported || environmentId === null) return null;
  const button = (
    <Button variant="outline" size="sm" disabled={!canImport} onClick={() => setOpen(true)}>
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
            description={
              <T>
                Copy projects and settings from a T3 Code data directory on{" "}
                <Var>{environment?.label ?? gt("this computer")}</Var>.
              </T>
            }
            control={button}
          />
        </SettingsSection>
      )}
      {open ? (
        <T3SettingsImportDialog
          environmentId={environmentId}
          canImport={canImport}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function T3SettingsImportDialog({
  environmentId,
  canImport,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly canImport: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inspect = useAtomCommand(serverEnvironment.inspectT3Settings, { reportFailure: false });
  const apply = useAtomCommand(serverEnvironment.importT3Settings, { reportFailure: false });
  const [directory, setDirectory] = useState("");
  const [defaultDirectory, setDefaultDirectory] = useState<string | null>(null);
  const [preview, setPreview] = useState<T3SettingsImportPreview | null>(null);
  const [desktopAppearance, setDesktopAppearance] =
    useState<T3SettingsImportDesktopAppearance | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<T3SettingsImportCategory>>(new Set());
  const [selectedProjects, setSelectedProjects] = useState<ReadonlySet<ProjectId>>(new Set());
  const [busy, setBusy] = useState<"scan" | "import" | null>("scan");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<T3SettingsImportResult["categories"] | null>(null);
  const [appearanceReadFailed, setAppearanceReadFailed] = useState(false);
  const canImportProjects = useAtomValue(
    serverEnvironment.importT3Settings.permissionAtom(environmentId, {
      directory: "~/.t3",
      categories: ["projects"],
    }),
  );
  const labels: Record<T3SettingsImportCategory, string> = {
    projects: gt("Projects"),
    providers: gt("Providers and models"),
    preferences: gt("General and worktree preferences"),
    client: gt("Interface and chat preferences"),
    keybindings: gt("Keyboard shortcuts"),
    themes: gt("Appearance and themes"),
  };

  async function scan(requested?: string, signal?: AbortSignal) {
    setBusy("scan");
    setError(null);
    setResult(null);
    setAppearanceReadFailed(false);
    const appearancePromise =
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
        signal === undefined ? {} : { signal },
      ),
      appearancePromise,
    ]);
    if (signal?.aborted) return;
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
            (item.category !== "projects" || (canImportProjects && found?.projects === undefined)),
        )
        .map((item) => item.category),
    );
    setSelectedProjects(
      new Set(
        canImportProjects
          ? found?.projects?.filter((project) => !project.isScratch).map((project) => project.id)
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

  const scanDefault = useStableCallback((signal: AbortSignal) => scan(undefined, signal));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the source preview once when the import dialog opens
  useEffect(() => {
    const controller = new AbortController();
    void scanDefault(controller.signal);
    return () => controller.abort();
  }, [scanDefault]);

  const categories = (Object.keys(labels) as T3SettingsImportCategory[])
    .filter(
      (category) =>
        category !== "projects" || preview?.categories.some((entry) => entry.category === category),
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
    (category) => category !== "projects" || (canImportProjects && projectCandidates === undefined),
  );
  if (projectCandidates !== undefined && canImportProjects && selectedProjects.size > 0) {
    chosen.push("projects");
  }
  const nativeBackend =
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
    setBusy("import");
    setError(null);
    const serverCategories = chosen.filter((category) =>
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
    if (imported && Object.keys(imported.clientSettings).length > 0) {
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
    if (chosen.includes("themes") && desktopAppearance) {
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
      <DialogPopup showCloseButton={busy !== "import"}>
        <DialogHeader>
          <DialogTitle>{gt("Import from T3 Code")}</DialogTitle>
          <DialogDescription>
            <T>
              Choose what to copy into Kode. Existing projects are kept, while selected settings may
              be replaced.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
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
                    disabled={busy !== null}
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
                    disabled={busy !== null}
                    onClick={() => void browse()}
                  >
                    <FolderOpenIcon />
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void scan(directory.trim() || undefined)}
                >
                  {busy === "scan" ? gt("Scanning…") : gt("Scan")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>Use the T3 Code home directory or its userdata folder.</T>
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
                                projectList.length > 0 &&
                                selectedCount === projectList.length
                          }
                          indeterminate={
                            result === null &&
                            projectList !== undefined &&
                            canImportProjects &&
                            selectedCount > 0 &&
                            selectedCount < projectList.length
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
                                new Set(checked ? projectList.map(({ id }) => id) : []),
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
                            : count > 0
                              ? projectList !== undefined && selectedCount !== count
                                ? [
                                    gt("{count} found", { count }),
                                    gt("{count} selected", { count: selectedCount }),
                                  ].join(" · ")
                                : gt("{count} found", { count })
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
                              return (
                                <label
                                  key={project.id}
                                  className="flex items-center gap-3 py-2 pl-9 pr-3"
                                >
                                  <Checkbox
                                    aria-label={title}
                                    checked={canImportProjects && selectedProjects.has(project.id)}
                                    disabled={busy !== null || !canImportProjects}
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
