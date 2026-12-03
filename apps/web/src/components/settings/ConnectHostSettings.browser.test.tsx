import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";

const { commands } = vi.hoisted(() => ({
  commands: { link: vi.fn(), unlink: vi.fn() },
}));

const environmentId = EnvironmentId.make("fixture-host");

function fixtures(): ConnectInstanceView[] {
  const instance = (
    name: string,
    scopes: string[],
    hostTunnelUrl?: string,
  ): ConnectInstanceView => ({
    id: name,
    name,
    providerId: "kode-connect",
    serviceId: "https://connect.example.test",
    enabled: true,
    account: { subject: "fixture-owner", issuer: "https://connect.example.test" },
    generation: "fixture-generation",
    ...(hostTunnelUrl ? { hostTunnelUrl } : {}),
    scopes,
    environments: [],
    listed: true,
    refreshing: false,
  });
  return [
    instance("Sign-in only", ["environments:read"]),
    instance("Direct Connect", ["host-links:write"]),
    instance("Relayed Connect", ["host-links:write"], "wss://connect.example.test/v1/host-tunnel"),
  ];
}

vi.mock(import("../../connection/connect"), async (original) => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const module = await original();
  const status = Atom.make(
    AsyncResult.success({
      environmentId: "fixture-host",
      hostIdentity: { keyId: "fixture-host-key", publicKey: "fixture-public-key" },
      link: null,
      connectAllowed: true,
      officialBound: false,
    }),
  );
  return {
    ...module,
    connectManagement: { ...module.connectManagement, instances: Atom.make(fixtures()) },
    connectHost: { status: () => status, ...commands } as never,
  };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: () => () => undefined,
}));
vi.mock(import("../../cloud/kodeConnectAuth"), async (original) => ({
  ...(await original()),
  runConnectCommand: ((command: (input: unknown) => unknown, input: unknown) =>
    Promise.resolve(command(input))) as never,
}));

import { ConnectHostSettings } from "./ConnectHostSettings";

it("only offers services with host-link scope; review a relay binding without a manual endpoint", async () => {
  vi.clearAllMocks();
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={environmentId}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  expect(page.getByRole("button", { name: "Sign-in only" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Direct Connect" }));
  await expect
    .element(page.getByRole("textbox", { name: "Approved host HTTPS origin" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Review host binding" })).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  expect(page.getByRole("textbox", { name: "Approved host HTTPS origin" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Review host binding" }));
  await expect.element(page.getByText("Confirm host binding")).toBeVisible();
  expect(commands.link).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Confirm binding" }));
  expect(commands.link).toHaveBeenCalledWith({
    environmentId,
    input: {
      instanceId: "Relayed Connect",
      generation: "fixture-generation",
      hostKeyId: "fixture-host-key",
      label: "Fixture Mac",
    },
  });
});
