import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "./config.ts";
import { EditorPluginError, EditorPluginPackage, EditorPluginId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const packageJson = Schema.fromJsonString(EditorPluginPackage);
const decode = Schema.decodeUnknownEffect(packageJson);
const encode = Schema.encodeEffect(packageJson);
const isId = Schema.is(EditorPluginId);

export const makeEditorPluginStore = Effect.fn("EditorPluginStore.make")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(stateDir, "editor-plugins");
  const location = (id: string) => path.join(directory, `plugin-${id}.json`);
  const fail = (message: string) => () => new EditorPluginError({ message });
  const read = Effect.fn("EditorPluginStore.read")(function* (id: string) {
    if (!isId(id)) return yield* new EditorPluginError({ message: "Invalid editor plugin ID." });
    const contents = yield* fs
      .readFileString(location(id))
      .pipe(Effect.mapError(fail("Unable to read editor plugin.")));
    const pkg = yield* decode(contents).pipe(
      Effect.mapError(fail("Invalid installed editor plugin.")),
    );
    if (pkg.manifest.id !== id)
      return yield* new EditorPluginError({ message: "Editor plugin ID mismatch." });
    return pkg;
  });
  const list = Effect.fn("EditorPluginStore.list")(function* () {
    const names = yield* fs.readDirectory(directory).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
      Effect.mapError(fail("Unable to list editor plugins.")),
    );
    const ids = names
      .filter((name) => name.startsWith("plugin-") && name.endsWith(".json"))
      .map((name) => name.slice(7, -5))
      .filter(isId)
      .sort();
    return yield* Effect.forEach(ids, (id) => read(id).pipe(Effect.map((pkg) => pkg.manifest)));
  });
  const install = Effect.fn("EditorPluginStore.install")(function* (pkg: EditorPluginPackage) {
    const contents = yield* encode(pkg).pipe(
      Effect.mapError(fail("Invalid editor plugin package.")),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true });
        const staged = yield* fs.makeTempFileScoped({ directory, prefix: ".install-" });
        yield* fs.writeFileString(staged, contents);
        yield* fs.rename(staged, location(pkg.manifest.id));
      }),
    ).pipe(Effect.mapError(fail("Unable to install editor plugin.")));
  });
  const uninstall = Effect.fn("EditorPluginStore.uninstall")(function* (id: string) {
    if (!isId(id)) return yield* new EditorPluginError({ message: "Invalid editor plugin ID." });
    yield* fs
      .remove(location(id), { force: true })
      .pipe(Effect.mapError(fail("Unable to remove editor plugin.")));
  });
  const lock = yield* Semaphore.make(1);
  const changes = yield* SubscriptionRef.make({ id: "", revision: 0 });
  const notify = (id: string) =>
    SubscriptionRef.update(changes, (previous) => ({ id, revision: previous.revision + 1 }));
  const mutate = (id: string, write: Effect.Effect<void, EditorPluginError>) =>
    write.pipe(Effect.andThen(notify(id)), Effect.uninterruptible, lock.withPermits(1));
  return {
    read,
    list,
    install: (pkg: EditorPluginPackage) => mutate(pkg.manifest.id, install(pkg)),
    uninstall: (id: string) => mutate(id, uninstall(id)),
    manifests: SubscriptionRef.changes(changes).pipe(
      Stream.mapEffect(() => lock.withPermits(1)(list())),
    ),
    watch: (id: string) =>
      SubscriptionRef.changes(changes).pipe(
        Stream.zipWithIndex,
        Stream.filter(([event, index]) => index === 0 || event.id === id),
        Stream.mapEffect(() =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              if (!isId(id))
                return yield* new EditorPluginError({ message: "Invalid editor plugin ID." });
              const exists = yield* fs
                .exists(location(id))
                .pipe(Effect.mapError(fail("Unable to read editor plugin.")));
              return exists ? yield* read(id) : null;
            }),
          ),
        ),
      ),
  };
});

export class EditorPluginStore extends Context.Service<
  EditorPluginStore,
  Effect.Success<ReturnType<typeof makeEditorPluginStore>>
>()("t3/editorPlugins/EditorPluginStore") {}
export const layer = Layer.effect(
  EditorPluginStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* makeEditorPluginStore(config.stateDir);
  }),
);
