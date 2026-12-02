import type { ConnectDirectoryView, ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { EnvironmentId } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

const { commands } = vi.hoisted(() => ({
  commands: {
    discover: vi.fn(),
    add: vi.fn(),
    select: vi.fn(),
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
  runConnectCommand: ((command: (input: unknown) => unknown, input: unknown) =>
    Promise.resolve(command(input))) as never,
}));

import { ConnectManagement } from "./ConnectManagement";

function fixtures(): ConnectInstanceView[] {
  const services = ["https://connect.example.test", "https://other.example.test"];
  return services.map((serviceId, index) => {
    const record = (id: string, label: string): ConnectDirectoryView => ({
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
    });
    return {
      id: String(index),
      name: `Service ${index}`,
      providerId: "kode-connect",
      serviceId,
      enabled: true,
      account: { subject: "fixture-owner", issuer: serviceId },
      issuer: serviceId,
      environments: [
        record("example-host", `Host ${index}`),
        record("different-host", `Other host ${index}`),
      ],
      listed: true,
      refreshing: false,
    };
  });
}

it("reviews a pasted service reference before adding it, with an optional name", async () => {
  vi.clearAllMocks();
  const origin = "https://new.example.test";
  const service = {
    discovery: { serviceId: origin, signingIdentity: { keyId: "fixture-key" } },
    version: { authentication: { issuer: origin } },
  };
  commands.discover.mockResolvedValue(service);
  await using _screen = await render(<ConnectManagement />);
  await userEvent.click(page.getByRole("button", { name: "Add Connect service" }));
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
  await userEvent.click(page.getByRole("button", { name: "Add Connect service" }));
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
