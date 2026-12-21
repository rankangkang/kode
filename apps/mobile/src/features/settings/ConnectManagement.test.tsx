import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry, type Atom } from "effect/reactivity";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { SshConnectionProfile, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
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
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <button onClick={onPress} aria-label={accessibilityLabel}>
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
vi.mock("../../connection/connect", async () => {
  const { Atom } = await import("effect/reactivity");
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
    await screen.click("Remove service");
    expect(harness.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(harness.command).not.toHaveBeenCalled();
    await act(async () => harness.confirm.mock.calls[0]![0].onConfirm());
    expect(harness.command).toHaveBeenCalledWith("remove", "fixture-instance");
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
