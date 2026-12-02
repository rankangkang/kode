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
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Alert: { alert: harness.alert },
  Linking: { openSettings: vi.fn() },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useIsFocused: () => true,
}));
vi.mock("expo-camera", () => ({
  useCameraPermissions: () => [null, async () => ({ granted: true, canAskAgain: true })],
}));
vi.mock("expo-clipboard", () => ({
  getStringAsync: async () => harness.clipboard,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "instances" ? harness.instances : true),
}));
vi.mock("../../connection/connect", () => ({
  connectManagement: {
    instances: "instances",
    managementAvailable: "available",
    discover: "discover",
    add: "add",
    select: "select",
  },
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../cloud/kodeConnectAuth", () => ({
  runConnectCommand: harness.command,
  cancelConnectSignIn: vi.fn(),
  signInConnect: vi.fn(),
  mobileConnectRedirectUri: () => "example://callback",
}));
vi.mock("../connection/ConnectionQrScanCard", () => ({
  ConnectionQrScanCard: ({ onScan }: { onScan: (result: { data: string }) => void }) => (
    <button onClick={() => onScan({ data: harness.scan })}>Read QR</button>
  ),
}));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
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
    <button disabled={disabled || loading} onClick={onPress}>
      {label}
    </button>
  ),
}));

import { ConnectManagement } from "./ConnectManagement";

function mount() {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ConnectManagement />));
  return {
    container,
    async click(label: string) {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      );
      expect(button, label).toBeDefined();
      await act(async () => button!.click());
    },
    dispose() {
      act(() => root.unmount());
    },
  };
}

beforeEach(() => {
  harness.command.mockReset();
  harness.alert.mockReset();
});

it("scans a service reference, then waits for review and confirmation", async () => {
  const origin = "https://new.example.test";
  const service = {
    discovery: { serviceId: origin, signingIdentity: { keyId: "fixture-key" } },
    version: { authentication: { issuer: origin } },
  };
  harness.scan = `${origin}/#kode-connect-service`;
  harness.command.mockResolvedValue(service);
  const screen = mount();
  try {
    await screen.click("Add Connect service");
    await screen.click("Scan QR code");
    await screen.click("Read QR");
    expect(harness.command).not.toHaveBeenCalled();
    await screen.click("Review service");
    expect(harness.command).toHaveBeenCalledWith("discover", { origin, platform: "mobile" });
    expect(screen.container.textContent).toContain("Confirm service identity");
    await screen.click("Confirm and add");
    expect(harness.command).toHaveBeenCalledWith("add", {
      name: "new.example.test",
      service,
      platform: "mobile",
    });
  } finally {
    screen.dispose();
  }
});

it("pastes a host reference and only shows matching authorized records", async () => {
  harness.clipboard = "https://connect.example.test/#kode-connect-environment=host-1";
  const screen = mount();
  try {
    await screen.click("Add Connect service");
    await screen.click("Paste");
    await screen.click("Find host");
    expect(screen.container.textContent).toContain("First host");
    expect(screen.container.textContent).not.toContain("Second host");
    expect(harness.command).not.toHaveBeenCalled();
    await screen.click("Show all services");
    expect(screen.container.textContent).toContain("Second host");
  } finally {
    screen.dispose();
  }
});
