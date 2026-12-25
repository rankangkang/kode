import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Atom from "effect/reactivity/Atom";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { SshConnectionProfile, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { harness, Children } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    instances: [
      {
        id: "fixture-instance",
        name: "Example Connect",
        providerId: "kode-connect",
        serviceId: "https://connect.example.test",
        enabled: true,
        listed: true,
        refreshing: false,
        account: { subject: "fixture" },
        environments: [
          {
            environmentId: "host-1",
            label: "First host",
            availability: "online",
            endpoint: { httpBaseUrl: "https://example.test" },
          },
          {
            environmentId: "host-2",
            label: "Second host",
            availability: "online",
            endpoint: { httpBaseUrl: "https://example.test" },
          },
        ],
      },
    ],
    scan: "",
    clipboard: "",
    command: vi.fn(),
    alert: vi.fn(),
    dispatch: vi.fn(),
    navigate: vi.fn(),
    openSettings: vi.fn(),
    prompt: vi.fn(),
    confirm: vi.fn(),
    focused: true,
    activeSignInInstanceId: null as string | null,
    signIn: vi.fn(),
    hostStatusAtom: null as unknown as Atom.Writable<AsyncResult.AsyncResult<unknown, unknown>>,
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  ScrollView: Children,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    disabled,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean; disabled?: boolean };
    disabled?: boolean;
  }) => (
    <button
      role={accessibilityRole === "checkbox" ? "checkbox" : undefined}
      aria-checked={accessibilityRole === "checkbox" ? accessibilityState?.checked : undefined}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  Linking: { openSettings: vi.fn() },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    dispatch: harness.dispatch,
    navigate: harness.navigate,
    isFocused: () => harness.focused,
  }),
  StackActions: {
    popTo: (name: string) => ({ name }),
    push: (name: string, params: object) => ({ name, params }),
  },
  useIsFocused: () => harness.focused,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-camera", () => ({
  useCameraPermissions: () => [null, async () => ({ granted: true, canAskAgain: true })],
}));
vi.mock("expo-clipboard", () => ({
  getStringAsync: async () => harness.clipboard,
}));
vi.mock("../../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    },
  };
});
vi.mock("../../connection/connect", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const hostStatusAtom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(
    AsyncResult.success({
      environmentId: "host-1",
      hostIdentity: { keyId: "fixture-host-key" },
      link: null,
      connectAllowed: true,
      officialBound: false,
    }),
  );
  harness.hostStatusAtom = hostStatusAtom;
  return {
    connectManagement: {
      instances: Atom.make(harness.instances),
      isReady: Atom.make(true),
      managementAvailable: Atom.make(true),
      discover: "discover",
      add: "add",
      select: "select",
      setEnabled: "setEnabled",
      rename: "rename",
      refresh: "refresh",
      signOut: "signOut",
      remove: "remove",
      removeSelection: "removeSelection",
    },
    connectHost: {
      status: () => hostStatusAtom,
      unlinkAndRemove: "unlinkAndRemove",
    },
  };
});
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../cloud/kodeConnectAuth", () => ({
  runConnectCommand: harness.command,
  cancelConnectSignIn: vi.fn(),
  signInConnect: harness.signIn,
  connectErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
  useActiveConnectSignInInstanceId: () => harness.activeSignInInstanceId,
  mobileConnectRedirectUri: () => "example://callback",
}));
vi.mock("../connection/ConnectionQrScanCard", () => ({
  ConnectionQrScanCard: ({
    onScan,
    onScanPress,
    cameraActive,
  }: {
    onScan: (result: { data: string }) => void;
    onScanPress: () => void;
    cameraActive: boolean;
  }) =>
    cameraActive ? (
      <button onClick={() => onScan({ data: harness.scan })}>Read QR</button>
    ) : (
      <button onClick={onScanPress}>Scan QR code</button>
    ),
}));
vi.mock("../connection/ConnectionStatusDot", () => ({ ConnectionStatusDot: () => null }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./settings-navigation", () => ({ openSettings: harness.openSettings }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children, title }: { children?: ReactNode; title: string }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: harness.alert,
  prompt: harness.prompt,
  confirm: harness.confirm,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: Children,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    accessory,
    meta,
  }: {
    label: string;
    description?: string;
    accessory?: ReactNode;
    meta?: ReactNode;
  }) => (
    <div>
      {label}
      {description}
      {meta}
      {accessory}
    </div>
  ),
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({
    accessibilityLabel,
    value,
    onValueChange,
  }: {
    accessibilityLabel: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      type="checkbox"
      checked={value}
      onChange={(event) => onValueChange(event.currentTarget.checked)}
    />
  ),
}));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <>
      {actions.map((action) => (
        <button
          key={action.id}
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
    loading,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
  }) => (
    <button
      disabled={disabled || loading}
      data-loading={loading ? "true" : undefined}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));

