import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { ConnectHostSshError } from "@t3tools/client-runtime/state/connect-host";
import { AuthRelayConfigureScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import "~/index.css";

type RouteFixture = "ssh" | "local" | "direct" | "ssh-profile-direct" | "relay" | null;

const { commands, permission, instances } = vi.hoisted(() => ({
  commands: {
    setDevicePolicy: vi.fn(),
    link: vi.fn(),
    linkWithSsh: vi.fn(),
    refreshTunnelCa: vi.fn(),
    refreshTunnelCaWithSsh: vi.fn(),
    unlink: vi.fn(),
    ssh: vi.fn(),
  },
  permission: {
    administrative: true,
    relayWrite: true,
    route: null as RouteFixture,
  },
  instances: [] as ConnectInstanceView[],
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
    signingKeyId: "fixture-service-key",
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

const relayedBinding = {
  bindingId: "fixture-binding",
  serviceId: "https://connect.example.test",
  environmentId: "linked-host",
  owner: { issuer: "https://connect.example.test", subject: "fixture-owner" },
  serviceIdentity: {
    keyId: "fixture-service-key",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  },
  hostIdentity: {
    keyId: "fixture-host-key",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/fixture-binding",
    wsBaseUrl: "wss://connect.example.test/e/fixture-binding",
  },
  hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
};

function relayedLinkResult(warning?: string) {
  return {
    state: "active" as const,
    binding: relayedBinding,
    revocations: [],
    ...(warning === undefined ? {} : { warning }),
  };
}

function relayFixtureTarget(environmentId: string) {
  return {
    _tag: "KodeConnectConnectionTarget",
    environmentId,
    label: "Fixture Mac",
    transport: "relay",
    generation: "fixture-generation",
    endpoint: {
      httpBaseUrl: "https://connect.example.test/e/fixture-binding",
      wsBaseUrl: "wss://connect.example.test/e/fixture-binding",
    },
    source: {
      instanceId: "Direct Connect",
      serviceId: "https://connect.example.test",
      serviceKeyId: "fixture-service-key",
      issuer: "https://connect.example.test",
      subject: "fixture-owner",
      bindingId: "fixture-binding",
      hostKeyId: "fixture-host-key",
      proofKeyThumbprint: "C".repeat(43),
    },
  } as const;
}

vi.mock(import("../../connection/connect"), async (original) => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const module = await original();
  const hostIdentity = {
    keyId: "fixture-host-key",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  };
  const binding = {
    bindingId: "fixture-binding",
    serviceId: "https://connect.example.test",
    environmentId: "linked-host",
    label: "Fixture Mac",
    owner: { issuer: "https://connect.example.test", subject: "fixture-owner" },
    serviceIdentity: {
      keyId: "fixture-service-key",
      publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
    },
    hostIdentity,
    endpoint: {
      httpBaseUrl: "https://connect.example.test/e/fixture-binding",
      wsBaseUrl: "wss://connect.example.test/e/fixture-binding",
    },
  };
  const relayedBinding = {
    ...binding,
    hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
  };
  const linkedState = {
    environmentId: "linked-host",
    hostIdentity,
    devicePolicy: "strict",
    link: {
      state: "active",
      binding: relayedBinding,
    },
  };
  const linked = Atom.make(
    AsyncResult.success({
      ...linkedState,
      tunnelStatus: {
        state: "disconnected",
        errorCode: "SELF_SIGNED_CERT_IN_CHAIN",
        checkedAt: "2026-12-23T00:01:00.000Z",
      },
    }),
  );
  const olderLinked = Atom.make(AsyncResult.success(linkedState));
  const directLinked = Atom.make(
    AsyncResult.success({
      ...linkedState,
      link: { state: "active", binding, revocations: [] },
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
  const fixtureInstances = fixtures();
  instances.splice(0, instances.length, ...fixtureInstances);
  return {
    ...module,
    connectManagement: { ...module.connectManagement, instances: Atom.make(instances) },
    connectHost: {
      status: ({ environmentId }: { environmentId: string }) =>
        environmentId === "linked-host"
          ? linked
          : environmentId === "older-linked-host"
            ? olderLinked
            : environmentId === "direct-linked-host"
              ? directLinked
              : status,
      ...commands,
    } as never,
  };
});

vi.mock("../../state/session", async (importOriginal) => {
  const module = await importOriginal<typeof import("../../state/session")>();
  const Option = await import("effect/Option");
  return {
    ...module,
    useEnvironmentScope: (_id: unknown, scope: string) => {
      if (scope === AuthRelayConfigureScope) return permission.administrative;
      if (scope === AuthRelayWriteScope) return permission.relayWrite;
      return true;
    },
    useEnvironmentSessionId: () => "current-session",
    usePreparedConnection: (targetEnvironmentId: string | null) => {
      if (targetEnvironmentId === null || permission.route === null) return Option.none();
      const label = "Fixture Mac";
      const preparedTarget =
        permission.route === "relay"
          ? relayFixtureTarget(targetEnvironmentId)
          : permission.route === "ssh-profile-direct"
            ? {
                _tag: "PrimaryConnectionTarget",
                environmentId: targetEnvironmentId,
                label,
                httpBaseUrl: "https://host.example.test",
                wsBaseUrl: "wss://host.example.test",
              }
            : permission.route === "ssh"
              ? {
                  _tag: "SshConnectionTarget",
                  environmentId: targetEnvironmentId,
                  connectionId: `ssh:${targetEnvironmentId}`,
                  label,
                }
              : {
                  _tag: "PrimaryConnectionTarget",
                  environmentId: targetEnvironmentId,
                  label,
                  httpBaseUrl:
                    permission.route === "local"
                      ? "http://127.0.0.1:3737"
                      : "https://host.example.test",
                  wsBaseUrl:
                    permission.route === "local"
                      ? "ws://127.0.0.1:3737"
                      : "wss://host.example.test",
                };
      return Option.some({
        environmentId: targetEnvironmentId,
        label,
        httpBaseUrl: "https://host.example.test",
        socketUrl: "wss://host.example.test",
        httpAuthorization: null,
        target: preparedTarget,
      });
    },
  } as never;
});
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (targetEnvironmentId: string | null) => {
    if (targetEnvironmentId === null || permission.route === null) return null;
    const label = "Fixture Mac";
    const ssh = permission.route === "ssh" || permission.route === "ssh-profile-direct";
    const target = ssh
      ? {
          _tag: "SshConnectionTarget",
          environmentId: targetEnvironmentId,
          connectionId: `ssh:${targetEnvironmentId}`,
          label,
        }
      : permission.route === "relay"
        ? relayFixtureTarget(targetEnvironmentId)
        : {
            _tag: "PrimaryConnectionTarget",
            environmentId: targetEnvironmentId,
            label,
            httpBaseUrl:
              permission.route === "local" ? "http://127.0.0.1:3737" : "https://host.example.test",
            wsBaseUrl:
              permission.route === "local" ? "ws://127.0.0.1:3737" : "wss://host.example.test",
          };
    return {
      environmentId: targetEnvironmentId,
      label,
      entry: {
        target,
        profile: ssh
          ? {
              _tag: "Some",
              value: {
                _tag: "SshConnectionProfile",
                target: {
                  alias: "devbox",
                  hostname: "devbox.test",
                  username: null,
                  port: null,
                },
              },
            }
          : { _tag: "None" },
      },
      connection: { phase: "connected", error: null, traceId: null },
      serverConfig: { environment: { capabilities: { kodeConnectV1Host: true } } },
    } as never;
  },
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
import { toastManager } from "../ui/toast";

function prepareHostTest(
  options: {
    readonly administrative?: boolean;
    readonly relayWrite?: boolean;
    readonly route?: RouteFixture;
  } = {},
) {
  vi.clearAllMocks();
  permission.administrative = options.administrative ?? true;
  permission.relayWrite = options.relayWrite ?? true;
  permission.route = options.route ?? null;
  instances.splice(0, instances.length, ...fixtures());
  commands.link.mockResolvedValue(relayedLinkResult());
  commands.linkWithSsh.mockResolvedValue({
    link: relayedLinkResult(),
    previousSessionRevoked: true,
  });
  commands.refreshTunnelCa.mockResolvedValue(undefined);
  commands.refreshTunnelCaWithSsh.mockResolvedValue({ previousSessionRevoked: true });
  commands.ssh.mockResolvedValue(undefined);
}

it("keeps the unbound title concise and collapses technical details while binding", async () => {
  prepareHostTest();
  commands.link.mockResolvedValueOnce(relayedLinkResult("Service reported a warning."));
  const toast = vi.spyOn(toastManager, "add");
  using _toast = { [Symbol.dispose]: () => toast.mockRestore() };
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
  await expect.element(page.getByRole("heading", { name: "Share via Kode Connect" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Refresh status" })).toBeVisible();
  expect(page.getByRole("button", { name: "Sign-in only" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Direct Connect" }));
  await expect.element(page.getByRole("heading", { name: "Share via Kode Connect" })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "Approved host HTTPS origin" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Review host binding" })).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  expect(page.getByRole("textbox", { name: "Approved host HTTPS origin" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Review host binding" }));
  await expect.element(page.getByText("Confirm host binding")).toBeVisible();
  await expect.element(page.getByText("fixture-host-key")).not.toBeVisible();
  await userEvent.click(page.getByText("Technical details"));
  await expect.element(page.getByText("fixture-host-key")).toBeVisible();
  await expect.element(page.getByText("wss://connect.example.test/v1/host-tunnel")).toBeVisible();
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
  await vi.waitFor(() => {
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Host shared",
        description: "Service reported a warning.",
      }),
    );
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Host shared",
        description:
          "The approval policy was reset to the default (strict). Set it again if you want to trust this account.",
      }),
    );
  });
});

it("chains SSH elevation, permission readiness, and binding through the shared runtime", async () => {
  prepareHostTest({ administrative: false, route: "ssh" });
  using _bridge = stubGlobal("desktopBridge", {});
  const toast = vi.spyOn(toastManager, "add");
  using _toast = { [Symbol.dispose]: () => toast.mockRestore() };
  commands.linkWithSsh.mockResolvedValueOnce({
    link: relayedLinkResult(),
    previousSessionRevoked: false,
  });
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={environmentId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  await userEvent.click(page.getByRole("button", { name: "Review host binding" }));
  await userEvent.click(page.getByRole("button", { name: "Authorize over SSH and bind" }));
  expect(commands.linkWithSsh).toHaveBeenCalledWith({
    environmentId,
    input: {
      sshTarget: {
        alias: "devbox",
        hostname: "devbox.test",
        username: null,
        port: null,
      },
      previousSessionId: "current-session",
      instanceId: "Relayed Connect",
      generation: "fixture-generation",
      hostKeyId: "fixture-host-key",
      label: "Devbox",
    },
  });
  expect(commands.link).not.toHaveBeenCalled();
  expect(commands.ssh).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Host shared",
        description:
          "SSH authorization was saved, but the previous session could not be revoked. Remove it from Authorized clients.",
      }),
    ),
  );
});

it("reports a binding failure without claiming the host was shared", async () => {
  prepareHostTest({ administrative: false, route: "ssh" });
  using _bridge = stubGlobal("desktopBridge", {});
  const toast = vi.spyOn(toastManager, "add");
  using _toast = { [Symbol.dispose]: () => toast.mockRestore() };
  commands.linkWithSsh.mockRejectedValueOnce(
    new ConnectHostSshError({ previousSessionRevoked: false, detail: "Binding rejected" }),
  );
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={environmentId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Relayed Connect" }));
  await userEvent.click(page.getByRole("button", { name: "Review host binding" }));
  await userEvent.click(page.getByRole("button", { name: "Authorize over SSH and bind" }));
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Connect host operation failed",
        description: "Binding rejected",
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "SSH authorization saved",
        description:
          "SSH authorization was saved, but the previous session could not be revoked. Remove it from Authorized clients.",
      }),
    ),
  );
  expect(toast).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "warning", title: "Host shared" }),
  );
});

