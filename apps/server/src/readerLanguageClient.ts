// @effect-diagnostics nodeBuiltinImport:off -- vscode-jsonrpc accepts the child process's native stdio streams.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  CancellationTokenSource,
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node.js";
import type { ReaderLocation, ReaderQuery } from "@t3tools/contracts";

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Location = { uri: string; range: Range };
type LocationLink = { targetUri: string; targetSelectionRange: Range };
type HierarchyItem = Location & { name: string; selectionRange: Range };

export function workspaceRelativePath(root: string, path: string) {
  const relative = NodePath.relative(root, path);
  return relative &&
    relative !== ".." &&
    !relative.startsWith(".." + NodePath.sep) &&
    !NodePath.isAbsolute(relative)
    ? relative.split(NodePath.sep).join("/")
    : null;
}

/** Discover the compiler relative to the host installation, never by loading a workspace package. */
export function installedReaderCompiler(platform: string, arch: string) {
  const hostRequire = NodeModule.createRequire(import.meta.url);
  const nativePackage = `@effect/tsgo-${platform}-${arch}/package.json`;
  let manifest: string;
  try {
    // The desktop packager puts the native package in the real Resources node_modules.
    manifest = hostRequire.resolve(nativePackage);
  } catch {
    try {
      const tooling = NodeModule.createRequire(hostRequire.resolve("@effect/tsgo/package.json"));
      manifest = tooling.resolve(nativePackage);
    } catch {
      return undefined;
    }
  }
  return NodePath.join(NodePath.dirname(manifest), "lib", platform === "win32" ? "tsc.exe" : "tsc");
}

export function startReaderLanguageClient(executable: string, root: string) {
  const child = NodeChildProcess.spawn(executable, ["--lsp", "--stdio"], {
    cwd: root,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const rpc = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );
  const dispose = () => {
    rpc.dispose();
    child.kill();
  };
  child.once("error", dispose);
  child.once("close", () => rpc.dispose());
  rpc.listen();
  const rootUri = NodeURL.pathToFileURL(root).href;
  const initialized = rpc
    .sendRequest("initialize", {
      processId: null,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: NodePath.basename(root) }],
      capabilities: { textDocument: { callHierarchy: { dynamicRegistration: false } } },
    })
    .then(() => rpc.sendNotification("initialized", {}));
  void initialized.catch(() => {});
  const query = async (
    input: ReaderQuery & { contents: string },
    target: string,
    signal: AbortSignal,
  ): Promise<ReaderLocation[]> => {
    await initialized;
    signal.throwIfAborted();
    const uri = NodeURL.pathToFileURL(target).href;
    const languageId = /\.[cm]?tsx?$/i.test(target) ? "typescript" : "javascript";
    const cancellation = new CancellationTokenSource();
    const cancel = () => cancellation.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await rpc.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text: input.contents },
      });
      const params = {
        textDocument: { uri },
        position: { line: input.line - 1, character: input.column - 1 },
      };
      const locations: Array<Location & { name?: string }> = [];
      if (input.kind === "callers") {
        const items = await rpc.sendRequest<HierarchyItem[] | null>(
          "textDocument/prepareCallHierarchy",
          params,
          cancellation.token,
        );
        for (const item of items ?? []) {
          const incoming = await rpc.sendRequest<Array<{
            from: HierarchyItem;
            fromRanges: Range[];
          }> | null>("callHierarchy/incomingCalls", { item }, cancellation.token);
          for (const call of incoming ?? [])
            locations.push({
              uri: call.from.uri,
              range: call.fromRanges[0] ?? call.from.selectionRange,
              name: call.from.name,
            });
        }
      } else {
        const found = await rpc.sendRequest<Location | Array<Location | LocationLink> | null>(
          "textDocument/" + input.kind,
          input.kind === "references"
            ? { ...params, context: { includeDeclaration: input.includeDeclaration ?? true } }
            : params,
          cancellation.token,
        );
        for (const location of Array.isArray(found) ? found : found ? [found] : []) {
          locations.push(
            "targetUri" in location
              ? { uri: location.targetUri, range: location.targetSelectionRange }
              : location,
          );
        }
      }
      const results: ReaderLocation[] = [];
      for (const location of locations.slice(0, 500)) {
        const file = NodeURL.fileURLToPath(location.uri);
        const path = workspaceRelativePath(root, await NodeFSP.realpath(file));
        if (!path) continue;
        results.push({
          path,
          line: location.range.start.line + 1,
          column: location.range.start.character + 1,
          endLine: location.range.end.line + 1,
          endColumn: location.range.end.character + 1,
          label: location.name ?? path,
        });
      }
      return results;
    } finally {
      signal.removeEventListener("abort", cancel);
      cancellation.dispose();
      await rpc.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  };
  return { query, dispose };
}