import { ConnectManagement } from "./ConnectManagement";
import { ConnectServiceAddScreen } from "./ConnectServiceAddScreen";
import { connectHostReferenceAtom } from "./connectReferenceSelection";
import { connectManagement } from "../../connection/connect";

function mount(node: ReactNode) {
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (next: ReactNode) =>
    act(() =>
      root.render(<RegistryContext.Provider value={registry}>{next}</RegistryContext.Provider>),
    );
  render(node);
  return {
    container,
    registry,
    render,
    async click(label: string) {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      );
      expect(button, label).toBeDefined();
      await act(async () => button!.click());
    },
    dispose() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

function matchedInstance(overrides: Partial<ConnectInstanceView> = {}): ConnectInstanceView {
  const base = harness.instances[0]!;
  return {
    ...base,
    signingKeyId: "fixture-service-key",
    account: { subject: "fixture", issuer: "https://connect.example.test" },
    scopes: ["host-links:write", "environments:connect"],
    environments: [{ ...base.environments[0]!, local: true }, base.environments[1]!],
    ...overrides,
  } as ConnectInstanceView;
}

const localHostId = EnvironmentId.make("host-1");
const localHostBinding = {
  bindingId: "fixture-binding",
  serviceId: "https://connect.example.test",
  environmentId: localHostId,
  label: "Fixture Mac",
  owner: { issuer: "https://connect.example.test", subject: "fixture" },
  serviceIdentity: { keyId: "fixture-service-key" },
  hostIdentity: { keyId: "fixture-host-key" },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/fixture-binding",
    wsBaseUrl: "wss://connect.example.test/e/fixture-binding",
  },
};

const hostStatusWith = (binding: typeof localHostBinding | null) =>
  AsyncResult.success({
    environmentId: localHostId,
    hostIdentity: { keyId: "fixture-host-key" },
    link: binding === null ? null : { state: "active", binding, revocations: [] },
    connectAllowed: true,
    officialBound: false,
  });

beforeEach(() => {
  vi.clearAllMocks();
  harness.command.mockReset();
  harness.focused = true;
  harness.activeSignInInstanceId = null;
});