it("authorizes over SSH first when the current session cannot bind", async () => {
  prepareHostTest({ administrative: false, route: "ssh" });
  using _bridge = stubGlobal("desktopBridge", {});
  const linkedId = EnvironmentId.make("linked-host");
  const view = () => (
    <ConnectHostSettings
      environmentId={linkedId}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />
  );
  await using screen = await render(view());
  const authorize = page.getByRole("button", { name: "Authorize over SSH and continue" });
  await expect.element(authorize).toBeEnabled();
  await userEvent.click(authorize);
  expect(commands.ssh).toHaveBeenCalledWith({
    target: { alias: "devbox", hostname: "devbox.test", username: null, port: null },
    expectedEnvironmentId: linkedId,
    administrative: true,
    previousSessionId: "current-session",
  });
  permission.administrative = true;
  await screen.rerender(view());
  await expect.element(page.getByRole("button", { name: "Host approval" })).toBeVisible();
  expect(authorize.query()).toBeNull();
});

it("requires explicit confirmation before trusting an account on the current binding", async () => {
  prepareHostTest();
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
  prepareHostTest();
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={EnvironmentId.make("linked-host")}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "More actions for Fixture Mac" }));
  await expect.element(page.getByRole("menuitem", { name: "Refresh status" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Unlink host" }));
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(/connect.example.test/)).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(commands.unlink).not.toHaveBeenCalled();
});

