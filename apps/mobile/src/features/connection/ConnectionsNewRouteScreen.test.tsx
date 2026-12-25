import type { ReactNode } from "react";
import type { ConnectDirectoryView, ConnectInstanceView } from "@t3tools/client-runtime/connect";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, harness, instancesAtom, isReadyAtom, officialEnabledAtom } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  officialEnabledAtom: Symbol("officialEnabled"),
  instancesAtom: Symbol("instances"),
  isReadyAtom: Symbol("isReady"),
  harness: {
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    officialEnabled: true,
    connectReady: true,
    instances: [] as ConnectInstanceView[],
    connectPress: vi.fn(),
    connectCommand: vi.fn(async () => true),
    signIn: vi.fn(),
    activeSignInInstanceId: null as string | null,
    alert: vi.fn(),
    openSettings: vi.fn(),
    isFocused: true,
    navigation: {
      canGoBack: () => true,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
    },
    leaveSettingsPage: vi.fn(),
    haptics: vi.fn(async () => {}),
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn() },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => harness.isFocused,
  useNavigation: () => harness.navigation,
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => {
    if (atom === officialEnabledAtom) {
      return { _tag: "Success", value: harness.officialEnabled };
    }
    if (atom === instancesAtom) return harness.instances;
    if (atom === isReadyAtom) return harness.connectReady;
    return null;
  },
}));
vi.mock("../../connection/connect", () => ({
  connectManagement: {
    officialEnabled: officialEnabledAtom,
    instances: instancesAtom,
    isReady: isReadyAtom,
    select: "select",
  },
}));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [null, vi.fn()],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: () => null }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    accessory,
  }: {
    label: string;
    description?: string;
    accessory?: ReactNode;
  }) => (
    <div>
      <span>{label}</span>
      {description ? <span>{description}</span> : null}
      {accessory}
    </div>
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
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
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
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions?: { accessibilityLabel: string; disabled?: boolean; onPress: () => void }[];
  }) => (
    <>
      {children}
      {actions?.map((action) => (
        <button
          key={action.accessibilityLabel}
          aria-label={action.accessibilityLabel}
          disabled={action.disabled}
          onClick={action.onPress}
        />
      ))}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
  openSettings: harness.openSettings,
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../cloud/kodeConnectAuth", () => ({
  runConnectCommand: harness.connectCommand,
  signInConnect: harness.signIn,
  connectErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
  useActiveConnectSignInInstanceId: () => harness.activeSignInInstanceId,
  cancelConnectSignIn: vi.fn(),
  mobileConnectRedirectUri: () => "example://callback",
}));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: "",
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: vi.fn(),
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

const connectSource = {
  instanceId: "instance-1",
  serviceId: "https://connect.example.test",
  serviceKeyId: "service-key",
  issuer: "https://connect.example.test",
  subject: "user-1",
  bindingId: "binding-1",
  hostKeyId: "host-key",
  proofKeyThumbprint: "proof-key",
};

function connectInstance(overrides: Partial<ConnectInstanceView> = {}): ConnectInstanceView {
  return {
    id: "instance-1",
    name: "Private Connect",
    providerId: "kode-connect",
    serviceId: "https://connect.example.test",
    enabled: true,
    account: { subject: "user-1" },
    environments: [],
    listed: true,
    refreshing: false,
    ...overrides,
  };
}

function connectDirectoryRecord(
  environmentId: string,
  label: string,
  overrides: Partial<ConnectDirectoryView> = {},
): ConnectDirectoryView {
  return {
    environmentId: EnvironmentId.make(environmentId),
    label,
    endpoint: {
      httpBaseUrl: "https://host.example.test",
      wsBaseUrl: "wss://host.example.test",
    },
    availability: "online",
    source: { providerId: "kode-connect", ...connectSource },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("__DEV__", false);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.instances = [];
  harness.connectReady = true;
  harness.activeSignInInstanceId = null;
  harness.pendingConnectionError = null;
  harness.isFocused = true;
});