it("opens the dedicated add-service page from the service list", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const instance = screen.registry.get(instances)[0]!;
    const host = instance.environments[0]!;
    await act(async () =>
      screen.registry.set(instances, [
        {
          ...instance,
          environments: [
            {
              ...host,
              conflict: "unverified-legacy-identity",
              savedConnection: {
                target: new SshConnectionTarget({
                  environmentId: EnvironmentId.make("host-1"),
                  connectionId: "ssh-fixture",
                  label: "First host",
                }),
                profile: Option.some(
                  new SshConnectionProfile({
                    environmentId: EnvironmentId.make("host-1"),
                    connectionId: "ssh-fixture",
                    label: "First host",
                    target: {
                      alias: "devcloud",
                      hostname: "vm.example.test",
                      username: "developer",
                      port: 36000,
                    },
                  }),
                ),
              },
            },
          ],
        },
      ]),
    );
    expect(screen.container.textContent).toContain("Connect · Online");
    expect(screen.container.textContent).toContain(
      "Saved on this device: SSH developer@vm.example.test",
    );
    expect(screen.container.textContent).not.toContain("Use this connection");
    await screen.click("Environment");
    expect(harness.navigate).toHaveBeenCalledWith("SettingsEnvironmentDetail", {
      environmentId: "host-1",
    });
    await act(async () =>
      screen.registry.set(instances, [
        { ...instance, environments: [{ ...host, selected: true, transport: "relay" }] },
      ]),
    );
    expect(screen.container.textContent).toContain("Selected connection · Relay · Online");
    await screen.click("Add private service");
    expect(harness.dispatch).toHaveBeenCalledWith({
      name: "SettingsConnectServiceNew",
      params: { initialAddress: "" },
    });
    expect(harness.command).not.toHaveBeenCalled();
  } finally {
    screen.dispose();
  }
});

it("scans a service reference, then waits for review and confirmation", async () => {
  const origin = "https://new.example.test";
  const service = {
    discovery: { serviceId: origin, signingIdentity: { keyId: "fixture-key" } },
    version: { authentication: { issuer: origin } },
  };
  harness.scan = `${origin}/#kode-connect-service`;
  harness.command.mockResolvedValue(service);
  const screen = mount(<ConnectServiceAddScreen route={{ params: undefined }} />);
  try {
    await screen.click("Scan QR code");
    await screen.click("Read QR");
    expect(harness.command).not.toHaveBeenCalled();
    await screen.click("Review service");
    expect(harness.command).toHaveBeenCalledWith("discover", { origin, platform: "mobile" });
    expect(screen.container.textContent).toContain("fixture-key");
    expect(harness.command).toHaveBeenCalledTimes(1);
    await screen.click("Back");
    expect(
      screen.container.querySelector<HTMLInputElement>(
        'input[aria-label="Service address or host reference"]',
      )?.value,
    ).toBe(harness.scan);
    await screen.click("Review service");
    await screen.click("Confirm and add");
    expect(harness.command).toHaveBeenCalledWith("add", {
      name: "new.example.test",
      service,
      platform: "mobile",
    });
    expect(harness.dispatch).toHaveBeenCalledWith({ name: "SettingsConnectServices" });
  } finally {
    screen.dispose();
  }
});

it("pastes a host reference and only shows matching authorized records", async () => {
  harness.clipboard = "https://connect.example.test/#kode-connect-environment=host-1";
  const screen = mount(<ConnectServiceAddScreen route={{ params: undefined }} />);
  try {
    await screen.click("Paste");
    await screen.click("Find host");
    expect(harness.command).not.toHaveBeenCalled();
    expect(screen.registry.get(connectHostReferenceAtom)).toMatchObject({
      environmentId: "host-1",
    });
    screen.render(<ConnectManagement />);
    expect(screen.container.textContent).toContain("First host");
    expect(screen.container.textContent).not.toContain("Second host");
    await screen.click("Show all services");
    expect(screen.container.textContent).toContain("Second host");
  } finally {
    screen.dispose();
  }
});

it("toggles a service once and keeps renaming and removal in the native menu", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const toggle = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch off Example Connect"]',
    );
    await act(async () => toggle!.click());
    expect(harness.command).toHaveBeenCalledExactlyOnceWith("setEnabled", {
      id: "fixture-instance",
      enabled: false,
    });
    harness.command.mockClear();
    await screen.click("Rename…");
    expect(harness.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ initialValue: "Example Connect" }),
    );
    await act(async () => harness.prompt.mock.calls[0]![0].onConfirm("Renamed"));
    expect(harness.command).toHaveBeenCalledWith("rename", {
      id: "fixture-instance",
      name: "Renamed",
    });
    harness.command.mockClear();
    await screen.click("Remove from this device");
    expect(harness.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(harness.command).not.toHaveBeenCalled();
    await act(async () => harness.confirm.mock.calls[0]![0].onConfirm());
    expect(harness.command).toHaveBeenCalledWith("remove", "fixture-instance");
  } finally {
    screen.dispose();
  }
});