it("shows the bound card title with its transport", async () => {
  prepareHostTest({ route: "direct" });
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={EnvironmentId.make("direct-linked-host")}
      label="Fixture Mac"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect
    .element(page.getByRole("heading", { name: /Share via Kode Connect · Direct/u }))
    .toBeVisible();
});

it("shows relay tunnel status and refreshes the certificate inline on the Connect row", async () => {
  prepareHostTest({ route: "ssh" });
  const toast = vi.spyOn(toastManager, "add");
  using _toast = { [Symbol.dispose]: () => toast.mockRestore() };
  const linkedId = EnvironmentId.make("linked-host");
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={linkedId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect.element(page.getByText("Disconnected", { exact: true })).toBeVisible();
  expect(page.getByText("Linked", { exact: true }).query()).toBeNull();
  const refresh = page.getByRole("button", { name: "Refresh tunnel certificate" });
  await expect.element(refresh).toBeVisible();
  expect(page.getByText(/kode connect refresh-tunnel-ca-v1/u).query()).toBeNull();
  await userEvent.click(refresh);
  expect(commands.refreshTunnelCa).toHaveBeenCalledWith({
    environmentId: linkedId,
    input: {
      instanceId: "Direct Connect",
      generation: "fixture-generation",
      bindingId: "fixture-binding",
      hostKeyId: "fixture-host-key",
    },
  });
  expect(commands.unlink).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Tunnel certificate refreshed",
      }),
    ),
  );
  expect(page.getByText("SELF_SIGNED_CERT_IN_CHAIN").query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "More actions for Devbox" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Service details" }));
  await userEvent.click(page.getByText("Technical details"));
  await expect.element(page.getByText("SELF_SIGNED_CERT_IN_CHAIN")).toBeVisible();
});

