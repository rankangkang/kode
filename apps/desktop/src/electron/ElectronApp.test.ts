import { assert, describe, it } from "@effect/vitest";
import { beforeEach, vi } from "vite-plus/test";

import desktopPackageJson from "../../package.json" with { type: "json" };

const { getSystemLocaleMock, getUserDefaultMock } = vi.hoisted(() => ({
  getSystemLocaleMock: vi.fn(() => "en-GB"),
  getUserDefaultMock: vi.fn((_key: string) => false),
}));

vi.mock("electron", () => ({
  app: {
    getSystemLocale: getSystemLocaleMock,
  },
  systemPreferences: {
    getUserDefault: getUserDefaultMock,
  },
}));

import * as ElectronApp from "./ElectronApp.ts";

describe("ElectronApp", () => {
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
  });

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });

  it("reports the app manifest version when Electron runs unpackaged", () => {
    assert.strictEqual(
      ElectronApp.resolveAppVersion({
        isPackaged: false,
        getVersion: () => "44.13.3",
      }),
      desktopPackageJson.version,
    );
    assert.strictEqual(
      ElectronApp.resolveAppVersion({
        isPackaged: true,
        getVersion: () => "0.1.18-nightly.1",
      }),
      "0.1.18-nightly.1",
    );
  });
});
