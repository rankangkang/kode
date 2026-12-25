import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflow from "./git/GitWorkflowService.ts";
import * as Keybindings from "./keybindings.ts";
import * as RuntimeLayer from "./orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "./project/T3ProjectFileLoader.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as SettingsImport from "./settingsImport.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";

const decodePatchJson = Schema.decodeEffect(Schema.fromJsonString(ServerSettingsPatch));
const layerUnusedProjectServices = Layer.merge(
  Layer.mock(ProjectService.ProjectService)({ inspectWorkspaceRoot: () => Effect.succeedNone }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/unused",
    scratchRoot: Effect.succeedNone,
  }),
);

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
          Layer.provide(layerUnusedProjectServices),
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
          const preview = yield* importer.inspect(undefined, true);
          assert.equal(preview?.directory, source);
          assert.isTrue(preview?.hasHistory);
          assert.deepEqual(
            preview?.categories.find(({ category }) => category === "projects"),
            {
              category: "projects",
              count: 0,
              skipped: 1,
            },
          );
          assert.deepEqual(
            preview?.categories.find(({ category }) => category === "providers"),
            { category: "providers", count: 5, skipped: 1 },
          );
          const result = yield* importer.apply({
            directory: path.join(home, ".t3"),
            categories: ["providers", "preferences", "client", "keybindings", "themes", "projects"],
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
        yield* Effect.sync(() => {
          const db = new NodeSqlite.DatabaseSync(path.join(source, "state.sqlite"));
          try {
            db.exec(`CREATE TABLE projection_projects (
              project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT,
              created_at TEXT, deleted_at TEXT
            )`);
            db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, NULL)").run(
              "legacy",
              "Legacy project",
              root,
              "2026-01-01T00:00:00.000Z",
            );
            db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, NULL)").run(
              "scratch",
              "No project",
              path.join(source, "scratch"),
              "2026-01-01T00:00:00.000Z",
            );
          } finally {
            db.close();
          }
        });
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
          const preview = yield* importer.inspect(source, true);
          assert.deepEqual(
            preview?.categories.find(({ category }) => category === "projects"),
            {
              category: "projects",
              count: 1,
              skipped: 1,
            },
          );
          assert.equal(
            preview?.projects?.find(({ id }) => id === "scratch")?.unavailableReason,
            "scratch-unavailable",
          );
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
              Layer.provide(layerUnusedProjectServices),
              Layer.provide(Layer.mock(Keybindings.Keybindings)({})),
              Layer.provide(Layer.mock(EnvironmentTheme.EnvironmentThemeService)({})),
              Layer.provide(ServerConfig.layerTest(root, path.join(root, "destination"))),
            ),
          ),
        );
      }),
  );
  it.effect(
    "imports selected project folders and recreates No project from a relocated backup without copying history",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "kode-project-import-" }),
        );
        const sourceHome = path.join(root, "custom-t3");
        const source = path.join(sourceHome, "userdata");
        const sourceDb = path.join(source, "statev2.sqlite");
        const first = path.join(root, "first");
        const existing = path.join(root, "existing");
        const archived = path.join(root, "archived");
        const deleted = path.join(root, "deleted");
        const scratch = path.join(sourceHome, "scratch");
        const container = path.join(root, "worktree-container");
        for (const directory of [source, first, existing, archived, deleted, scratch, container]) {
          yield* fs.makeDirectory(directory, { recursive: true });
        }
        yield* Effect.gen(function* () {
          const runner = yield* ProcessRunner.ProcessRunner;
          const git = (cwd: string, ...args: string[]) =>
            runner
              .run({
                command: "git",
                args: [
                  "-C",
                  cwd,
                  "-c",
                  "user.name=Fixture",
                  "-c",
                  "user.email=fixture@example.test",
                  ...args,
                ],
              })
              .pipe(
                Effect.tap((result) =>
                  Effect.sync(() => assert.equal(result.code, 0, result.stderr)),
                ),
              );
          yield* git(first, "init", "-b", "main");
          yield* fs.writeFileString(path.join(first, "README.md"), "fixture");
          yield* git(first, "add", "README.md");
          yield* git(first, "commit", "-m", "fixture");
          yield* git(root, "clone", "--bare", first, path.join(container, ".bare"));
          yield* fs.writeFileString(path.join(container, ".git"), "gitdir: ./.bare\n");
          yield* git(container, "worktree", "add", "checkout", "main");
        }).pipe(Effect.provide(ProcessRunner.layer));
        yield* Effect.sync(() => {
          const db = new NodeSqlite.DatabaseSync(sourceDb);
          try {
            db.exec(`
            CREATE TABLE projection_projects (
              project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT,
              created_at TEXT, deleted_at TEXT, has_custom_title INTEGER,
              pinned_at TEXT, archived_at TEXT
            );
            CREATE TABLE projection_threads (thread_id TEXT, project_id TEXT);
            INSERT INTO projection_threads VALUES ('old-thread', 'first');
            CREATE TABLE orchestration_command_receipts (
              command_id TEXT PRIMARY KEY, aggregate_kind TEXT, aggregate_id TEXT, status TEXT
            );
            INSERT INTO orchestration_command_receipts VALUES
              ('scratch-project:scratch', 'project', 'scratch', 'accepted');
          `);
            const insert = db.prepare(
              "INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            );
            const now = "2026-01-01T00:00:00.000Z";
            insert.run("first", "My project", first, now, null, 1, now, null);
            insert.run("existing", "Imported name", existing, now, null, 1, now, null);
            insert.run("archived", "Archived", archived, now, null, 0, null, now);
            insert.run("container", "Worktree container", container, now, null, 0, null, null);
            insert.run("deleted", "Deleted", deleted, now, now, 0, null, null);
            insert.run("scratch", "No project", scratch, now, null, 0, null, null);
            insert.run("missing", "Missing", path.join(root, "missing"), now, null, 0, null, null);
            insert.run("invalid", "Invalid", "relative/path", now, null, 0, null, null);
          } finally {
            db.close();
          }
        });
        const original = yield* fs.readFile(sourceDb);
        const backup = path.join(root, "backup", "userdata");
        yield* fs.makeDirectory(backup, { recursive: true });
        yield* fs.copyFile(sourceDb, path.join(backup, "statev2.sqlite"));
        yield* Effect.gen(function* () {
          const importer = yield* SettingsImport.SettingsImport;
          const projects = yield* ProjectService.ProjectService;
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const config = yield* ServerConfig.ServerConfig;
          const sql = yield* SqlClient.SqlClient;
          yield* projects.create({
            title: "Keep Kode name",
            workspaceRoot: existing,
            commandId: CommandId.make("existing-command"),
            projectId: ProjectId.make("existing-kode-project"),
          });
          const preview = yield* importer.inspect(backup, true);
          assert.deepEqual(
            preview?.categories.find(({ category }) => category === "projects"),
            {
              category: "projects",
              count: 3,
              skipped: 4,
            },
          );
          assert.deepEqual(
            preview?.projects?.map(({ id, isScratch, unavailableReason }) => ({
              id,
              isScratch,
              reason: unavailableReason,
            })),
            [
              { id: "archived", isScratch: false, reason: undefined },
              { id: "container", isScratch: false, reason: "folder-unavailable" },
              { id: "existing", isScratch: false, reason: "already-added" },
              { id: "first", isScratch: false, reason: undefined },
              { id: "missing", isScratch: false, reason: "folder-unavailable" },
              { id: "scratch", isScratch: true, reason: undefined },
            ],
          );
          assert.isFalse(
            (yield* importer.inspect(source))?.categories.some(
              ({ category }) => category === "projects",
            ),
          );
          yield* importer.apply({ directory: backup, categories: ["preferences"] });
          assert.lengthOf((yield* projects.snapshot).projects, 1);

          // New projects must commit display state with their creation, not in a second update.
          yield* sql`
            CREATE TRIGGER reject_partial_import BEFORE UPDATE ON projection_projects
            WHEN NEW.pinned_at IS NOT NULL AND OLD.pinned_at IS NULL
            BEGIN SELECT RAISE(ABORT, 'Unexpected second write'); END
          `;
          const result = yield* importer.apply({
            directory: backup,
            categories: ["projects"],
            projectIds: [
              ProjectId.make("first"),
              ProjectId.make("existing"),
              ProjectId.make("missing"),
              ProjectId.make("container"),
            ],
          });
          assert.deepEqual(result.categories, [
            { category: "projects", count: 1, skipped: 3, failed: false },
          ]);
          const imported = (yield* projects.snapshot).projects;
          assert.lengthOf(imported, 2);
          const newProject = imported.find((project) => project.workspaceRoot === first);
          assert.equal(newProject?.title, "My project");
          assert.exists(newProject?.pinnedAt);
          assert.isTrue(
            (yield* projects.listShells()).find((project) => project.workspaceRoot === first)
              ?.hasCustomTitle,
          );
          assert.isUndefined(imported.find((project) => project.workspaceRoot === archived));
          assert.isFalse(yield* fs.exists(path.join(config.baseDir, "scratch")));
          assert.equal(
            imported.find((project) => project.workspaceRoot === existing)?.title,
            "Keep Kode name",
          );
          assert.isFalse(yield* fs.exists(path.join(root, "missing")));
          const empty = yield* importer.apply({
            directory: backup,
            categories: ["projects"],
            projectIds: [],
          });
          assert.deepEqual(empty.categories, [
            { category: "projects", count: 0, skipped: 0, failed: false },
          ]);
          const remainder = yield* importer.apply({
            directory: backup,
            categories: ["projects"],
            projectIds: [
              ProjectId.make("archived"),
              ProjectId.make("scratch"),
              ProjectId.make("no-longer-in-source"),
            ],
          });
          assert.deepEqual(remainder.categories, [
            { category: "projects", count: 2, skipped: 1, failed: false },
          ]);
          const all = (yield* projects.snapshot).projects;
          assert.lengthOf(all, 4);
          assert.exists(all.find((project) => project.workspaceRoot === archived)?.archivedAt);
          const scratchProject = all.find(
            (project) => project.workspaceRoot === path.join(config.baseDir, "scratch"),
          );
          assert.exists(scratchProject);
          assert.isTrue(yield* folders.isScratchProject(scratchProject!.id));
          assert.isFalse(all.some((project) => project.workspaceRoot === scratch));
          const remainingPreview = yield* importer.inspect(backup, true);
          assert.equal(
            remainingPreview?.categories.find(({ category }) => category === "projects")?.count,
            0,
          );
          assert.equal(
            remainingPreview?.projects?.find(({ id }) => id === "scratch")?.unavailableReason,
            "already-added",
          );
          const repeated = yield* importer.apply({
            directory: backup,
            categories: ["projects"],
            projectIds: [
              ProjectId.make("first"),
              ProjectId.make("archived"),
              ProjectId.make("scratch"),
            ],
          });
          assert.deepEqual(repeated.categories, [
            { category: "projects", count: 0, skipped: 3, failed: false },
          ]);
          assert.lengthOf((yield* projects.snapshot).projects, 4);
          assert.deepEqual(
            yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads`,
            [{ count: 0 }],
          );
          assert.deepEqual(yield* fs.readFile(sourceDb), original);
          assert.deepEqual(yield* fs.readFile(path.join(backup, "statev2.sqlite")), original);
        }).pipe(
          Effect.provide(
            SettingsImport.layer.pipe(
              Layer.provideMerge(ManagedProjectFolders.layer),
              Layer.provideMerge(RuntimeLayer.layerProjectService),
              Layer.provideMerge(ProjectEnrichmentService.layer),
              Layer.provideMerge(RepositoryIdentityResolver.layer),
              Layer.provideMerge(ProjectFaviconResolver.layer),
              Layer.provideMerge(T3ProjectFileLoader.layer),
              Layer.provideMerge(WorkspacePaths.layer),
              Layer.provide(
                GitWorkflow.layer.pipe(
                  Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
                  Layer.provide(Layer.mock(GitManager.GitManager)({})),
                ),
              ),
              Layer.provide(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
              Layer.provideMerge(ServerSettings.layerTest()),
              Layer.provide(Layer.mock(Keybindings.Keybindings)({})),
              Layer.provide(Layer.mock(EnvironmentTheme.EnvironmentThemeService)({})),
              Layer.provideMerge(SqlitePersistence.layerMemory),
              Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, ".kode"))),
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
          yield* fs.remove(config.settingsPath);
          const sourceDb = path.join(source, "statev2.sqlite");
          yield* fs.writeFileString(sourceDb, "source database");
          yield* fs.symlink(sourceDb, config.dbPath);
          const sharedDatabase = yield* importer.inspect(source, true).pipe(Effect.flip);
          assert.equal(sharedDatabase.reason, "same-directory");
        }).pipe(
          Effect.provide(
            SettingsImport.layer.pipe(
              Layer.provide(layerUnusedProjectServices),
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
              Layer.provide(layerUnusedProjectServices),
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