it("refreshes the tunnel certificate over SSH when the current session cannot configure the host", async () => {
  prepareHostTest({ administrative: false, route: "ssh" });
  using _bridge = stubGlobal("desktopBridge", {});
  const linkedId = EnvironmentId.make("linked-host");
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={linkedId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Refresh tunnel certificate" }));
  expect(commands.refreshTunnelCaWithSsh).toHaveBeenCalledWith({
    environmentId: linkedId,
    input: {
      sshTarget: { alias: "devbox", hostname: "devbox.test", username: null, port: null },
      previousSessionId: "current-session",
      instanceId: "Direct Connect",
      generation: "fixture-generation",
      bindingId: "fixture-binding",
      hostKeyId: "fixture-host-key",
    },
  });
  expect(commands.refreshTunnelCa).not.toHaveBeenCalled();
});

it("offers only CLI recovery without a matching signed-in service or independent route", async () => {
  prepareHostTest({ route: "ssh" });
  const linkedId = EnvironmentId.make("linked-host");
  instances.splice(0);
  {
    await using _screen = await render(
      <ConnectHostSettings
        environmentId={linkedId}
        label="Devbox"
        config={{ settings: DEFAULT_SERVER_SETTINGS }}
      />,
    );
    await expect
      .element(page.getByText("kode connect refresh-tunnel-ca-v1", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Refresh tunnel certificate" }).query()).toBeNull();
  }
  instances.push(...fixtures());
  permission.route = "relay";
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={linkedId}
      label="Devbox"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect
    .element(page.getByText("kode connect refresh-tunnel-ca-v1", { exact: true }))
    .toBeVisible();
  expect(page.getByRole("button", { name: "Refresh tunnel certificate" }).query()).toBeNull();
});

it("shows unknown tunnel status when an older host omits it", async () => {
  prepareHostTest({ route: "ssh" });
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={EnvironmentId.make("older-linked-host")}
      label="Older"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect.element(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Update Kode on this host to report the tunnel status."))
    .toBeVisible();
  expect(page.getByText("Disconnected", { exact: true }).query()).toBeNull();
});

it("does not call a direct binding a tunnel", async () => {
  prepareHostTest({ route: "ssh" });
  await using _screen = await render(
    <ConnectHostSettings
      environmentId={EnvironmentId.make("direct-linked-host")}
      label="Direct"
      config={{ settings: DEFAULT_SERVER_SETTINGS }}
    />,
  );
  await expect.element(page.getByText("Linked", { exact: true })).toBeVisible();
  expect(page.getByText(/tunnel/iu).query()).toBeNull();
});
