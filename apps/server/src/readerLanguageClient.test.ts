// @effect-diagnostics nodeBuiltinImport:off -- exercise real compiler stdio against a temporary project.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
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
  const client = startReaderLanguageClient(executable, root);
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
      client.query({ ...input, kind }, path, AbortSignal.timeout(15000));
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
