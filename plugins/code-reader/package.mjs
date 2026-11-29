import { build } from "esbuild";
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const root = NodeURL.fileURLToPath(new URL(".", import.meta.url));
const monaco = NodePath.join(root, "node_modules/monaco-editor");
const bundle = (entry) =>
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

const [editor, worker, tsWorker, zh, license, notices, template, manifest] = await Promise.all([
  bundle("reader.js"),
  bundle(NodePath.join(monaco, "esm/vs/editor/editor.worker.js")),
  bundle("typescriptWorker.js"),
  NodeFSP.readFile(NodePath.join(monaco, "esm/vs/nls/lang/zh-cn.js"), "utf8"),
  NodeFSP.readFile(NodePath.join(monaco, "LICENSE"), "utf8"),
  NodeFSP.readFile(NodePath.join(monaco, "ThirdPartyNotices.txt"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "reader.html"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "manifest.json"), "utf8"),
]);
const assets = {
  editor: editor.outputFiles.find((file) => file.path.endsWith(".js")).text,
  css: editor.outputFiles.find((file) => file.path.endsWith(".css")).text,
  worker: worker.outputFiles[0].text,
  tsWorker: tsWorker.outputFiles[0].text,
  zh,
  license,
  notices,
};
const archive = NodeZlib.gzipSync(JSON.stringify(assets), { level: 9 }).toString("base64");
const html = template.replace("__READER_ASSETS__", archive);
const destination = NodePath.resolve(
  process.argv[2] ?? NodePath.join(root, "../../build/editor-plugins/code-reader.json"),
);
await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
await NodeFSP.writeFile(destination, JSON.stringify({ manifest: JSON.parse(manifest), html }));
console.log(`Built ${destination} (${Buffer.byteLength(html)} bytes)`);
