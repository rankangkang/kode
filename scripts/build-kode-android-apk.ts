#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- standalone release helper; runs before any Effect runtime.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("..", import.meta.url)));
const MOBILE_ROOT = NodePath.join(REPO_ROOT, "apps/mobile");
const MAX_VERSION_CODE = 2_100_000_000;
const DEFAULT_ABIS = "armeabi-v7a,arm64-v8a";
const USAGE =
  "Usage: node scripts/build-kode-android-apk.ts --version <version> --output <apk> [--version-code <code>] [--abis <list>]";

export function resolveAndroidVersionCode(
  version: string,
  explicit?: string,
  today: string = new Date().toISOString().slice(0, 10),
): number {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid Android release version: ${version}`);
  }
  if (explicit !== undefined) {
    if (!/^\d+$/.test(explicit)) throw new Error(`Invalid Android versionCode: ${explicit}`);
    const value = Number(explicit);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_VERSION_CODE) {
      throw new Error(`Android versionCode must be between 1 and ${MAX_VERSION_CODE}.`);
    }
    return value;
  }

  const dated = /-(?:nightly|preview)\.(\d{8})\.(\d+)$/.exec(version);
  if (dated) {
    const date = dated[1];
    const run = dated[2];
    if (date !== undefined && run !== undefined) {
      const code = Number(date) * 100 + Number(run);
      if (!Number.isSafeInteger(code) || code < 1 || code > MAX_VERSION_CODE) {
        throw new Error(`Cannot derive an Android versionCode from ${version}.`);
      }
      return code;
    }
  }

  // Stable versions have no date; the day's last slot keeps them above same-day nightlies.
  return Number(today.replaceAll("-", "")) * 100 + 99;
}

export function patchAndroidReleaseGradle(source: string, versionCode: number): string {
  const versionPattern = /^(\s*versionCode )\d+$/m;
  if (!versionPattern.test(source)) {
    throw new Error("Generated android/app/build.gradle has no versionCode.");
  }
  let patched = source.replace(versionPattern, `$1${versionCode}`);

  const debugSigningConfig = `        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }`;
  if (!patched.includes(debugSigningConfig)) {
    throw new Error("Generated android/app/build.gradle has no debug signingConfig to extend.");
  }
  patched = patched.replace(
    debugSigningConfig,
    `${debugSigningConfig}
        release {
            storeFile file(System.getenv("KODE_ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("KODE_ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("KODE_ANDROID_KEY_ALIAS")
            keyPassword System.getenv("KODE_ANDROID_KEY_PASSWORD")
        }`,
  );

  const buildTypes = /(\n    buildTypes \{\n)([\s\S]*?)(\n    \})/.exec(patched);
  const buildTypesOpening = buildTypes?.[1];
  const buildTypesBody = buildTypes?.[2];
  const buildTypesClosing = buildTypes?.[3];
  if (
    buildTypes === null ||
    buildTypesOpening === undefined ||
    buildTypesBody === undefined ||
    buildTypesClosing === undefined
  ) {
    throw new Error("Generated android/app/build.gradle has no buildTypes block.");
  }
  const releaseBlock = /(\n        release \{\n)([\s\S]*?)(\n        \})/.exec(buildTypesBody);
  const releaseOpening = releaseBlock?.[1];
  const releaseBody = releaseBlock?.[2];
  const releaseClosing = releaseBlock?.[3];
  if (
    releaseBlock === null ||
    releaseOpening === undefined ||
    releaseBody === undefined ||
    releaseClosing === undefined
  ) {
    throw new Error("Generated android/app/build.gradle has no release buildType.");
  }
  const updatedBody = releaseBody.replace(
    /signingConfig signingConfigs\.debug/,
    "signingConfig signingConfigs.release",
  );
  if (updatedBody === releaseBody) {
    throw new Error("Generated release buildType does not use the default signingConfig.");
  }
  const updatedBuildTypesBody = buildTypesBody.replace(
    `${releaseOpening}${releaseBody}${releaseClosing}`,
    `${releaseOpening}${updatedBody}${releaseClosing}`,
  );
  patched = patched.replace(
    `${buildTypesOpening}${buildTypesBody}${buildTypesClosing}`,
    `${buildTypesOpening}${updatedBuildTypesBody}${buildTypesClosing}`,
  );
  return patched;
}

interface ScriptOptions {
  readonly version: string;
  readonly output: string;
  readonly versionCode?: string;
  readonly abis?: string;
}

function parseArgs(argv: ReadonlyArray<string>): ScriptOptions {
  const values: Record<string, string> = {};
  const flags = new Set(["--version", "--output", "--version-code", "--abis"]);
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === undefined || value === undefined || !flags.has(flag)) throw new Error(USAGE);
    values[flag.slice(2)] = value;
  }
  const version = values.version;
  const output = values.output;
  if (!version || !output) throw new Error(USAGE);
  const versionCode = values["version-code"];
  const abis = values.abis;
  return {
    version,
    output,
    ...(versionCode !== undefined ? { versionCode } : {}),
    ...(abis !== undefined ? { abis } : {}),
  };
}

function run(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnSyncOptions = {},
) {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? "unknown"}.`);
  }
}

