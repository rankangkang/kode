import "~/index.css";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  T3SettingsImportPreview,
  T3SettingsImportResult,
} from "@t3tools/contracts/settingsImport";
import { EnvironmentId as EnvironmentIdValue, ProjectId } from "@t3tools/contracts/baseSchemas";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
  apply: vi.fn(),
  persist: vi.fn(),
  readAppearance: vi.fn(),
  primary: "local" as string | null,
  environments: [] as Array<{
    environmentId: string;
    label: string;
    displayUrl: string | null;
    connection: { phase: string };
    serverConfig: { t3SettingsImport: boolean };
  }>,
  denied: new Set<string>(),
  listeners: new Set<() => void>(),
}));

vi.mock(import("../../state/environments"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  };
  const useMockEnvironments = () => useSyncExternalStore(subscribe, () => mocks.environments);
  return {
    ...(await original()),
    useEnvironments: (() => ({ environments: useMockEnvironments() })) as never,
    usePrimaryEnvironmentId: (() => mocks.primary) as never,
    useEnvironment: ((id: string) =>
      useMockEnvironments().find((env) => env.environmentId === id) ?? null) as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const permissions = Atom.family((id: string) => Atom.make(!mocks.denied.has(id)));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      inspectT3Settings: mocks.inspect,
      importT3Settings: Object.assign(mocks.apply, {
        permissionAtom: (id: string) => permissions(id),
      }),
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  persistClientSettingsUpdate: mocks.persist as never,
}));

import { T3RemoteSettingsImportPrompt, T3ImportSettingsPage } from "./T3SettingsImport";

const LOCAL = EnvironmentIdValue.make("local");
const REMOTE = EnvironmentIdValue.make("remote");
const SHARED_PROJECT_ID = ProjectId.make("same-project-id");
const SCRATCH = ProjectId.make("scratch");

function preview(id: EnvironmentId): T3SettingsImportPreview {
  const local = id === LOCAL;
  return {
    directory: local ? "/local/.t3/userdata" : "/remote/.t3/userdata",
    hasHistory: true,
    projects: [
      {
        id: SHARED_PROJECT_ID,
        title: local ? "Local project" : "Remote project",
        workspaceRoot: local ? "/local/repo" : "/remote/repo",
        isScratch: false,
      },
      {
        id: SCRATCH,
        title: "No project",
        workspaceRoot: local ? "/local/.t3/scratch" : "/remote/.t3/scratch",
        isScratch: true,
      },
    ],
    categories: [
      { category: "projects", count: 2, skipped: 0 },
      { category: "client", count: 1, skipped: 0 },
      { category: "providers", count: 1, skipped: 0 },
      { category: "themes", count: 1, skipped: 0 },
    ],
  };
}

function setup() {
  mocks.primary = LOCAL;
  mocks.environments = [LOCAL, REMOTE].map((environmentId) => ({
    environmentId,
    label: environmentId === LOCAL ? "Local machine" : "devcloud",
    displayUrl: null,
    connection: { phase: "connected" },
    serverConfig: { t3SettingsImport: true },
  }));
  mocks.denied.clear();
  mocks.inspect
    .mockReset()
    .mockImplementation(async ({ environmentId }: { environmentId: EnvironmentId }) =>
      AsyncResult.success(preview(environmentId)),
    );
  mocks.apply.mockReset().mockResolvedValue(
    AsyncResult.success({
      categories: [{ category: "projects", count: 1, skipped: 0, failed: false }],
      clientSettings: { language: "zh-CN" },
    }),
  );
  mocks.persist.mockReset().mockResolvedValue(undefined);
  mocks.readAppearance.mockReset().mockResolvedValue({ appearance: "dark" });
  return stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [
      { id: PRIMARY_LOCAL_ENVIRONMENT_ID, runningDistro: null },
    ],
    readT3CodeAppearance: mocks.readAppearance,
    pickFolder: vi.fn(),
  });
}

function dialog() {
  return page.getByRole("dialog", { name: "Import from T3 Code" });
}

function importPage() {
  return page.getByRole("region", { name: "Import from T3 Code" });
}

async function selectRemote() {
  await userEvent.click(importPage().getByRole("combobox", { name: "Environment" }));
  await userEvent.click(page.getByRole("option", { name: "devcloud" }));
}