it("offers Share host from the service row and the empty-directory guidance", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const base = screen.registry.get(instances)[0]!;
    const service = matchedInstance({ environments: [{ ...base.environments[0]!, local: true }] });
    await act(async () => screen.registry.set(instances, [service]));
    await screen.click("Share host");
    expect(harness.navigate).toHaveBeenLastCalledWith("SettingsEnvironmentDetail", {
      environmentId: "host-1",
    });

    await act(async () => screen.registry.set(instances, [matchedInstance({ environments: [] })]));
    expect(screen.container.textContent).toContain("No shared hosts yet.");
    await screen.click("Share host");
    expect(harness.navigate).toHaveBeenLastCalledWith("SettingsEnvironments");
  } finally {
    screen.dispose();
  }
});

it("offers an unchecked coupled unlink and uses the shared unlink-and-remove command", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const service = matchedInstance();
    await act(async () => {
      screen.registry.set(instances, [service]);
      screen.registry.set(harness.hostStatusAtom, hostStatusWith(localHostBinding));
    });
    await screen.click("Remove from this device");
    const dialog = screen.container.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Remove from this device"]',
    );
    expect(dialog).not.toBeNull();
    let checkbox = dialog!.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    expect(checkbox?.getAttribute("aria-checked")).toBe("false");
    expect(harness.confirm).not.toHaveBeenCalled();
    await act(async () => checkbox!.click());
    checkbox = dialog!.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");

    harness.command.mockResolvedValue({ remoteConfirmed: true });
    const confirm = [...dialog!.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove from this device",
    );
    await act(async () => confirm!.click());
    expect(harness.command).toHaveBeenCalledWith("unlinkAndRemove", {
      environmentId: "host-1",
      input: { instanceId: "fixture-instance", binding: localHostBinding },
    });
    expect(harness.command).not.toHaveBeenCalledWith("remove", "fixture-instance");
  } finally {
    screen.dispose();
  }
});

it("keeps the service configuration when the coupled unlink fails", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    await act(async () => {
      screen.registry.set(instances, [matchedInstance()]);
      screen.registry.set(harness.hostStatusAtom, hostStatusWith(localHostBinding));
    });
    harness.command.mockRejectedValueOnce(new Error("Unlink failed"));
    await screen.click("Remove from this device");
    const dialog = screen.container.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Remove from this device"]',
    )!;
    await act(async () =>
      dialog.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click(),
    );
    const confirm = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove from this device",
    );
    await act(async () => confirm!.click());
    expect(harness.command).toHaveBeenCalledWith("unlinkAndRemove", {
      environmentId: "host-1",
      input: { instanceId: "fixture-instance", binding: localHostBinding },
    });
    expect(harness.command).not.toHaveBeenCalledWith("remove", "fixture-instance");
    expect(harness.alert).toHaveBeenCalledWith("Connect service request failed", "Unlink failed");
  } finally {
    screen.dispose();
  }
});

it("removes only the service configuration when the coupled unlink stays unchecked", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    await act(async () => {
      screen.registry.set(instances, [matchedInstance()]);
      screen.registry.set(harness.hostStatusAtom, hostStatusWith(localHostBinding));
    });
    harness.command.mockResolvedValue({ remoteConfirmed: true });
    await screen.click("Remove from this device");
    const dialog = screen.container.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Remove from this device"]',
    )!;
    const confirm = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove from this device",
    );
    await act(async () => confirm!.click());
    expect(harness.command).toHaveBeenCalledWith("remove", "fixture-instance");
    expect(harness.command).not.toHaveBeenCalledWith("unlinkAndRemove", expect.anything());
  } finally {
    screen.dispose();
  }
});

