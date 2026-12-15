import type { ConnectDirectoryView, ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { EnvironmentId } from "@t3tools/contracts";
import { SshConnectionProfile, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import "~/index.css";

const { commands } = vi.hoisted(() => ({
  commands: {
    discover: vi.fn(),
    signInBrowserConnect: vi.fn(),
    add: vi.fn(),
    select: vi.fn(),
    setEnabled: vi.fn(),
    rename: vi.fn(),
    refresh: vi.fn(),
    signOut: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock(import("../../connection/connect"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    connectManagement: {
      ...(await original()).connectManagement,
      instances: Atom.make<ReadonlyArray<ConnectInstanceView>>(fixtures()),
      managementAvailable: Atom.make(true),
      ...commands,
    } as never,
  };
});

vi.mock(import("../../cloud/kodeConnectAuth"), async (original) => ({
  ...(await original()),
  signInBrowserConnect: commands.signInBrowserConnect,
  runConnectCommand: ((command: (input: unknown) => unknown, input: unknown) =>
    Promise.resolve(command(input))) as never,
}));

vi.mock(import("../../cloud/connectServer"), async (original) => ({
  ...(await original()),
  isConnectServerBuild: true,
}));
vi.mock("../../state/environments", { spy: true });

import { useEnvironments } from "../../state/environments";
import { Route } from "../../routes/connect-services";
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
