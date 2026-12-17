import { describe, expect, it } from "vite-plus/test";

import { patchAndroidReleaseGradle, resolveAndroidVersionCode } from "./build-kode-android-apk.ts";

describe("Kode Android release build", () => {
  it("derives a monotonically increasing versionCode from release versions", () => {
    expect(resolveAndroidVersionCode("0.1.17-nightly.20261217.40")).toBe(2026121740);
    expect(resolveAndroidVersionCode("0.1.17-nightly.20261217.41")).toBe(2026121741);
    expect(resolveAndroidVersionCode("0.1.17-nightly.20261218.42")).toBe(2026121842);
    expect(resolveAndroidVersionCode("0.1.17-preview.20261217.99")).toBe(2026121799);
    expect(resolveAndroidVersionCode("0.1.17", undefined, "2026-12-17")).toBe(2026121799);
    expect(resolveAndroidVersionCode("0.1.17-nightly.20261217.40", "123")).toBe(123);
  });

  it("rejects invalid versionCodes", () => {
    expect(() => resolveAndroidVersionCode("v0.1.17")).toThrow();
    expect(() => resolveAndroidVersionCode("0.1.17-")).toThrow();
    expect(() => resolveAndroidVersionCode("0.1.17", "0")).toThrow();
    expect(() => resolveAndroidVersionCode("0.1.17", "2100000001")).toThrow();
    expect(() => resolveAndroidVersionCode("0.1.17", "abc")).toThrow();
  });

  it("adds a release signingConfig without changing the debug signingConfig", () => {
    const source = `android {
    defaultConfig {
        applicationId 'com.cmkk.kode'
        versionCode 1
        versionName "0.1.17-nightly.20261217.40"
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled true
        }
    }
}
`;
    const patched = patchAndroidReleaseGradle(source, 2026121740);

    expect(patched).toContain("versionCode 2026121740");
    expect(patched).toContain('storeFile file(System.getenv("KODE_ANDROID_KEYSTORE_PATH"))');
    expect(patched).toContain('storePassword System.getenv("KODE_ANDROID_KEYSTORE_PASSWORD")');
    expect(patched.match(/signingConfig signingConfigs\.debug/g)).toHaveLength(1);
    expect(patched.match(/signingConfig signingConfigs\.release/g)).toHaveLength(1);
    expect(patched.indexOf("signingConfig signingConfigs.debug")).toBeLessThan(
      patched.indexOf("signingConfig signingConfigs.release"),
    );
  });
});