it("splits a pasted pairing link and preserves the code during address edits", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const code = container.querySelector<HTMLInputElement>('input[aria-label="Code"]')!;
    const enter = (input: HTMLInputElement, value: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    enter(code, "manual-code");
    enter(address, "  http://100.82.53.91:3773/pair#token=test-pairing-code\n");
    expect(address.value).toBe("http://100.82.53.91:3773");
    expect(code.value).toBe("test-pairing-code");

    enter(code, "replacement-code");
    for (const value of ["", "100.82.53.92:3773", "http://100.82.53.92:3773/"]) {
      enter(address, value);
      expect(address.value).toBe(value);
      expect(code.value).toBe("replacement-code");
    }
  } finally {
    act(() => root.unmount());
  }
});

it("selects an unselected online private Connect host in place", async () => {
  harness.instances = [
    connectInstance({
      environments: [
        connectDirectoryRecord("host-unselected", "Unselected host"),
        connectDirectoryRecord("host-selected", "Selected host", { selected: true }),
        connectDirectoryRecord("host-conflict", "Conflict host", {
          conflict: "host-key-mismatch",
        }),
        connectDirectoryRecord("host-offline", "Offline host", { availability: "offline" }),
        connectDirectoryRecord("host-local", "Local host", { local: true }),
      ],
    }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    expect(container.textContent).toContain("Available from Connect services");
    expect(container.textContent).toContain("Unselected host");
    expect(container.textContent).not.toContain("Selected host");
    expect(container.textContent).not.toContain("Conflict host");
    expect(container.textContent).not.toContain("Offline host");
    expect(container.textContent).not.toContain("Local host");

    const useConnection = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Use this connection",
    );
    expect(useConnection).toBeDefined();
    await act(async () => useConnection!.click());
    expect(harness.connectCommand).toHaveBeenCalledWith("select", {
      providerId: "kode-connect",
      instanceId: "instance-1",
      environmentId: EnvironmentId.make("host-unselected"),
    });
    expect(harness.leaveSettingsPage).toHaveBeenCalledWith(
      expect.anything(),
      false,
      "SettingsEnvironments",
    );
  } finally {
    act(() => root.unmount());
  }
});

it("offers shared sign-in for a reauth-required private Connect service", async () => {
  const reauthInstance = connectInstance({
    account: undefined,
    reauthRequired: true,
    reauthAccount: { subject: "user-1", issuer: "https://connect.example.test" },
  });
  harness.instances = [reauthInstance];
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    expect(container.textContent).toContain("Sign in required");
    const signIn = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Sign in",
    );
    expect(signIn).toBeDefined();
    await act(async () => signIn!.click());
    expect(harness.signIn).toHaveBeenCalledWith(reauthInstance);
  } finally {
    act(() => root.unmount());
  }
});

it("disables Connect sign-in while another sign-in is in flight", () => {
  const reauthInstance = connectInstance({
    account: undefined,
    reauthRequired: true,
    reauthAccount: { subject: "user-1", issuer: "https://connect.example.test" },
  });
  harness.instances = [reauthInstance];
  harness.activeSignInInstanceId = reauthInstance.id;
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const pendingSignIn = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Sign in",
    );
    expect(pendingSignIn?.disabled).toBe(true);
    expect(pendingSignIn?.getAttribute("data-loading")).toBe("true");
  } finally {
    act(() => root.unmount());
  }
});

it("offers to review a Connect reference without attempting independent pairing", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.alert.mockClear();
  harness.openSettings.mockClear();
  harness.connectPress.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const reference = "https://connect.example.test/#kode-connect-service";

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        address,
        reference,
      );
      address.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Add environment"]')!.click(),
    );
    expect(harness.connectPress).not.toHaveBeenCalled();
    expect(harness.openSettings).not.toHaveBeenCalled();
    expect(harness.alert).toHaveBeenCalledWith(
      "Connect reference",
      expect.any(String),
      expect.any(Array),
    );
    act(() => harness.alert.mock.calls[0]![2][1].onPress());
    expect(harness.openSettings).toHaveBeenCalledWith(
      expect.anything(),
      "SettingsConnectServiceNew",
      { initialAddress: reference },
    );
  } finally {
    act(() => root.unmount());
  }
});
