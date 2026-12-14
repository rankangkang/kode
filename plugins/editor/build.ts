// oxlint-disable effecttsgo/node-builtin-import -- Vite's build hook runs outside the application runtime.
import { build } from "esbuild";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const root = import.meta.dirname;
const monaco = NodePath.join(root, "node_modules/monaco-editor");

export const editorSourceFiles = [
  "editor.js",
  "reader.js",
  "theme.js",
  "reader.html",
  "previewModels.js",
  "typescriptWorker.js",
].map((file) => NodePath.join(root, file));

const bundle = (entry: string) =>
  build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: "reader.js",
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    loader: { ".ttf": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".svg": "dataurl" },
    write: false,
    legalComments: "inline",
    logLevel: "silent",
  });

export async function buildEditorHtml() {
  const [editor, worker, tsWorker, zh, license, notices, template] = await Promise.all([
    bundle("reader.js"),
    bundle(NodePath.join(monaco, "esm/vs/editor/editor.worker.js")),
    bundle("typescriptWorker.js"),
    NodeFSP.readFile(NodePath.join(monaco, "esm/vs/nls/lang/zh-cn.js"), "utf8"),
    NodeFSP.readFile(NodePath.join(monaco, "LICENSE"), "utf8"),
    NodeFSP.readFile(NodePath.join(monaco, "ThirdPartyNotices.txt"), "utf8"),
    NodeFSP.readFile(NodePath.join(root, "reader.html"), "utf8"),
  ]);
  const js = editor.outputFiles.find((file) => file.path.endsWith(".js"));
  const css = editor.outputFiles.find((file) => file.path.endsWith(".css"));
  if (!js || !css || !worker.outputFiles[0] || !tsWorker.outputFiles[0]) {
    throw new Error("Missing built-in Editor assets.");
  }
  const assets = {
    editor: js.text,
    css: css.text,
    worker: worker.outputFiles[0].text,
    tsWorker: tsWorker.outputFiles[0].text,
    zh,
    license,
    notices,
  };
  const archive = NodeZlib.gzipSync(JSON.stringify(assets), { level: 9 }).toString("base64");
  return template.replace("__READER_ASSETS__", archive);
}
