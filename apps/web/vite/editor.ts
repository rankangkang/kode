import { buildEditorHtml, editorSourceFiles } from "kode-editor/build";
import type { Plugin } from "vite-plus";

const moduleId = "virtual:kode-editor";
const resolvedId = `\0${moduleId}`;

export function builtInEditorPlugin(): Plugin {
  return {
    name: "kode:built-in-editor",
    resolveId(id) {
      if (id === moduleId) return resolvedId;
    },
    async load(id) {
      if (id !== resolvedId) return;
      for (const file of editorSourceFiles) this.addWatchFile(file);
      return `export default ${JSON.stringify(await buildEditorHtml())};`;
    },
  };
}
