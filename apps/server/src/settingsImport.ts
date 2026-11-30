import {
  AntigravitySettings,
  ClaudeSettings,
  ClientSettingsPatch,
  ClientSettingsSchema,
  CodexSettings,
  DefaultAppearancePreference,
  DefaultThemePreference,
  KeybindingRule,
  MAX_KEYBINDINGS_COUNT,
  ModelSelection,
  ProviderInstanceConfigMap,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  ServerSettings as ServerSettingsSchema,
  ServerSettingsPatch,
  T3SettingsImportError,
  type T3SettingsImportPreview,
  type T3SettingsImportResult,
  type T3SettingsImportSelection,
  secretSettingsFields,
} from "@t3tools/contracts";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { fxClient } from "@t3tools/provider-fx/client";
import { grokClient } from "@t3tools/provider-grok/client";
import { kiroClient } from "@t3tools/provider-kiro/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compileResolvedKeybindingRule } from "@t3tools/shared/keybindings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import { MOBILE_DEFAULT_THEME_ID } from "@t3tools/shared/themePalettes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import { expandHomePath } from "./os-jank.ts";
import * as ServerSettings from "./serverSettings.ts";

const providerSchemas = new Map<
  string,
  Schema.Codec<unknown, unknown> & { readonly fields: Readonly<Record<string, Schema.Top>> }
>([
  ["codex", CodexSettings],
  ["claudeAgent", ClaudeSettings],
  ["antigravity", AntigravitySettings],
  ...[
    cursorClient,
    grokClient,
    fxClient,
    openCodeClient,
    kiroClient,
    museClient,
    piClient,
    acpRegistryClient,
  ].map(({ driverKind, settingsSchema }) => [driverKind, settingsSchema] as const),
]);

const providerKeys = [
  "favorites",
  "providerModelPreferences",
  "defaultModelSelection",
  "fallbackModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "speechPostProcessingModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettingsPatch>;

const preferenceKeys = [
  "responseStreamingMode",
  "agentFeedback",
  "enableProviderUpdateChecks",
  "continueThreadsAfterServerUpdate",
  "keepAwakeWhileAgentsWork",
  "defaultAutoPull",
  "defaultRuntimeMode",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoSettleKeepPullRequests",
  "sidebarAutoSettleOnMerge",
  "compactIdleThreads",
  "idleCompaction",
  "snoozePresets",
  "snoozeLimitedThreads",
  "autoResumeLimitedThreads",
  "hiddenThreadTags",
  "hideTaggedThreads",
  "promptSuggestionsEnabled",
  "backgroundActivity",
  "backgroundActivityProfile",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "defaultThreadEnvMode",
  "newWorktreesStartFromOrigin",
  "worktreeSubmodules",
  "fastWorktreeCheckout",
  "addProjectBaseDirectory",
  "ghqCloneLayout",
  "threadTitleInstructions",
  "branchNamingMode",
  "branchNamePrefix",
  "branchNameInstructions",
  "removeAgentCreditsOnMerge",
  "sourceControlWritingStyle",
  "pullRequestMergeMethod",
  "reviewGuidesEnabled",
  "reviewGuideInstructions",
  "speechModelId",
  "speechAcceleration",
  "speechModelUnloadTimeout",
  "speechProjectCustomWords",
  "usagePriceOverrides",
  "usageModelAliases",
] as const satisfies ReadonlyArray<keyof ServerSettingsPatch>;

const excludedClientKeys = new Set<keyof ClientSettingsPatch>([
  "onboardingCompletedAt",
  "sidebarProjectGroupingOverrides",
  "pullRequestMergeMethodOverrides",
  "browserProfiles",
  "browserDefaultProfileId",
  "voiceMicrophone",
  "voiceMicrophones",
  "favorites",
  "providerModelPreferences",
  "loadBalancingEnabled",
  "loadBalancingWeights",
]);
const clientKeys = (
  Object.keys(ClientSettingsPatch.fields) as Array<keyof ClientSettingsPatch>
).filter((key) => !excludedClientKeys.has(key));

const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const decodeJson = Schema.decodeOption(fromLenientJson(Schema.Unknown));
const decodeServerPatch = Schema.decodeUnknownOption(ServerSettingsPatch);
const decodeClientPatch = Schema.decodeUnknownOption(ClientSettingsPatch);
const decodeProviders = Schema.decodeUnknownOption(ProviderInstanceConfigMap);
const decodeRule = Schema.decodeUnknownOption(KeybindingRule);
const decodeModelSelection = Schema.decodeUnknownOption(ModelSelection);
const isImportError = Schema.is(T3SettingsImportError);
const decodeDefaultTheme = Schema.decodeUnknownOption(DefaultThemePreference);
const decodeAppearance = Schema.decodeUnknownOption(DefaultAppearancePreference);
const decodeStoredWritingStyle = Schema.decodeUnknownOption(
  ServerSettingsSchema.fields.sourceControlWritingStyle,
);
const decodeStoredQuitMode = Schema.decodeUnknownOption(ClientSettingsSchema.fields.confirmQuit);
const asObject = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

function decodeFields<A extends object>(
  value: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
  decode: (value: unknown) => Option.Option<A>,
) {
  const patch = {} as A;
  let skipped = 0;
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = decode({ [key]: value[key] });
    if (Option.isSome(entry)) Object.assign(patch, entry.value);
    else skipped++;
  }
  return { patch, skipped };
}

