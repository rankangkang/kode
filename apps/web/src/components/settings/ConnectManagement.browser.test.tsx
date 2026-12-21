import type { ConnectDirectoryView, ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { EnvironmentId } from "@t3tools/contracts";
import { SshConnectionProfile, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import type { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import "~/index.css";

const { commands } = vi.hoisted(() => ({
  commands: {
    discover: vi.fn(),
    signInBrowserConnect: vi.fn(),
    signInConnect: vi.fn(() => Promise.resolve()),
    add: vi.fn(),
    select: vi.fn(),
    setEnabled: vi.fn(),
    rename: vi.fn(),
    refresh: vi.fn(),
    signOut: vi.fn(),
    remove: vi.fn(),
    removeSelection: vi.fn(),
  },
}));

vi.mock(import("../../connection/connect"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    connectManagement: {
      ...(await original()).connectManagement,
      instances: Atom.make<ReadonlyArray<ConnectInstanceView>>(fixtures()),
      isReady: Atom.make(true),
      managementAvailable: Atom.make(true),
      ...commands,
    } as never,
  };
});

vi.mock(import("../../cloud/kodeConnectAuth"), async (original) => ({
  ...(await original()),
  signInBrowserConnect: commands.signInBrowserConnect,
  signInConnect: commands.signInConnect,
  runConnectCommand: ((command: (input: unknown) => unknown, input: unknown) =>
    Promise.resolve(command(input))) as never,
}));

vi.mock(import("../../cloud/connectServer"), async (original) => ({
  ...(await original()),
  isConnectServerBuild: true,
}));
vi.mock("../../state/environments", { spy: true });

import { useEnvironments } from "../../state/environments";
import { connectManagement } from "../../connection/connect";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { Route } from "../../routes/connect-services";
import { HostedEmptyState } from "../HostedEmptyState";
import { SidebarConnectRecovery } from "../Sidebar";
import { DormantConnectSelectionRow } from "./ConnectionsSettings";
import { ConnectManagement } from "./ConnectManagement";

function fixtures(): ConnectInstanceView[] {
  const services = ["https://connect.example.test", "https://other.example.test"];
  return services.map((serviceId, index) => {
    const record = (
      id: string,
      label: string,
      extra?: Partial<ConnectDirectoryView>,
    ): ConnectDirectoryView => ({
      environmentId: EnvironmentId.make(id),
      label,
      endpoint: { httpBaseUrl: "https://host.example.test", wsBaseUrl: "wss://host.example.test" },
      availability: "online",
      source: {
        providerId: "kode-connect",
        instanceId: String(index),
        serviceId,
        serviceKeyId: "service-key",
        issuer: serviceId,
        subject: "fixture-owner",
        bindingId: "fixture-binding",
        hostKeyId: "fixture-host",
        proofKeyThumbprint: "fixture-proof",
      },
      ...extra,
    });
    return {
      id: String(index),
      name: `Service ${index}`,
      providerId: "kode-connect",
      serviceId,
      enabled: true,
      account: { subject: "fixture-owner", issuer: serviceId },
      issuer: serviceId,
      environments:
        index === 0
          ? [
              record("example-host", `Host ${index}`),
              record("different-host", `Other host ${index}`),
              record("local-host", "This Mac", { local: true }),
              record("legacy-host", "Legacy Host", {
                conflict: "unverified-legacy-identity",
                savedConnection: {
                  target: new SshConnectionTarget({
                    environmentId: EnvironmentId.make("legacy-host"),
                    connectionId: "ssh-fixture",
                    label: "Legacy Host",
                  }),
                  profile: Option.some(
                    new SshConnectionProfile({
                      environmentId: EnvironmentId.make("legacy-host"),
                      connectionId: "ssh-fixture",
                      label: "Legacy Host",
                      target: {
                        alias: "devcloud",
                        hostname: "vm.example.test",
                        username: "developer",
                        port: 36000,
                      },
                    }),
                  ),
                },
              }),
            ]
          : [
              record("example-host", `Host ${index}`),
              record("different-host", `Other host ${index}`),
            ],
      listed: true,
      refreshing: false,
    };
  });
}

function expiredServiceFixture(
  id = "expired",
  name = "Expired service",
  enabled = true,
): ConnectInstanceView {
  const serviceId = `https://${id}.example.test`;
  return {
    id,
    name,
    providerId: "kode-connect",
    serviceId,
    enabled,
    reauthRequired: true,
    reauthAccount: { subject: `${id}-owner`, issuer: serviceId },
    pendingSelections: [
      {
        environmentId: EnvironmentId.make(`${id}-host`),
        label: "Paused host",
        enabled: true,
        source: {
          instanceId: id,
          serviceId,
          serviceKeyId: "service-key",
          issuer: serviceId,
          subject: `${id}-owner`,
          bindingId: "binding",
          hostKeyId: "host-key",
          proofKeyThumbprint: "proof-key",
        },
      },
    ],
    environments: [],
    listed: false,
    refreshing: false,
  };
}

function setConnectState(instances: ReadonlyArray<ConnectInstanceView>, isReady = true) {
  const previousInstances = appAtomRegistry.get(connectManagement.instances);
  const previousReady = appAtomRegistry.get(connectManagement.isReady);
  appAtomRegistry.set(
    connectManagement.instances as Atom.Writable<ReadonlyArray<ConnectInstanceView>>,
    instances,
  );
  appAtomRegistry.set(connectManagement.isReady as Atom.Writable<boolean>, isReady);
  return {
    [Symbol.dispose]() {
      appAtomRegistry.set(
        connectManagement.instances as Atom.Writable<ReadonlyArray<ConnectInstanceView>>,
        previousInstances,
      );
      appAtomRegistry.set(connectManagement.isReady as Atom.Writable<boolean>, previousReady);
    },
  };
}

function connectedEnvironments(...instanceIds: string[]) {
  return instanceIds.map((instanceId) => ({
    environmentId: "example-host",
    entry: {
      target: {
        _tag: "KodeConnectConnectionTarget",
        source: { instanceId },
        environmentId: "example-host",
      },
    },
    connection: { phase: "connected" },
  }));
}

it("resumes an old conversation after manually selecting the original host", async () => {
  vi.clearAllMocks();
  using _loader = vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const catalog = vi.mocked(useEnvironments);
  using _reset = { [Symbol.dispose]: () => catalog.mockReset() };
  const connect = (...services: string[]) => {
    const environments = services.map((instanceId) => ({
      environmentId: "example-host",
      entry: {
        target: {
          _tag: "KodeConnectConnectionTarget",
          source: { instanceId },
          environmentId: "example-host",
        },
      },
      connection: { phase: "connected" },
    }));
    catalog.mockReturnValue({ environments } as unknown as ReturnType<typeof useEnvironments>);
  };
  connect();
  const Services = Route.options.component!;
  await using screen = await render(<Services />, { router: "/connect-services" });
  const router = screen.router!;
  const resumeConnect = { service: "0", host: "example-host", thread: "thread-42" };
  await act(() =>
    router.navigate({ to: "/connect-services", state: { resumeConnect }, replace: true }),
  );
  const selectHost = (name: string) =>
    userEvent.click(
      page
        .getByRole("region", { name })
        .getByRole("button", { name: "Use this connection" })
        .first(),
    );
  await selectHost("Service 1");
  connect("0");
  await screen.rerender(<Services />);
  expect(router.state.location.pathname).toBe("/connect-services");
  connect("1");
  await screen.rerender(<Services />);
  await selectHost("Service 0");
  expect(router.state.location.pathname).toBe("/connect-services");
  connect("0");
  await screen.rerender(<Services />);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/example-host/thread-42"));
});

it("returns to the workspace once the restored host connects", async () => {
  vi.clearAllMocks();
  using _loader = vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const catalog = vi.mocked(useEnvironments);
  using _reset = { [Symbol.dispose]: () => catalog.mockReset() };
  catalog.mockReturnValue({
    environments: [],
  } as unknown as ReturnType<typeof useEnvironments>);
  const Services = Route.options.component!;
  await using screen = await render(<Services />, { router: "/connect-services" });
  const router = screen.router!;
  await act(() =>
    router.navigate({
      to: "/connect-services",
      state: { resumeConnect: true },
      replace: true,
    }),
  );
  catalog.mockReturnValue({
    environments: connectedEnvironments("0"),
  } as unknown as ReturnType<typeof useEnvironments>);
  await screen.rerender(<Services />);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});

it("pauses default resume after interacting with Connect services", async () => {
  vi.clearAllMocks();
  using _loader = vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const catalog = vi.mocked(useEnvironments);
  using _reset = { [Symbol.dispose]: () => catalog.mockReset() };
  catalog.mockReturnValue({
    environments: [],
  } as unknown as ReturnType<typeof useEnvironments>);
  const Services = Route.options.component!;
  await using screen = await render(<Services />, { router: "/connect-services" });
  const router = screen.router!;
  await act(() =>
    router.navigate({
      to: "/connect-services",
      state: { resumeConnect: true },
      replace: true,
    }),
  );
  await userEvent.click(page.getByRole("button", { name: "Add private service" }));
  catalog.mockReturnValue({
    environments: connectedEnvironments("0"),
  } as unknown as ReturnType<typeof useEnvironments>);
  await screen.rerender(<Services />);
  expect(router.state.location.pathname).toBe("/connect-services");
});

it("only registers the bundled service on explicit sign-in and uses the returned instance", async () => {
  vi.clearAllMocks();
  const origin = "https://bundled.example.test";
  const service = { discovery: { serviceId: origin } };
  commands.discover.mockResolvedValue(service);
  commands.add.mockResolvedValue("new-instance");
  await using _screen = await render(
    <ConnectManagement standalone defaultService={{ origin, sameOrigin: true }} />,
  );
  await expect.element(page.getByText(origin)).toBeVisible();
  expect(commands.discover).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Sign in", exact: true }));
  expect(commands.discover).toHaveBeenCalledWith({ origin, platform: "web" });
  expect(commands.add).toHaveBeenCalledWith({
    name: "bundled.example.test",
    service,
    platform: "web",
  });
  expect(commands.signInBrowserConnect).toHaveBeenCalledWith("new-instance");
  expect(commands.select).not.toHaveBeenCalled();
});

it("reviews a pasted service reference before adding it, with an optional name", async () => {
  vi.clearAllMocks();
  const origin = "https://new.example.test";
  const service = {
    discovery: { serviceId: origin, signingIdentity: { keyId: "fixture-key" } },
    version: { authentication: { issuer: origin } },
  };
  commands.discover.mockResolvedValue(service);
  await using _screen = await render(<ConnectManagement />);
  await userEvent.click(page.getByRole("button", { name: "Add private service" }));
  const address = page.getByPlaceholder("https://connect.example.com");
  await address.fill(`${origin}/#token=secret`);
  await expect.element(page.getByRole("button", { name: "Review service" })).toBeDisabled();
  await address.fill(`${origin}/#kode-connect-service`);
  await userEvent.click(page.getByRole("button", { name: "Review service" }));
  await expect.element(page.getByText("Confirm service identity")).toBeVisible();
  expect(commands.discover).toHaveBeenCalledWith({ origin, platform: "web" });
  expect(commands.add).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Confirm and add" }));
  expect(commands.add).toHaveBeenCalledWith({ name: "new.example.test", service, platform: "web" });
});

it("a host reference only filters the signed-in directory, without connecting or adding a service", async () => {
  vi.clearAllMocks();
  await using _screen = await render(<ConnectManagement />);
  await userEvent.click(page.getByRole("button", { name: "Add private service" }));
  await page
    .getByPlaceholder("https://connect.example.com")
    .fill("https://connect.example.test/#kode-connect-environment=example-host");
  await userEvent.click(page.getByRole("button", { name: "Find host" }));
  await expect.element(page.getByText("Host 0", { exact: true })).toBeVisible();
  expect(page.getByText("Other host 0", { exact: true }).query()).toBeNull();
  expect(page.getByText("Host 1", { exact: true }).query()).toBeNull();
  expect(commands.discover).not.toHaveBeenCalled();
  expect(commands.add).not.toHaveBeenCalled();
  expect(commands.select).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Show all services" }));
  await expect.element(page.getByText("Other host 0", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Host 1", { exact: true })).toBeVisible();
});

it("cancelling the add dialog keeps the list and starts with a blank form next time", async () => {
  vi.clearAllMocks();
  await using _screen = await render(<ConnectManagement />);
  await userEvent.click(page.getByRole("button", { name: "Add private service" }));
  await page.getByPlaceholder("https://connect.example.com").fill("https://new.example.test");
  await page.getByRole("textbox", { name: "Name (optional)" }).fill("My test service");
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Add private service" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Add private service" }));
  await expect.element(page.getByPlaceholder("https://connect.example.com")).toHaveValue("");
  await expect.element(page.getByRole("textbox", { name: "Name (optional)" })).toHaveValue("");
  expect(commands.discover).not.toHaveBeenCalled();
  expect(commands.add).not.toHaveBeenCalled();
});

it("keeps secondary service actions in the menu and uses dialogs for rename and removal", async () => {
  vi.clearAllMocks();
  await using _screen = await render(<ConnectManagement />);
  const row = page.getByRole("region", { name: "Service 0", exact: true });
  const menu = row.getByRole("button", { name: "More actions for Service 0" });
  await expect.element(row.getByRole("switch", { name: "Switch off Service 0" })).toBeChecked();
  expect(page.getByText("fixture-owner", { exact: true }).query()).toBeNull();
  expect(row.getByRole("button", { name: "Remove service" }).query()).toBeNull();
  await userEvent.click(menu);
  await userEvent.click(page.getByRole("menuitem", { name: "Service details" }));
  await expect.element(page.getByRole("dialog", { name: "Service details" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Close", exact: true }).first());
  await userEvent.click(menu);
  await userEvent.click(page.getByRole("menuitem", { name: "Rename…" }));
  await expect.element(page.getByRole("dialog", { name: "Rename service" })).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill("Renamed");
  await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
  expect(commands.rename).toHaveBeenCalledWith({ id: "0", name: "Renamed" });

  await userEvent.click(menu);
  await userEvent.click(page.getByRole("menuitem", { name: "Remove service" }));
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  expect(commands.remove).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  expect(commands.remove).not.toHaveBeenCalled();

  await userEvent.click(row.getByRole("switch", { name: "Switch off Service 0" }));
  expect(commands.setEnabled).toHaveBeenCalledWith({ id: "0", enabled: false });
});

it("renders local and separately saved hosts without offering to replace their connections", async () => {
  vi.clearAllMocks();
  const onManageSavedConnection = vi.fn();
  await using _screen = await render(
    <ConnectManagement onManageSavedConnection={onManageSavedConnection} />,
  );
  const serviceRow = page.getByRole("region", { name: "Service 0", exact: true });
  await expect.element(serviceRow.getByText("This Mac", { exact: true })).toBeVisible();
  await expect.element(serviceRow.getByText("This device · Online", { exact: true })).toBeVisible();
  await expect.element(serviceRow.getByText("Legacy Host", { exact: true })).toBeVisible();
  await expect.element(serviceRow.getByText("Connect · Online", { exact: true })).toBeVisible();
  await expect
    .element(
      serviceRow.getByText("Saved on this device: SSH developer@vm.example.test", { exact: true }),
    )
    .toBeVisible();
  await userEvent.click(serviceRow.getByRole("button", { name: "Environments" }));
  expect(onManageSavedConnection).toHaveBeenCalledWith(EnvironmentId.make("legacy-host"));
  // Only the two selectable remote hosts (Host 0, Other host 0) render "Use this connection".
  await expect
    .element(serviceRow.getByRole("button", { name: "Use this connection" }))
    .toHaveLength(2);
});

it("shows expired services with their dormant hosts while keeping sign out available", async () => {
  vi.clearAllMocks();
  const expired = expiredServiceFixture();
  using _connect = setConnectState([...fixtures(), expired]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <ConnectManagement />
    </AppAtomRegistryProvider>,
  );
  const serviceRow = page.getByRole("region", { name: "Expired service", exact: true });
  await expect.element(serviceRow.getByText(/Sign in required.*expired-owner/)).toBeVisible();
  await expect
    .element(serviceRow.getByText("Reconnects after sign-in", { exact: true }))
    .toBeVisible();

  const pending = expired.pendingSelections![0]!;
  await expect.element(serviceRow.getByText("Paused host", { exact: true })).toBeVisible();
  await userEvent.click(serviceRow.getByRole("button", { name: "Sign in", exact: true }));
  expect(commands.signInConnect).toHaveBeenCalledWith(expired);

  await userEvent.click(page.getByRole("button", { name: "Remove", exact: true }));
  expect(commands.removeSelection).toHaveBeenCalledWith({
    environmentId: pending.environmentId,
    source: pending.source,
  });

  await userEvent.click(
    serviceRow.getByRole("button", { name: "More actions for Expired service" }),
  );
  await userEvent.click(page.getByRole("menuitem", { name: "Sign out" }));
  expect(commands.signOut).toHaveBeenCalledWith("expired");
});

it("shows a dormant Connect host with sign-in and removal controls", async () => {
  vi.clearAllMocks();
  const expired = expiredServiceFixture();
  const selection = expired.pendingSelections![0]!;
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DormantConnectSelectionRow instance={expired} selection={selection} />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByText("Paused host", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Sign in required · Expired service", { exact: true }))
    .toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Sign in", exact: true }));
  expect(commands.signInConnect).toHaveBeenCalledExactlyOnceWith(expired);

  await userEvent.click(page.getByRole("button", { name: "Remove", exact: true }));
  expect(commands.removeSelection).toHaveBeenCalledExactlyOnceWith({
    environmentId: selection.environmentId,
    source: selection.source,
  });
});

it("does not flash hosted onboarding while Connect state is loading", async () => {
  vi.clearAllMocks();
  using _connect = setConnectState([], false);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <HostedEmptyState />
    </AppAtomRegistryProvider>,
  );

  expect(page.getByText("No computer connected", { exact: true }).query()).toBeNull();
  expect(page.getByText("Sign in required", { exact: true }).query()).toBeNull();
});

it("asks one expired Connect service to sign in again from the hosted empty state", async () => {
  vi.clearAllMocks();
  const expired = expiredServiceFixture();
  using _connect = setConnectState([expired]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <HostedEmptyState />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByText("Sign in required", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText(/Sign in to Expired service again to reconnect Paused host\./))
    .toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Manage Connect services" }))
    .toHaveAttribute("href", "/connect-services");
  await userEvent.click(page.getByRole("button", { name: "Sign in", exact: true }));
  expect(commands.signInConnect).toHaveBeenCalledExactlyOnceWith(expired);
});

it("links hosted recovery to Connect services when multiple expired services need sign-in", async () => {
  vi.clearAllMocks();
  using _connect = setConnectState([
    expiredServiceFixture("first", "First service"),
    expiredServiceFixture("second", "Second service"),
  ]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <HostedEmptyState />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByText("First service", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Second service", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Sign in", exact: true }))
    .toHaveAttribute("href", "/connect-services");
  expect(commands.signInConnect).not.toHaveBeenCalled();
});

it("offers Connect services when a signed-in host is waiting to be selected", async () => {
  vi.clearAllMocks();
  using _connect = setConnectState(fixtures());
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <HostedEmptyState />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByText("Choose an environment", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Choose environment", exact: true }))
    .toHaveAttribute("href", "/connect-services");
});

it("shows a compact sidebar recovery notice for one expired Connect service", async () => {
  vi.clearAllMocks();
  const catalog = vi.mocked(useEnvironments);
  using _reset = { [Symbol.dispose]: () => catalog.mockReset() };
  catalog.mockReturnValue({
    environments: [{}],
  } as unknown as ReturnType<typeof useEnvironments>);
  const expired = expiredServiceFixture();
  using _connect = setConnectState([
    expired,
    expiredServiceFixture("disabled", "Disabled service", false),
  ]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SidebarConnectRecovery />
    </AppAtomRegistryProvider>,
  );

  const notice = page.getByRole("status");
  await expect.element(notice.getByText("Sign in required", { exact: true })).toBeVisible();
  await expect.element(notice.getByText("Expired service", { exact: true })).toBeVisible();
  await expect.element(notice.getByText(/Paused host/)).toBeVisible();
  expect(notice.getByText("Disabled service", { exact: true }).query()).toBeNull();

  await userEvent.click(notice.getByRole("button", { name: "Sign in", exact: true }));
  expect(commands.signInConnect).toHaveBeenCalledExactlyOnceWith(expired);
});

it("sends multiple expired Connect services from the sidebar to Connect services", async () => {
  vi.clearAllMocks();
  const catalog = vi.mocked(useEnvironments);
  using _reset = { [Symbol.dispose]: () => catalog.mockReset() };
  catalog.mockReturnValue({
    environments: [{}],
  } as unknown as ReturnType<typeof useEnvironments>);
  using _connect = setConnectState([
    expiredServiceFixture("first", "First service"),
    expiredServiceFixture("second", "Second service"),
  ]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SidebarConnectRecovery />
    </AppAtomRegistryProvider>,
  );

  const notice = page.getByRole("status");
  await expect.element(notice.getByText("Second service", { exact: true })).toBeVisible();
  await userEvent.click(notice.getByRole("button", { name: "Sign in", exact: true }));
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings/connect"));
  expect(commands.signInConnect).not.toHaveBeenCalled();
});
