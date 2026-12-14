// oxlint-disable effecttsgo/node-builtin-import -- exercise real compiler stdio against a temporary project.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";
import { installedReaderCompiler, startReaderLanguageClient } from "./readerLanguageClient.ts";

it("resolves workspace definitions, references, callers, types and implementations", async () => {
  const executable = installedReaderCompiler(
    HostProcess.Platform.defaultValue(),
    HostProcess.Architecture.defaultValue(),
  );
  if (!executable) throw new Error("This test requires the repository's TypeScript toolchain.");
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-project-")),
  );
  const client = startReaderLanguageClient(
    { command: executable, args: ["--lsp", "--stdio"], shell: false },
    root,
    { platform: HostProcess.Platform.defaultValue() },
  );
  try {
    const appDir = NodePath.join(root, "packages/app");
    const libDir = NodePath.join(root, "packages/lib");
    await NodeFSP.mkdir(appDir, { recursive: true });
    await NodeFSP.mkdir(libDir, { recursive: true });
    const text = 'import { value } from "@lib";\nexport function first(){return value()}';
    const path = NodePath.join(appDir, "main.ts");
    await NodeFSP.writeFile(path, text);
    await NodeFSP.writeFile(NodePath.join(appDir, "other.ts"), text.replace("first", "second"));
    await NodeFSP.writeFile(NodePath.join(libDir, "index.ts"), "export function value(){return 3}");
    await NodeFSP.writeFile(
      NodePath.join(appDir, "unrelated.ts"),
      "export function value(){};value();",
    );
    const interfaceLine = "export interface Renderer { render(): string }";
    const implementationLine =
      "export class SvgRenderer implements Renderer { render() { return 'svg' } }";
    const selectedLine = "export const selected: Renderer = new SvgRenderer();";
    const symbols = [interfaceLine, implementationLine, selectedLine].join("\n");
    const symbolPath = NodePath.join(appDir, "symbols.ts");
    await NodeFSP.writeFile(symbolPath, symbols);
    await NodeFSP.writeFile(
      NodePath.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@lib": ["./packages/lib/index.ts"] } } }),
    );

    const input = { cwd: root, path: "packages/app/main.ts", contents: text, line: 2, column: 34 };
    const query = (kind: "definition" | "references" | "callers") =>
      client.query({ ...input, kind }, path, "typescript", AbortSignal.timeout(15000));
    expect(await query("definition")).toEqual([
      expect.objectContaining({
        path: "packages/lib/index.ts",
        line: 1,
        column: 17,
        endLine: 1,
        endColumn: 22,
      }),
    ]);
    const references = await query("references");
    expect(references.map((location) => location.path)).not.toContain("packages/app/unrelated.ts");
    expect(references).toContainEqual(
      expect.objectContaining({ path: "packages/app/other.ts", line: 2 }),
    );
    expect((await query("callers")).map((location) => location.label).sort()).toEqual([
      "first",
      "second",
    ]);
    const symbolQuery = (kind: "typeDefinition" | "implementation", line: number, column: number) =>
      client.query(
        { cwd: root, path: "packages/app/symbols.ts", contents: symbols, kind, line, column },
        symbolPath,
        "typescript",
        AbortSignal.timeout(15000),
      );
    expect(
      await symbolQuery("typeDefinition", 3, selectedLine.indexOf("selected") + 1),
    ).toContainEqual(expect.objectContaining({ path: "packages/app/symbols.ts", line: 1 }));
    expect(
      await symbolQuery("implementation", 1, interfaceLine.indexOf("render()") + 1),
    ).toContainEqual(expect.objectContaining({ path: "packages/app/symbols.ts", line: 2 }));
  } finally {
    client.dispose();
    await NodeFSP.rm(root, { force: true, recursive: true });
  }
});

it("retries navigation once when the server finishes its initial index", async () => {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-index-")),
  );
  const client = startReaderLanguageClient(
    {
      command: HostProcess.ExecutablePath.defaultValue(),
      args: [NodeURL.fileURLToPath(new URL("./readerLanguageServer.fixture.mjs", import.meta.url))],
      shell: false,
    },
    root,
    {
      platform: HostProcess.Platform.defaultValue(),
      initializationOptions: { simulateIndex: true },
      waitForInitialIndex: true,
    },
  );
  try {
    const path = NodePath.join(root, "entry.py");
    await NodeFSP.writeFile(path, "first()");
    await NodeFSP.writeFile(NodePath.join(root, "first.py"), "def first(): pass");
    const results = await client.query(
      { cwd: root, path: "entry.py", kind: "definition", line: 1, column: 2, contents: "first()" },
      path,
      "python",
      AbortSignal.timeout(15000),
    );
    expect(results).toEqual([expect.objectContaining({ path: "first.py" })]);
  } finally {
    client.dispose();
    await NodeFSP.rm(root, { force: true, recursive: true });
  }
});

it("contains an external language server exiting during navigation", async () => {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-exit-")),
  );
  const client = startReaderLanguageClient(
    {
      command: HostProcess.ExecutablePath.defaultValue(),
      args: [NodeURL.fileURLToPath(new URL("./readerLanguageServer.fixture.mjs", import.meta.url))],
      shell: false,
    },
    root,
    {
      platform: HostProcess.Platform.defaultValue(),
      initializationOptions: { exitOnOpen: true },
    },
  );
  try {
    const path = NodePath.join(root, "entry.py");
    await NodeFSP.writeFile(path, "first()");
    await expect(
      client.query(
        {
          cwd: root,
          path: "entry.py",
          kind: "definition",
          line: 1,
          column: 2,
          contents: "first()",
        },
        path,
        "python",
        AbortSignal.timeout(15000),
      ),
    ).rejects.toThrow();
    expect(client.isDisposed()).toBe(true);
  } finally {
    client.dispose();
    await NodeFSP.rm(root, { force: true, recursive: true });
  }
});