function decodeProviderInstances(value: Readonly<Record<string, unknown>>) {
  const instances: Record<ProviderInstanceId, ProviderInstanceConfig> = {};
  const drivers = new Map([...providerSchemas.keys()].map((driver) => [driver, driver]));
  const rawInstances = asObject(value.providerInstances);
  const legacy = asObject(value.providers);
  let skipped =
    Number(value.providerInstances !== undefined && rawInstances === undefined) +
    Number(value.providers !== undefined && legacy === undefined);
  // Older releases stored one configuration per driver instead of a map of instances.
  const candidates = {
    ...Object.fromEntries(
      Object.entries(legacy ?? {}).map(([driver, config]) => [
        driver,
        {
          driver,
          config,
          ...(typeof asObject(config)?.enabled === "boolean"
            ? { enabled: asObject(config)?.enabled }
            : {}),
        },
      ]),
    ),
    ...rawInstances,
  };
  for (const [id, raw] of Object.entries(candidates)) {
    drivers.delete(id);
    const decoded = decodeProviders({ [id]: raw });
    const instance = Option.isSome(decoded) ? decoded.value[id as ProviderInstanceId] : undefined;
    const schema = instance && providerSchemas.get(instance.driver);
    if (!instance || !schema) {
      skipped++;
      continue;
    }
    const rawConfig = asObject(instance.config ?? {});
    if (rawConfig === undefined) {
      skipped++;
      continue;
    }
    // Keep only compatible, explicitly stored fields. Credentials stay with the original app.
    const secretFields = new Set(secretSettingsFields(schema));
    const config = Object.fromEntries(
      Object.entries(rawConfig).filter(
        ([key]) => Object.hasOwn(schema.fields, key) && !secretFields.has(key) && key !== "enabled",
      ),
    );
    if (Option.isNone(Schema.decodeOption(schema)(config))) {
      skipped++;
      continue;
    }
    const environment = instance.environment?.filter(
      (variable) =>
        !variable.sensitive && typeof variable.value === "string" && !variable.valueRedacted,
    );
    const enabled =
      instance.enabled === false || rawConfig.enabled === false
        ? false
        : (instance.enabled ??
          (typeof rawConfig.enabled === "boolean" ? rawConfig.enabled : undefined));
    instances[id as ProviderInstanceId] = {
      ...instance,
      ...(enabled === undefined ? {} : { enabled }),
      config,
      ...(environment === undefined ? {} : { environment }),
    };
    drivers.set(id, instance.driver);
  }
  // Text generator profiles have their own credentials and are not migrated.
  for (const id of Object.keys(asObject(value.textGenerators) ?? {})) drivers.delete(id);
  return { instances, drivers, skipped };
}

export class SettingsImport extends Context.Service<
  SettingsImport,
  {
    readonly inspect: (
      directory?: string,
    ) => Effect.Effect<T3SettingsImportPreview | null, T3SettingsImportError>;
    readonly apply: (
      input: T3SettingsImportSelection,
    ) => Effect.Effect<T3SettingsImportResult, T3SettingsImportError>;
  }