describe("T3 settings import environments", () => {
  it("scans and imports the selected remote projects without applying local preferences", async () => {
    using _bridge = setup();
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3ImportSettingsPage />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(importPage().getByRole("checkbox", { name: "Local project" }))
      .toBeChecked();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Interface and chat preferences" }))
      .toBeChecked();
    await expect
      .element(importPage().getByRole("button", { name: "Choose source directory" }))
      .toBeVisible();
    await userEvent.click(importPage().getByRole("checkbox", { name: "Local project" }));
    await selectRemote();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    await expect
      .element(importPage().getByRole("checkbox", { name: "No project" }))
      .not.toBeChecked();
    await expect
      .element(importPage().getByRole("textbox", { name: "Source directory" }))
      .toHaveValue("/remote/.t3/userdata");
    await expect
      .element(importPage().getByRole("checkbox", { name: "Interface and chat preferences" }))
      .not.toBeInTheDocument();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Providers and models" }))
      .not.toBeInTheDocument();
    await expect
      .element(importPage().getByRole("button", { name: "Choose source directory" }))
      .not.toBeInTheDocument();
    expect(mocks.readAppearance).toHaveBeenCalledTimes(1);
    await userEvent.click(importPage().getByRole("checkbox", { name: "Remote project" }));
    await userEvent.click(importPage().getByRole("checkbox", { name: "No project" }));
    await userEvent.click(importPage().getByRole("button", { name: "Import selected items" }));
    await expect.element(importPage().getByText("1 imported")).toBeVisible();
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith({
      environmentId: REMOTE,
      input: { directory: "/remote/.t3/userdata", categories: ["projects"], projectIds: [SCRATCH] },
    });
    await expect
      .element(importPage().getByRole("link", { name: "Import agent sessions" }))
      .toHaveAttribute("href", `/welcome#projects:${REMOTE}`);
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it("discards an in-flight preview when switching machines", async () => {
    using _bridge = setup();
    const pending =
      Promise.withResolvers<ReturnType<typeof AsyncResult.success<T3SettingsImportPreview>>>();
    mocks.inspect.mockImplementation(({ environmentId }: { environmentId: EnvironmentId }) =>
      environmentId === LOCAL
        ? pending.promise
        : Promise.resolve(AsyncResult.success(preview(REMOTE))),
    );
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3ImportSettingsPage />
      </AppAtomRegistryProvider>,
    );
    await expect.element(importPage().getByRole("button", { name: "Scanning…" })).toBeVisible();
    await selectRemote();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    await act(() => pending.resolve(AsyncResult.success(preview(LOCAL))));
    await expect
      .element(importPage().getByRole("checkbox", { name: "Local project" }))
      .not.toBeInTheDocument();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    expect(mocks.inspect.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it("preserves the selected source and keeps an import busy through reconnects", async () => {
    using _bridge = setup();
    const backup = "/remote/backup/userdata";
    mocks.inspect.mockImplementation(
      async ({
        environmentId,
        input,
      }: {
        environmentId: EnvironmentId;
        input: { directory?: string };
      }) =>
        AsyncResult.success({
          ...preview(environmentId),
          ...(input.directory === undefined ? {} : { directory: input.directory }),
        }),
    );
    const ui = () => (
      <AppAtomRegistryProvider>
        <T3ImportSettingsPage />
      </AppAtomRegistryProvider>
    );
    await using _screen = await render(ui());
    await selectRemote();
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    const source = importPage().getByRole("textbox", { name: "Source directory" });
    await userEvent.clear(source);
    await userEvent.type(source, backup);
    await userEvent.click(importPage().getByRole("button", { name: "Scan", exact: true }));
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    await userEvent.click(importPage().getByRole("checkbox", { name: "Remote project" }));
    await userEvent.click(importPage().getByRole("checkbox", { name: "No project" }));
    const scans = mocks.inspect.mock.calls.length;
    const setPhase = (phase: string) =>
      act(() => {
        mocks.environments = mocks.environments.map((environment) =>
          environment.environmentId === REMOTE
            ? { ...environment, connection: { phase } }
            : environment,
        );
        for (const listener of mocks.listeners) listener();
      });
    const reconnect = async () => {
      await setPhase("disconnected");
      await expect.element(source).toBeDisabled();
      await setPhase("connected");
    };
    await reconnect();
    await expect.element(source).toHaveValue(backup);
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .not.toBeChecked();
    await expect.element(importPage().getByRole("checkbox", { name: "No project" })).toBeChecked();
    expect(mocks.inspect).toHaveBeenCalledTimes(scans);

    const pending =
      Promise.withResolvers<ReturnType<typeof AsyncResult.success<T3SettingsImportResult>>>();
    mocks.apply.mockReturnValue(pending.promise);
    await userEvent.click(importPage().getByRole("button", { name: "Import selected items" }));
    await reconnect();
    await expect
      .element(importPage().getByRole("combobox", { name: "Environment" }))
      .toBeDisabled();
    expect(mocks.inspect).toHaveBeenCalledTimes(scans);
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith({
      environmentId: REMOTE,
      input: { directory: backup, categories: ["projects"], projectIds: [SCRATCH] },
    });
    await act(() =>
      pending.resolve(
        AsyncResult.success({
          categories: [{ category: "projects", count: 1, skipped: 0, failed: false }],
          clientSettings: {},
        }),
      ),
    );
    await expect.element(importPage().getByText("1 imported")).toBeVisible();
  });

  it("does not select unavailable projects when selecting the whole category", async () => {
    using _bridge = setup();
    mocks.inspect.mockImplementation(async ({ environmentId }: { environmentId: EnvironmentId }) =>
      AsyncResult.success({
        ...preview(environmentId),
        projects: [
          ...preview(environmentId).projects!,
          {
            id: ProjectId.make("missing"),
            title: "Missing project",
            workspaceRoot: "/missing",
            isScratch: false,
            unavailableReason: "folder-unavailable",
          },
        ],
        categories: [{ category: "projects", count: 2, skipped: 1 }],
      }),
    );
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3RemoteSettingsImportPrompt environmentId={REMOTE} onDismiss={() => {}} />
      </AppAtomRegistryProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Import", exact: true }));
    await expect
      .element(dialog().getByRole("checkbox", { name: "Missing project" }))
      .toBeDisabled();
    await expect
      .element(dialog().getByRole("checkbox", { name: "Missing project" }))
      .not.toBeChecked();
    await userEvent.click(dialog().getByRole("checkbox", { name: "Projects", exact: true }));
    await userEvent.click(dialog().getByRole("button", { name: "Import selected items" }));
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith({
      environmentId: REMOTE,
      input: {
        directory: "/remote/.t3/userdata",
        categories: ["projects"],
        projectIds: [SHARED_PROJECT_ID, SCRATCH],
      },
    });
  });

  it("offers detected projects on a newly connected environment and waits for user selection", async () => {
    using _bridge = setup();
    const onDismiss = vi.fn();
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3RemoteSettingsImportPrompt environmentId={REMOTE} onDismiss={onDismiss} />
      </AppAtomRegistryProvider>,
    );
    await expect.element(page.getByText("T3 Code data found on devcloud")).toBeVisible();
    expect(mocks.apply).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Import", exact: true }));
    await expect.element(dialog().getByRole("checkbox", { name: "Remote project" })).toBeChecked();
    expect(mocks.inspect.mock.calls.every(([request]) => request.environmentId === REMOTE)).toBe(
      true,
    );
    expect(mocks.readAppearance).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("supports a client with only remote environments", async () => {
    using _bridge = setup();
    mocks.primary = null;
    mocks.environments = mocks.environments.filter(
      (environment) => environment.environmentId === REMOTE,
    );
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3ImportSettingsPage />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(importPage().getByRole("checkbox", { name: "Remote project" }))
      .toBeChecked();
    expect(mocks.readAppearance).not.toHaveBeenCalled();
  });

  it("does not let a client import from a machine without import permission", async () => {
    using _bridge = setup();
    const deniedId = "denied-remote";
    mocks.denied.add(deniedId);
    mocks.environments.push({
      environmentId: deniedId,
      label: "Restricted machine",
      displayUrl: null,
      connection: { phase: "connected" },
      serverConfig: { t3SettingsImport: true },
    });
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <T3ImportSettingsPage />
      </AppAtomRegistryProvider>,
    );
    await userEvent.click(importPage().getByRole("combobox", { name: "Environment" }));
    await expect
      .element(page.getByRole("option", { name: "Restricted machine" }))
      .toHaveAttribute("aria-disabled", "true");
    expect(mocks.inspect.mock.calls.every(([request]) => request.environmentId !== deniedId)).toBe(
      true,
    );
  });
});
