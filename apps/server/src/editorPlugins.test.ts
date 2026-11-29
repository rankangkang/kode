import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EditorPluginPackage } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { makeEditorPluginStore } from "./editorPlugins.ts";

const decodePackage = Schema.decodeEffect(EditorPluginPackage);

it.effect("installs, replaces and removes a reader in an isolated environment", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const store = yield* makeEditorPluginStore(stateDir);
    const a = yield* decodePackage({
      manifest: {
        id: "reader",
        name: "Reader",
        apiVersion: 1,
        version: "1",
        languages: ["typescript"],
        capabilities: ["document.read"],
      },
      html: "<main>A</main>",
    });
    const b = { manifest: { ...a.manifest, version: "2" }, html: "<main>B</main>" };
    assert.deepEqual(yield* store.list(), []);
    const pull = yield* Stream.toPull(store.watch("reader"));
    assert.deepEqual(yield* pull, [null]);
    yield* store.install(a);
    assert.deepEqual(yield* pull, [a]);
    assert.deepEqual(yield* store.read("reader"), a);
    yield* store.install(b);
    assert.deepEqual(yield* pull, [b]);
    const reopened = yield* makeEditorPluginStore(stateDir);
    assert.deepEqual(yield* reopened.list(), [b.manifest]);
    assert.deepEqual(yield* reopened.read("reader"), b);
    yield* Effect.flip(reopened.install({ ...b, html: "" }));
    assert.deepEqual(yield* reopened.read("reader"), b);
    yield* Effect.flip(reopened.uninstall("../reader"));
    yield* reopened.uninstall("reader");
    yield* store.uninstall("reader");
    assert.deepEqual(yield* pull, [null]);
    assert.deepEqual(yield* store.list(), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