>()("t3/settingsImport") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const keybindings = yield* Keybindings.Keybindings;
  const themes = yield* EnvironmentTheme.EnvironmentThemeService;
  const permit = yield* Semaphore.make(1);
  const sourceNames = [
    "settings.json",
    "client-settings.json",
    "keybindings.json",
    "themes",
    "statev2.sqlite",
  ];

  const isInside = (directory: string, target: string) => {
    const relative = path.relative(directory, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const canonicalPath = Effect.fn("SettingsImport.canonicalPath")(function* (file: string) {
    const target = yield* resolveSymlinkTarget(file).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    return yield* fs.realPath(target).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          fs.realPath(path.dirname(target)).pipe(
            Effect.map((directory) => path.join(directory, path.basename(target))),
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.succeed(target),
            ),
          ),
      ),
    );
  });

  const hasSource = Effect.fn("SettingsImport.hasSource")(function* (directory: string) {
    for (const name of sourceNames) {
      if (yield* fs.exists(path.join(directory, name))) return true;
    }
    return false;
  });
  const resolveSource = Effect.fn("SettingsImport.resolveSource")(
    function* (directory: string | undefined) {
      // A dev run only reads a deliberately selected fixture/source, never the live default home.
      if (directory === undefined && config.devUrl !== undefined) return null;
      const requested = path.resolve(
        directory === undefined
          ? path.join(home, ".t3")
          : yield* expandHomePath(directory).pipe(
              Effect.provideService(HostProcess.HomeDirectory, home),
              Effect.provideService(Path.Path, path),
            ),
      );
      const nested = path.join(requested, "userdata");
      const candidate = (yield* hasSource(nested))
        ? nested
        : (yield* hasSource(requested))
          ? requested
          : null;
      if (candidate === null) return null;
      const source = yield* fs.realPath(candidate);
      const destination = yield* fs.realPath(config.stateDir);
      if (isInside(source, destination))
        return yield* new T3SettingsImportError({ reason: "same-directory" });
      // Settings writers preserve symlinks. A different home can still share the source files.
      const sourcePaths = new Set(
        yield* Effect.forEach(sourceNames, (name) => canonicalPath(path.join(source, name))),
      );
      for (const file of [
        config.settingsPath,
        config.keybindingsConfigPath,
        config.environmentThemesDir,
        path.join(destination, "client-settings.json"),
      ]) {
        const target = yield* canonicalPath(file);
        if (sourcePaths.has(target) || isInside(source, target)) {
          return yield* new T3SettingsImportError({ reason: "same-directory" });
        }
      }
      return source;
    },
    Effect.mapError((error) =>
      isImportError(error) ? error : new T3SettingsImportError({ reason: "unreadable" }),
    ),
  );

  const readJson = Effect.fn("SettingsImport.readJson")(function* (file: string) {
    const result = yield* fs.stat(file).pipe(Effect.result);
    if (result._tag === "Failure")
      return { value: undefined, skipped: result.failure.reason._tag === "NotFound" ? 0 : 1 };
    if (result.success.type !== "File" || Number(result.success.size) > MAX_CONFIG_BYTES) {
      return { value: undefined, skipped: 1 };
    }
    const raw = yield* fs.readFileString(file).pipe(Effect.option);
    const decoded = Option.flatMap(raw, decodeJson);
    return { value: Option.getOrUndefined(decoded), skipped: Option.isNone(decoded) ? 1 : 0 };
  });

  const readSource = Effect.fn("SettingsImport.readSource")(function* (directory: string) {
    const rawServer = yield* readJson(path.join(directory, "settings.json"));
    const rawClient = yield* readJson(path.join(directory, "client-settings.json"));
    const rawKeybindings = yield* readJson(path.join(directory, "keybindings.json"));
    const server = asObject(rawServer.value) ?? {};
    const clientDocument = asObject(rawClient.value) ?? {};
    const wrapped = Object.hasOwn(clientDocument, "settings");
    const client = wrapped ? (asObject(clientDocument.settings) ?? {}) : clientDocument;
    const serverShapeSkipped = Number(
      rawServer.value !== undefined && asObject(rawServer.value) === undefined,
    );
    const clientShapeSkipped =
      Number(rawClient.value !== undefined && asObject(rawClient.value) === undefined) +
      Number(wrapped && asObject(clientDocument.settings) === undefined);
    const providerValues = { ...server };
    // Model favorites moved from client storage to the environment. Never trigger legacy
    // client migration to other connected environments as a side effect of importing UI settings.
    for (const key of ["favorites", "providerModelPreferences"] as const) {
      if (providerValues[key] == null) {
        delete providerValues[key];
        if (Object.hasOwn(client, key)) providerValues[key] = client[key];
      }
    }
    const providerSettings = decodeFields(providerValues, providerKeys, decodeServerPatch);
    if (Object.hasOwn(server, "textGenerationModelSelection")) {
      const selection = decodeModelSelection(server.textGenerationModelSelection);
      if (Option.isSome(selection)) {
        providerSettings.patch = {
          ...providerSettings.patch,
          textGenerationModelSelection: selection.value,
        };
      } else providerSettings.skipped++;
    }
    const providers = decodeProviderInstances(server);
    const legacyWritingStyle =
      typeof server.sourceControlWritingStyle === "string"
        ? decodeStoredWritingStyle(server.sourceControlWritingStyle)
        : Option.none();
    const preferences = decodeFields(
      Option.isSome(legacyWritingStyle)
        ? { ...server, sourceControlWritingStyle: legacyWritingStyle.value }
        : server,
      preferenceKeys,
      decodeServerPatch,
    );
    const projectDirectory = preferences.patch.addProjectBaseDirectory;
    if (projectDirectory) {
      const resolved = path.resolve(
        yield* expandHomePath(projectDirectory).pipe(
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.HomeDirectory, home),
        ),
      );
      const canonical = yield* fs.realPath(resolved).pipe(Effect.option);
      const sourceHome =
        path.basename(directory) === "userdata" ? path.dirname(directory) : directory;
      const relative = Option.isSome(canonical) ? path.relative(sourceHome, canonical.value) : "";
      const outsideSource =
        relative !== "" &&
        (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
      if (
        !outsideSource ||
        !(yield* fs.stat(resolved).pipe(
          Effect.map((stat) => stat.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ))
      ) {
        const { addProjectBaseDirectory: _directory, ...rest } = preferences.patch;
        preferences.patch = rest;
        preferences.skipped++;
      }
    }
    const legacyQuitMode =
      typeof client.confirmQuit === "boolean"
        ? decodeStoredQuitMode(client.confirmQuit)
        : Option.none();
    const clientSettings = decodeFields(
      Option.isSome(legacyQuitMode) ? { ...client, confirmQuit: legacyQuitMode.value } : client,
      clientKeys,
      decodeClientPatch,
    );
    const rules: KeybindingRule[] = [];
    let skippedRules = 0;
    if (Array.isArray(rawKeybindings.value)) {
      for (const raw of rawKeybindings.value) {
        const rule = decodeRule(raw);
        if (
          Option.isSome(rule) &&
          compileResolvedKeybindingRule(rule.value) &&
          rules.length < MAX_KEYBINDINGS_COUNT
        )
          rules.push(rule.value);
        else skippedRules++;
      }
    } else if (rawKeybindings.value !== undefined) skippedRules++;
    const importedThemes = yield* EnvironmentTheme.readPublishedThemes(
      path.join(directory, "themes"),
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs));
    const themeFiles = yield* fs
      .readDirectory(path.join(directory, "themes"))
      .pipe(Effect.orElseSucceed(() => []));
    const skippedThemes = Math.max(
      0,
      themeFiles.filter((name) => name.endsWith(".json")).length - importedThemes.length,
    );
    const savedTheme = Option.getOrUndefined(decodeDefaultTheme(server.defaultTheme));
    // An empty default recorded with a timestamp means an explicit reset to the stock theme.
    const defaultTheme =
      (savedTheme === "" || server.defaultTheme === undefined) &&
      typeof server.defaultThemeSetAt === "string" &&
      server.defaultThemeSetAt.length > 0 &&
      server.defaultThemeSetAt.length <= 64
        ? MOBILE_DEFAULT_THEME_ID
        : savedTheme;
    const appearance = Option.getOrUndefined(decodeAppearance(server.defaultAppearance));
    const hasHistory = yield* fs
      .exists(path.join(directory, "statev2.sqlite"))
      .pipe(Effect.orElseSucceed(() => false));
    const categories: T3SettingsImportPreview["categories"] = [
      {
        category: "providers",
        count: Object.keys(providers.instances).length + Object.keys(providerSettings.patch).length,
        skipped:
          providers.skipped + providerSettings.skipped + rawServer.skipped + serverShapeSkipped,
      },
      {
        category: "preferences",
        count: Object.keys(preferences.patch).length,
        skipped: preferences.skipped + rawServer.skipped + serverShapeSkipped,
      },
      {
        category: "client",
        count: Object.keys(clientSettings.patch).length,
        skipped: clientSettings.skipped + rawClient.skipped + clientShapeSkipped,
      },
      {
        category: "keybindings",
        count: rules.length,
        skipped: skippedRules + rawKeybindings.skipped,
      },
      {
        category: "themes",
        count: importedThemes.length + Number(Boolean(defaultTheme) || Boolean(appearance)),
        skipped: skippedThemes,
      },
    ];
    return {
      preview: { directory, hasHistory, categories },
      providers: providers.instances,
      providerDrivers: providers.drivers,
      providerPatch: providerSettings.patch,
      preferences: preferences.patch,
      clientSettings: clientSettings.patch,
      rules,
      themes: importedThemes,
      defaultTheme,
      appearance,
    };
  });

  const inspect = Effect.fn("SettingsImport.inspect")(function* (directory?: string) {
    const source = yield* resolveSource(directory);
    return source === null ? null : (yield* readSource(source)).preview;
  });

  const apply = Effect.fn("SettingsImport.apply")(function* (input: T3SettingsImportSelection) {
    const source = yield* resolveSource(input.directory);
    if (source === null) return yield* new T3SettingsImportError({ reason: "not-found" });
    const imported = yield* readSource(source);
    const selected = new Set(input.categories);
    const results: Array<T3SettingsImportResult["categories"][number]> = [];
    for (const category of imported.preview.categories) {
      if (!selected.has(category.category)) continue;
      if (category.count === 0) {
        results.push({ ...category, failed: false });
        continue;
      }
      if (category.category === "themes") {
        let count = 0;
        let failed = false;
        for (const { id, background: _background, ...theme } of imported.themes) {
          const saved = yield* themes.importTheme(id, theme).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (saved) count++;
          else failed = true;
        }
        const appearance = imported.appearance || undefined;
        const selection = imported.defaultTheme
          ? themes.apply({
              themeId: imported.defaultTheme,
              ...(appearance === undefined ? {} : { appearance }),
            })
          : appearance === undefined
            ? undefined
            : themes.apply({ appearance });
        if (selection !== undefined) {
          const saved = yield* selection.pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (saved) count++;
          else failed = true;
        }
        results.push({ ...category, count, failed });
        continue;
      }
      const run = Effect.gen(function* () {
        switch (category.category) {
          case "providers": {
            return yield* settings.importProviderSettings({
              sourceDrivers: imported.providerDrivers,
              patch: {
                ...imported.providerPatch,
                ...(Object.keys(imported.providers).length === 0
                  ? {}
                  : { providerInstances: imported.providers }),
              },
            });
          }
          case "preferences":
            yield* settings.updateSettings(imported.preferences);
            break;
          case "keybindings":
            yield* keybindings.importKeybindingRules(imported.rules);
            break;
          case "client":
            break;
        }
        return 0;
      });
      const saved = yield* run.pipe(Effect.option);
      const skipped = category.skipped + Option.getOrElse(saved, () => 0);
      results.push({
        ...category,
        skipped,
        failed: Option.isNone(saved),
        count: Option.isSome(saved) ? category.count - saved.value : 0,
      });
    }
    return {
      categories: results,
      clientSettings: selected.has("client") ? imported.clientSettings : {},
    };
  }, permit.withPermits(1));

  return SettingsImport.of({ inspect, apply });
});

export const layer = Layer.effect(SettingsImport, make);