it("hides coupled unlink when the service identity or owner differs", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    await act(async () => {
      screen.registry.set(instances, [matchedInstance({ signingKeyId: "other-service-key" })]);
      screen.registry.set(harness.hostStatusAtom, hostStatusWith(localHostBinding));
    });
    await screen.click("Remove from this device");
    expect(
      screen.container.querySelector('[role="dialog"][aria-label="Remove from this device"]'),
    ).toBeNull();
    expect(harness.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("does not unlink the host"),
      }),
    );
  } finally {
    screen.dispose();
  }
});

it("distinguishes a signed-in account without environment access from an empty authorized directory", () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const instance = screen.registry.get(instances)[0]!;
    act(() =>
      screen.registry.set(instances, [
        { ...instance, environments: [], scopes: ["environments:read"] },
      ]),
    );
    expect(screen.container.textContent).toContain(
      "This account is signed in, but this service does not provide environment access.",
    );
    act(() =>
      screen.registry.set(instances, [
        { ...instance, environments: [], scopes: ["environments:read", "environments:connect"] },
      ]),
    );
    expect(screen.container.textContent).toContain("No shared hosts yet.");
  } finally {
    screen.dispose();
  }
});

it("keeps official accounts out of the Kode Connect welcome path", async () => {
  const screen = mount(<ConnectManagement kodeOnly />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const service = screen.registry.get(instances)[0]!;
    await act(async () =>
      screen.registry.set(instances, [
        service,
        {
          ...service,
          id: "official",
          providerId: "t3",
          name: "Official account",
          environments: [],
        },
      ]),
    );
    expect(screen.container.textContent).toContain("Example Connect");
    expect(screen.container.textContent).not.toContain("Official account");
    expect(screen.container.textContent).toContain("Add private service");
    screen.render(<ConnectManagement />);
    expect(screen.container.textContent).toContain("Official account");
  } finally {
    screen.dispose();
  }
});

it("shows reauth-required services with dormant hosts and shared sign-in state", async () => {
  const screen = mount(<ConnectManagement />);
  try {
    const instances = connectManagement.instances as Atom.Writable<
      ReadonlyArray<ConnectInstanceView>
    >;
    const instance = screen.registry.get(instances)[0]!;
    const reauthInstance: ConnectInstanceView = {
      ...instance,
      account: undefined,
      reauthRequired: true,
      reauthAccount: {
        subject: "user-1",
        issuer: "https://connect.example.test",
      },
      environments: [],
      pendingSelections: [
        {
          environmentId: EnvironmentId.make("host-1"),
          label: "First host",
          enabled: true,
          source: {
            instanceId: instance.id,
            serviceId: instance.serviceId,
            serviceKeyId: "service-key",
            issuer: "https://connect.example.test",
            subject: "user-1",
            bindingId: "binding-1",
            hostKeyId: "host-key",
            proofKeyThumbprint: "proof-key",
          },
        },
      ],
    };
    await act(async () => screen.registry.set(instances, [reauthInstance]));

    expect(screen.container.textContent).toContain("Sign in required · user-1");
    expect(screen.container.textContent).toContain("First host");
    await screen.click("Sign in");
    expect(harness.signIn).toHaveBeenCalledWith(reauthInstance);

    harness.activeSignInInstanceId = reauthInstance.id;
    screen.render(<ConnectManagement />);
    const signIn = [...screen.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Sign in",
    );
    expect(signIn?.disabled).toBe(true);
    expect(signIn?.getAttribute("data-loading")).toBe("true");

    harness.activeSignInInstanceId = null;
    harness.command.mockClear();
    await screen.click("Sign out");
    expect(harness.command).toHaveBeenCalledWith("signOut", reauthInstance.id);
  } finally {
    screen.dispose();
  }
});