function resolveVp() {
  const localVp = NodePath.join(REPO_ROOT, "node_modules/.bin/vp");
  return NodeFS.existsSync(localVp) ? localVp : "vp";
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const version = options.version;
  const versionCode = resolveAndroidVersionCode(version, options.versionCode);
  const abis = options.abis ?? DEFAULT_ABIS;
  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!androidHome) throw new Error("ANDROID_HOME or ANDROID_SDK_ROOT is required.");

  const keystorePath = process.env.KODE_ANDROID_KEYSTORE_PATH;
  if (!keystorePath || !NodeFS.existsSync(keystorePath)) {
    throw new Error("KODE_ANDROID_KEYSTORE_PATH must point to the release keystore.");
  }
  const keystorePassword = process.env.KODE_ANDROID_KEYSTORE_PASSWORD;
  if (!keystorePassword) throw new Error("KODE_ANDROID_KEYSTORE_PASSWORD is required.");
  const keyAlias = process.env.KODE_ANDROID_KEY_ALIAS || "kode";
  const keyPassword = process.env.KODE_ANDROID_KEY_PASSWORD || keystorePassword;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    APP_VARIANT: "production",
    CI: "1",
    EXPO_NO_GIT_STATUS: "1",
    NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=8192",
    ORG_GRADLE_PROJECT_reactNativeArchitectures: abis,
    KODE_ANDROID_KEYSTORE_PATH: keystorePath,
    KODE_ANDROID_KEYSTORE_PASSWORD: keystorePassword,
    KODE_ANDROID_KEY_ALIAS: keyAlias,
    KODE_ANDROID_KEY_PASSWORD: keyPassword,
    T3CODE_MOBILE_VERSION: version,
  };

  console.log(`Prebuilding Kode Android ${version} (versionCode ${versionCode}, ABIs ${abis})...`);
  run(
    resolveVp(),
    ["exec", "expo", "prebuild", "--clean", "--platform", "android", "--no-install"],
    { cwd: MOBILE_ROOT, env },
  );

  const androidDir = NodePath.join(MOBILE_ROOT, "android");
  const buildGradlePath = NodePath.join(androidDir, "app/build.gradle");
  const generatedGradle = NodeFS.readFileSync(buildGradlePath, "utf8");
  if (!generatedGradle.includes(`versionName "${version}"`)) {
    throw new Error(`Prebuild did not set versionName to ${version}.`);
  }
  NodeFS.writeFileSync(buildGradlePath, patchAndroidReleaseGradle(generatedGradle, versionCode));

  console.log("Building signed release APK...");
  run(
    NodePath.join(androidDir, "gradlew"),
    [
      ":app:assembleRelease",
      "--no-daemon",
      "-x",
      "lintVitalAnalyzeRelease",
      "-x",
      "lintVitalRelease",
      `-PreactNativeArchitectures=${abis}`,
    ],
    { cwd: androidDir, env },
  );

  const apkPath = NodePath.join(androidDir, "app/build/outputs/apk/release/app-release.apk");
  if (!NodeFS.existsSync(apkPath)) throw new Error(`Gradle did not produce ${apkPath}.`);
  const output = NodePath.resolve(options.output);
  NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
  NodeFS.copyFileSync(apkPath, output);
  const bytes = NodeFS.readFileSync(output);
  const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  console.log(`Kode Android APK: ${output}`);
  console.log(`Size: ${bytes.length} bytes`);
  console.log(`SHA-256: ${sha256}`);
}

const entry = process.argv[1];
if (entry && NodePath.resolve(entry) === NodeURL.fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
