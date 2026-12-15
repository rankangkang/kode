import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import {
  AuthRelayConfigureScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import "~/index.css";

const { commands, permission } = vi.hoisted(() => ({
  commands: { setDevicePolicy: vi.fn(), link: vi.fn(), unlink: vi.fn(), ssh: vi.fn() },
  permission: { administrative: true, ssh: false },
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
  const linked = Atom.make(
    AsyncResult.success({
      environmentId: "linked-host",
      hostIdentity: { keyId: "fixture-host-key" },
      devicePolicy: "strict",
      link: {
        state: "active",
        binding: {
          bindingId: "fixture-binding",
          serviceId: "https://connect.example.test",
          environmentId: "linked-host",
          owner: { issuer: "https://connect.example.test", subject: "fixture-owner" },
          endpoint: { httpBaseUrl: "https://connect.example.test/e/fixture-binding" },
          hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
        },
      },
    }),
  );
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
    connectHost: {
      status: ({ environmentId }: { environmentId: string }) =>
        environmentId === "linked-host" ? linked : status,
      ...commands,
    } as never,
  };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_id: unknown, scope: string) =>
    scope !== AuthRelayConfigureScope || permission.administrative,
  useEnvironmentSessionId: () => "current-session",
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: () =>
    permission.ssh
      ? ({
          entry: {
            target: { _tag: "SshConnectionTarget" },
            profile: {
              _tag: "Some",
              value: {
                _tag: "SshConnectionProfile",
                target: { alias: "devbox", hostname: "devbox.test", username: null, port: null },
              },
            },
          },
        } as never)
      : null,
}));
vi.mock(import("../../connection/onboarding"), async (original) => ({
  ...(await original()),
  connectSshEnvironment: commands.ssh as never,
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
  permission.ssh = false;
  permission.administrative = true;
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={environmentId}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect
    .element(page.getByRole("link", { name: "Manage Connect services" }))
    .toHaveAttribute("href", "/settings/connect");
  expect(page.getByRole("button", { name: "Sign-in only" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Direct Connect" }));
  await expect.element(page.getByText("Kode Connect · Direct")).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "Approved host HTTPS origin" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Review host binding" })).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  await expect.element(page.getByText("Kode Connect · Relay")).toBeVisible();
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

it("authorizes over the existing SSH route and resumes binding after a failed attempt", async () => {
  vi.clearAllMocks();
  commands.ssh.mockRejectedValueOnce(new Error("SSH unavailable")).mockResolvedValueOnce(undefined);
  permission.ssh = true;
  permission.administrative = false;
  using _bridge = stubGlobal("desktopBridge", {});
  const view = () => (
    <ConnectHostSettings
      environmentId={environmentId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />
  );
  await using screen = await render(view());
  const authorize = page.getByRole("button", { name: "Authorize over SSH and continue" });
  expect(page.getByRole("button", { name: "Relayed Connect" }).query()).toBeNull();
  await userEvent.click(authorize);
  await expect.element(authorize).toBeEnabled();
  expect(page.getByRole("button", { name: "Relayed Connect" }).query()).toBeNull();
  await userEvent.click(authorize);
  expect(commands.ssh).toHaveBeenLastCalledWith({
    target: { alias: "devbox", hostname: "devbox.test", username: null, port: null },
    expectedEnvironmentId: environmentId,
    administrative: true,
    previousSessionId: "current-session",
  });
  permission.administrative = true;
  await screen.rerender(view());
  expect(authorize.query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  await expect.element(page.getByRole("button", { name: "Review host binding" })).toBeEnabled();
});

it("requires explicit confirmation before trusting an account on the current binding", async () => {
  vi.clearAllMocks();
  permission.ssh = false;
  permission.administrative = true;
  const linkedId = EnvironmentId.make("linked-host");
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={linkedId}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  const access = page.getByRole("button", { name: "Host approval" });
  await userEvent.click(access);
  const trust = page.getByRole("radio", { name: "Trust account" });
  await userEvent.click(trust);
  await expect.element(page.getByRole("dialog").getByText("fixture-owner")).toBeVisible();
  await expect
    .element(page.getByText("Any device signed in to this account can connect without approval."))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  expect(commands.setDevicePolicy).not.toHaveBeenCalled();
  await userEvent.click(access);
  await expect.element(page.getByRole("radio", { name: "Host approval" })).toBeChecked();
  await userEvent.click(trust);
  await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
  expect(commands.setDevicePolicy).toHaveBeenCalledWith({
    environmentId: linkedId,
    input: { bindingId: "fixture-binding", policy: "account" },
  });
});

it("keeps a host linked when the unlink confirmation is cancelled", async () => {
  vi.clearAllMocks();
  permission.ssh = false;
  permission.administrative = true;
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={EnvironmentId.make("linked-host")}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "More actions for Fixture Mac" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Unlink host" }));
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(/connect.example.test/)).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(commands.unlink).not.toHaveBeenCalled();
});
