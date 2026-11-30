import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, ServerSettingsPatch } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as SettingsImport from "./settingsImport.ts";

const decodePatchJson = Schema.decodeEffect(Schema.fromJsonString(ServerSettingsPatch));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("T3 Code settings import", (it) => {
  it.effect(
    "imports selected compatible settings, merges providers and shortcuts, and leaves the original data untouched",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "kode-settings-import-" }),
        );
        const source = path.join(home, ".t3", "userdata");
        const destination = path.join(home, ".kode");
        yield* fs.makeDirectory(path.join(source, "themes"), { recursive: true });
        const sourceSettings = `{
        "providerInstances": {
          "codex_work": {"driver":"codex","displayName":"Work","config":{"homePath":"~/.codex-work","unknownField":true},"environment":[{"name":"PLAIN_VAR","value":"from-source","sensitive":false},{"name":"API_TOKEN","value":"source-test-secret","sensitive":true}]},
          "conflict_profile": {"driver":"claudeAgent","config":{}},
          "unknown_driver": {"driver":"futureDriver","config":{}}
        },
        "defaultModelSelection":{"instanceId":"codex_work","model":"example-model","options":[]},
        "fallbackModelSelection":{"instanceId":"conflict_profile","model":"claude-model"},
        "reviewGuideModelSelection":{"instanceId":"unknown_driver","model":"future-model"},
        "branchNamePrefix":"feature",
        "responseStreamingMode":"future-mode",
        "observability":{"otlpTracesUrl":"https://not-imported.invalid"},
        "guestSharingEnabled":true,
        "defaultTheme":"nightfall",
        "defaultAppearance":"dark",
        "worktreesDirectory":"shared-worktrees"
      }`;
        yield* fs.writeFileString(path.join(source, "settings.json"), sourceSettings);
        yield* fs.writeFileString(
          path.join(source, "client-settings.json"),
          '{"settings":{"language":"zh-CN","fontSizeInterface":15,"fontSizeCode":500,"onboardingCompletedAt":"old-install"}}',
        );
        yield* fs.writeFileString(
          path.join(source, "keybindings.json"),
          '[{"command":"chat.new","key":"mod+shift+u"},{"command":"unknown.command","key":"mod+k"}]',
        );
        yield* fs.writeFileString(
          path.join(source, "themes", "nightfall.json"),
          '{"name":"Nightfall","appearance":"dark","canvas":"#151820","accent":"#7aa2f7"}',
        );
        yield* fs.writeFileString(path.join(source, "statev2.sqlite"), "history not copied");
        const layer = SettingsImport.layer.pipe(
          Layer.provideMerge(EnvironmentTheme.layer),
          Layer.provideMerge(Keybindings.layer),
          Layer.provideMerge(ServerSettings.layer),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(ServerConfig.layerTest(home, destination)),
        );
        yield* Effect.gen(function* () {
          const importer = yield* SettingsImport.SettingsImport;
          const server = yield* ServerSettings.ServerSettingsService;
          const config = yield* ServerConfig.ServerConfig;
          const keys = yield* Keybindings.Keybindings;
          const themes = yield* EnvironmentTheme.EnvironmentThemeService;
          const existing = yield* decodePatchJson(
            `{"providerInstances":{"codex_work":{"driver":"codex","config":{"launchArgs":"--existing"},"environment":[{"name":"API_TOKEN","value":"target-test-secret","sensitive":true}]},"codex_other":{"driver":"codex","config":{}},"conflict_profile":{"driver":"codex","config":{}}},"fallbackModelSelection":{"instanceId":"codex_other","model":"existing-model"},"branchNamePrefix":"kode"}`,
          );
          yield* server.updateSettings(existing);
          yield* keys.upsertKeybindingRule({ command: "chat.new", key: "mod+shift+y" });
          yield* keys.upsertKeybindingRule({ command: "terminal.split", key: "mod+alt+u" });
          const preview = yield* importer.inspect();
          assert.equal(preview?.directory, source);
          assert.isTrue(preview?.hasHistory);
          assert.deepEqual(
            preview?.categories.find(({ category }) => category === "providers"),
            { category: "providers", count: 5, skipped: 1 },
          );
          const result = yield* importer.apply({
            directory: path.join(home, ".t3"),
            categories: ["providers", "preferences", "client", "keybindings", "themes"],
          });
          assert.isTrue(result.categories.every(({ failed }) => !failed));
          assert.deepEqual(
            result.categories.find(({ category }) => category === "providers"),
            {
              category: "providers",
              count: 2,
              skipped: 4,
              failed: false,
            },
          );
          assert.deepEqual(result.clientSettings, { language: "zh-CN", fontSizeInterface: 15 });
          const imported = yield* server.getSettings;
          assert.equal(imported.branchNamePrefix, "feature");
          assert.equal(imported.responseStreamingMode, "paragraph");
          assert.equal(imported.worktreesDirectory, "");
          assert.isFalse(imported.guestSharingEnabled);
          assert.equal(imported.observability.otlpTracesUrl, "");
          assert.equal(imported.defaultModelSelection?.instanceId, "codex_work");
          assert.equal(imported.fallbackModelSelection?.instanceId, "codex_other");
          assert.isNull(imported.reviewGuideModelSelection);
          assert.equal(
            imported.providerInstances[ProviderInstanceId.make("conflict_profile")]?.driver,
            "codex",
          );
          const provider = imported.providerInstances[ProviderInstanceId.make("codex_work")];
          assert.deepEqual(provider?.config, {
            launchArgs: "--existing",
            homePath: "~/.codex-work",
          });
          assert.deepInclude(provider?.environment ?? [], {
            name: "API_TOKEN",
            value: "target-test-secret",
            sensitive: true,
            valueRedacted: true,
          });
          assert.deepInclude(provider?.environment ?? [], {
            name: "PLAIN_VAR",
            value: "from-source",
            sensitive: false,
          });
          assert.exists(imported.providerInstances[ProviderInstanceId.make("codex_other")]);
          assert.isUndefined(imported.providerInstances[ProviderInstanceId.make("unknown_driver")]);
          const shortcuts = yield* fs.readFileString(config.keybindingsConfigPath);
          assert.include(shortcuts, "mod+shift+u");
          assert.include(shortcuts, "mod+alt+u");
          assert.notInclude(shortcuts, "mod+shift+y");
          assert.equal((yield* themes.current)[0]?.id, "nightfall");
          assert.equal(imported.defaultTheme, "nightfall");
          assert.equal(imported.defaultAppearance, "dark");
          assert.equal(
            yield* fs.readFileString(path.join(source, "settings.json")),
            sourceSettings,
          );
          assert.equal(
            yield* fs.readFileString(path.join(source, "statev2.sqlite")),
            "history not copied",
          );
          assert.isFalse(yield* fs.exists(config.dbPath));
          const same = yield* importer.inspect(config.stateDir).pipe(Effect.flip);
          assert.equal(same.reason, "same-directory");
          yield* fs.writeFileString(
            path.join(source, "settings.json"),
            '{"defaultThemeSetAt":"2026-01-01T00:00:00.000Z"}',
          );
          yield* importer.apply({ directory: source, categories: ["themes"] });
          assert.equal((yield* server.getSettings).defaultTheme, "");
        }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.HomeDirectory, home));
      }),
  );
  it.effect(
    "imports legacy model preferences only into the selected server's provider category",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "kode-settings-import-legacy-" });
        const source = path.join(root, "source");
        yield* fs.makeDirectory(source);
        yield* fs.writeFileString(
          path.join(source, "settings.json"),
          JSON.stringify({
            providers: { claudeAgent: { enabled: true } },
            favorites: null,
            textGenerationModelSelection: { provider: "claudeAgent", model: "legacy-model" },
            sourceControlWritingStyle: "Write short summaries",
          }),
        );
        const favorites = [
          { provider: ProviderInstanceId.make("claudeAgent"), model: "legacy-model" },
        ];
        const providerModelPreferences = {
          claudeAgent: { hiddenModels: ["hidden"], modelOrder: ["legacy-model"] },
        };
        yield* fs.writeFileString(
          path.join(source, "client-settings.json"),
          JSON.stringify({
            language: "fr",
            confirmQuit: true,
            favorites,
            providerModelPreferences,
            loadBalancingEnabled: true,
            loadBalancingWeights: { "old-environment": 100 },
          }),
        );
        yield* Effect.gen(function* () {
          const importer = yield* SettingsImport.SettingsImport;
          const settings = yield* ServerSettings.ServerSettingsService;
          const interfaceOnly = yield* importer.apply({
            directory: source,
            categories: ["client"],
          });
          assert.deepEqual(interfaceOnly.clientSettings, { language: "fr", confirmQuit: "hold" });
          assert.deepEqual((yield* settings.getSettings).favorites, []);
          const providersOnly = yield* importer.apply({
            directory: source,
            categories: ["providers"],
          });
          assert.deepEqual(providersOnly.clientSettings, {});
          const imported = yield* settings.getSettings;
          assert.deepEqual(imported.favorites, favorites);
          assert.deepEqual(imported.providerModelPreferences, providerModelPreferences);
          assert.equal(imported.textGenerationModelSelection.instanceId, "claudeAgent");
          assert.equal(imported.textGenerationModelSelection.model, "legacy-model");
          yield* importer.apply({ directory: source, categories: ["preferences"] });
          assert.deepEqual((yield* settings.getSettings).sourceControlWritingStyle, {
            mode: "custom",
            customInstructions: "Write short summaries",
            followChangeRequestTemplates: true,
          });
        }).pipe(
          Effect.provide(
            SettingsImport.layer.pipe(
              Layer.provideMerge(ServerSettings.layerTest({ favorites: [] })),
              Layer.provide(Layer.mock(Keybindings.Keybindings)({})),
              Layer.provide(Layer.mock(EnvironmentTheme.EnvironmentThemeService)({})),
              Layer.provide(ServerConfig.layerTest(root, path.join(root, "destination"))),
            ),
          ),
        );
      }),
  );
  it.effect.skipIf(!symlinksSupported)(
    "refuses configuration files shared by symlink between the two homes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "kode-settings-import-linked-" });
        const source = path.join(root, "source");
        yield* fs.makeDirectory(source);
        const sourceSettings = path.join(source, "settings.json");
        yield* fs.writeFileString(sourceSettings, '{"branchNamePrefix":"t3"}');
        yield* Effect.gen(function* () {
          const importer = yield* SettingsImport.SettingsImport;
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.symlink(sourceSettings, config.settingsPath);
          const inspected = yield* importer.inspect(source).pipe(Effect.flip);
          assert.equal(inspected.reason, "same-directory");
          const applied = yield* importer
            .apply({ directory: source, categories: ["preferences"] })
            .pipe(Effect.flip);
          assert.equal(applied.reason, "same-directory");
          assert.equal(yield* fs.readFileString(sourceSettings), '{"branchNamePrefix":"t3"}');
        }).pipe(
          Effect.provide(
            SettingsImport.layer.pipe(
              Layer.provide(Layer.mock(ServerSettings.ServerSettingsService)({})),
              Layer.provide(Layer.mock(Keybindings.Keybindings)({})),
              Layer.provide(Layer.mock(EnvironmentTheme.EnvironmentThemeService)({})),
              Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, "destination"))),
            ),
          ),
        );
      }),
  );
  it.effect(
    "does not change target settings for missing or malformed source values or unselected categories",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "kode-settings-import-invalid-" });
        const source = path.join(root, "source");
        yield* fs.makeDirectory(source);
        yield* fs.writeFileString(path.join(source, "settings.json"), "{broken");
        yield* fs.writeFileString(path.join(source, "client-settings.json"), '{"language":"fr"}');
        yield* Effect.gen(function* () {
          const importer = yield* SettingsImport.SettingsImport;
          const settings = yield* ServerSettings.ServerSettingsService;
          const result = yield* importer.apply({ directory: source, categories: ["preferences"] });
          assert.deepEqual(result.categories, [
            { category: "preferences", count: 0, skipped: 1, failed: false },
          ]);
          assert.deepEqual(result.clientSettings, {});
          assert.equal((yield* settings.getSettings).branchNamePrefix, "existing");
        }).pipe(
          Effect.provide(
            SettingsImport.layer.pipe(
              Layer.provideMerge(ServerSettings.layerTest({ branchNamePrefix: "existing" })),
              Layer.provide(Layer.mock(Keybindings.Keybindings)({})),
              Layer.provide(Layer.mock(EnvironmentTheme.EnvironmentThemeService)({})),
              Layer.provide(ServerConfig.layerTest(root, path.join(root, "destination"))),
            ),
          ),
        );
      }),
  );
});
