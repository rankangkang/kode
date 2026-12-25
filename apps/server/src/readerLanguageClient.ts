// oxlint-disable effecttsgo/node-builtin-import -- vscode-jsonrpc accepts the child process's native stdio streams.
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
} from "vscode-jsonrpc/node";
import {
  EditorRequestError,
  type ReaderLocation,
  type ReaderQuery,
} from "@t3tools/contracts/editorWorkspace";
import type { ResolvedSpawnCommand } from "@t3tools/shared/shell";
import * as SpawnWorker from "./process/SpawnWorker.ts";

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Location = { uri: string; range: Range };
type LocationLink = { targetUri: string; targetSelectionRange: Range };
type HierarchyItem = Location & { name: string; selectionRange: Range };
type ServerCapabilities = {
  positionEncoding?: string;
  definitionProvider?: boolean | object;
  typeDefinitionProvider?: boolean | object;
  implementationProvider?: boolean | object;
  referencesProvider?: boolean | object;
  callHierarchyProvider?: boolean | object;
};

const queryCapability = {
  definition: "definitionProvider",
  typeDefinition: "typeDefinitionProvider",
  implementation: "implementationProvider",
  references: "referencesProvider",
  callers: "callHierarchyProvider",
} as const satisfies Record<ReaderQuery["kind"], keyof ServerCapabilities>;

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

export function startReaderLanguageClient(
  launch: ResolvedSpawnCommand,
  root: string,
  host: {
    readonly platform: NodeJS.Platform;
    readonly env?: NodeJS.ProcessEnv;
    readonly initializationOptions?: unknown;
    readonly waitForInitialIndex?: boolean;
  },
) {
  const options = {
    cwd: root,
    shell: launch.shell,
    env: host.env,
    windowsHide: true,
  };
  const windows = host.platform === "win32";
  const child = windows
    ? SpawnWorker.spawnPiped(launch.command, launch.args, options)
    : NodeChildProcess.spawn(launch.command, launch.args, {
        ...options,
        // Some language servers start build tools; scope their whole process group to this client.
        detached: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
  child.stderr?.resume();
  const rpc = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    rpc.dispose();
    if (!windows && child.pid !== undefined) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill();
      }
    } else {
      child.kill();
    }
  };
  child.once("error", dispose);
  child.once("close", dispose);
  // Pipes can still emit errors after the JSON-RPC connection has been disposed.
  child.stdin.on("error", dispose);
  child.stdout.on("error", dispose);
  child.stderr?.on("error", dispose);
  rpc.onClose(dispose);
  rpc.onError(dispose);
  const rootUri = NodeURL.pathToFileURL(root).href;
  const workspaceFolders = [{ uri: rootUri, name: NodePath.basename(root) }];
  rpc.onRequest("workspace/configuration", (params: { items: unknown[] }) =>
    params.items.map(() => null),
  );
  rpc.onRequest("workspace/workspaceFolders", () => workspaceFolders);
  rpc.onRequest("window/workDoneProgress/create", () => null);
  rpc.onRequest("window/showMessageRequest", () => null);
  const indexReady = Promise.withResolvers<void>();
  let indexed = false;
  let waitedForIndex = false;
  const indexing = new Set<string | number>();
  rpc.onNotification(
    "$/progress",
    ({ token, value }: { token: string | number; value?: { kind?: string; title?: string } }) => {
      if (value?.kind === "begin" && /index/i.test(value.title ?? "")) indexing.add(token);
      if (value?.kind === "end" && indexing.delete(token) && indexing.size === 0) {
        indexed = true;
        indexReady.resolve();
      }
    },
  );
  const waitForIndex = async (signal: AbortSignal) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    const ready = await new Promise<boolean>((resolve) => {
      const stopped = () => resolve(false);
      if (deadline.aborted) return stopped();
      deadline.addEventListener("abort", stopped, { once: true });
      void indexReady.promise.then(() => {
        deadline.removeEventListener("abort", stopped);
        resolve(true);
      });
    });
    signal.throwIfAborted();
    return ready;
  };
  rpc.listen();
  const initialized = rpc
    .sendRequest<{ capabilities: ServerCapabilities }>("initialize", {
      processId: null,
      rootPath: root,
      rootUri,
      workspaceFolders,
      initializationOptions: host.initializationOptions,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { configuration: true, workspaceFolders: true },
        window: { workDoneProgress: true },
        textDocument: {
          definition: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          callHierarchy: { dynamicRegistration: false },
        },
      },
    })
    .then(async ({ capabilities }) => {
      if (capabilities.positionEncoding && capabilities.positionEncoding !== "utf-16") {
        throw new EditorRequestError({
          message: "The language server must support UTF-16 positions.",
        });
      }
      await rpc.sendNotification("initialized", {});
      return capabilities;
    });
  void initialized.catch(() => {});
  const query = async (
    input: ReaderQuery & { contents: string },
    target: string,
    languageId: string,
    signal: AbortSignal,
  ): Promise<ReaderLocation[]> => {
    const capabilities = await initialized;
    signal.throwIfAborted();
    if (!capabilities[queryCapability[input.kind]]) {
      throw new EditorRequestError({
        message: "This language server does not support the requested navigation action.",
      });
    }
    const uri = NodeURL.pathToFileURL(target).href;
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
      const collect = async () => {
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
        return locations;
      };
      const indexedBeforeRequest = indexed;
      let locations = await collect();
      // Swift and clangd may return incomplete navigation results while the first index is built.
      if (
        host.waitForInitialIndex &&
        !indexedBeforeRequest &&
        !waitedForIndex &&
        (locations.length === 0 || input.kind === "references" || input.kind === "callers")
      ) {
        waitedForIndex = true;
        if (indexed || (await waitForIndex(signal))) locations = await collect();
      }
      const results: ReaderLocation[] = [];
      for (const location of locations.slice(0, 500)) {
        let path: string | null;
        try {
          const file = NodeURL.fileURLToPath(location.uri);
          path = workspaceRelativePath(root, await NodeFSP.realpath(file));
        } catch {
          // Virtual declarations and removed files are not openable workspace locations.
          continue;
        }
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
      if (!disposed) await rpc.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  };
  return { query, dispose, isDisposed: () => disposed };
}
