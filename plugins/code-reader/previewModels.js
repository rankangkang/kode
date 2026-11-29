import { editor } from "./editor.js";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { IModelService } from "monaco-editor/editor/common/services/model.js";
import { InMemoryTextModelService } from "monaco-editor/editor/common/services/inMemoryTextModelService.js";

// Monaco Standalone resolves only open models. The Peek tree requests a model when a file expands.
export function workspaceModels(read) {
  let base;
  const memory = () =>
    (base ??= new InMemoryTextModelService(StandaloneServices.get(IModelService)));
  const previews = new Map();
  return {
    createSyntheticDocument(...args) {
      return memory().createSyntheticDocument(...args);
    },
    async createModelReference(uri) {
      if (uri.scheme !== "kode-result") return memory().createModelReference(uri);
      const key = uri.toString();
      let entry = previews.get(key);
      if (!entry) {
        const model = read(uri).then((file) => {
          if (!file || file.truncated) throw new Error("Source preview unavailable");
          return editor.createModel(file.contents, undefined, uri);
        });
        entry = { model, users: 0 };
        previews.set(key, entry);
      }
      entry.users++;
      const release = () => {
        if (--entry.users === 0) {
          previews.delete(key);
          entry.model.then(
            (model) => model.dispose(),
            () => {},
          );
        }
      };
      try {
        await entry.model;
        const ref = await memory().createModelReference(uri);
        return {
          object: ref.object,
          dispose() {
            ref.dispose();
            release();
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },
  };
}
