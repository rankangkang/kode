import "~/index.css";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReaderLanguageServers } from "@t3tools/contracts/editorWorkspace";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import type { EnvironmentPresentation } from "~/state/environments";

const decodeConfig = Schema.decodeSync(ServerConfig);
function environment(label: string, managedPolicy?: ManagedPolicySummary): EnvironmentPresentation {
  const environmentId = EnvironmentId.make(label.toLowerCase());
  const port = label === "Local" ? 12345 : 12346;
  const httpBaseUrl = `http://localhost:${port}`;
  const serverConfig = decodeConfig({
    environment: {
      environmentId,
      label,
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: { editorLanguageServers: true, editorLanguageServerManagement: true },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    cwd: "/workspace",
    keybindingsConfigPath: "/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {},
    ...(managedPolicy ? { managedPolicy } : {}),
  });
  return {
    environmentId,
    label,
    displayUrl: httpBaseUrl,
    relayManaged: false,
    pinned: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl: `ws://localhost:${port}/ws`,
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig,
  };
}
const local = environment("Local");
const remote = environment("Remote");
const statusAtom = Atom.make(
  AsyncResult.success({
    servers: [
      {
        id: "python",
        kind: "preset",
        name: "Python",
        extensions: [".py"],
        source: "path",
        available: true,
        enabled: true,
        managed: true,
      },
      {
        id: "php",
        kind: "preset",
        name: "PHP",
        extensions: [".php"],
        source: "path",
        available: true,
        enabled: true,
        managed: true,
      },
    ],
    npmAvailable: true,
  } satisfies ReaderLanguageServers),
);
const allowedAtom = Atom.make(true);

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      readerLanguageServers: () => statusAtom,
      manageReaderLanguageServerInstallation: { permissionAtom: () => allowedAtom },
    } as unknown as typeof actual.serverEnvironment,
  };
});
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([local.environmentId, remote.environmentId]),
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: [local, remote],
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => local.environmentId,
  usePrimaryEnvironment: () => local,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: () =>
    new Map([
      [local.environmentId, local.serverConfig!],
      [remote.environmentId, remote.serverConfig!],
    ]),
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettingsAvailable: () => true,
  useUpdateEnvironmentSettings: () => () => undefined,
}));

import { LanguageServersSettings } from "./LanguageServersSettings";

function panel(environments: readonly EnvironmentPresentation[]) {
  return (
    <AppAtomRegistryProvider>
      <LanguageServersSettings environments={environments} />
    </AppAtomRegistryProvider>
  );
}

it("discards the previous machine's custom-server dialog when that machine disappears", async () => {
  await using screen = await render(panel([local, { ...remote, label: local.label }]));
  await userEvent.click(screen.getByRole("combobox", { name: "Environment" }));
  await expect.element(page.getByRole("option", { name: "Local · localhost:12345" })).toBeVisible();
  await userEvent.click(page.getByRole("option", { name: "Local · localhost:12346" }));
  const add = screen.getByRole("button", { name: "Add custom server" });
  await userEvent.click(add);
  const dialog = page.getByRole("dialog", { name: "Add language server" });
  await expect
    .element(
      dialog.getByText("Run a stdio language server on Local · localhost:12346.", { exact: false }),
    )
    .toBeVisible();
  await userEvent.fill(dialog.getByRole("textbox", { name: "Display name" }), "Remote draft");

  await screen.rerender(panel([local]));
  await expect.element(dialog).not.toBeInTheDocument();
  await userEvent.click(add);
  await expect
    .element(dialog.getByText("Run a stdio language server on Local.", { exact: false }))
    .toBeVisible();
  await expect.element(dialog.getByRole("textbox", { name: "Display name" })).toHaveValue("");
});

it("keeps other language servers editable when policy locks just one preset", async () => {
  await using screen = await render(
    panel([
      environment("Local", {
        organization: "Example",
        lockedSettings: ["editorLanguageServers.python"],
      }),
    ]),
  );
  await expect.element(screen.getByRole("switch", { name: "Enable Python" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Manage Python" })).toBeDisabled();
  await expect.element(screen.getByRole("switch", { name: "Enable PHP" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Manage PHP" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Add custom server" })).toBeEnabled();
});
