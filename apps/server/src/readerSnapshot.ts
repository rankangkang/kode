import {
  EditorRequestError,
  type ReaderBlame,
  type ReaderBlameInput,
  type ReaderDocumentInput,
} from "@t3tools/contracts/editorWorkspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { KnownWorkspaces } from "./workspace/KnownWorkspaces.ts";
import { VcsProcess } from "./vcs/VcsProcess.ts";
import { makeIsServerInternalPath } from "./auth/serverInternalPaths.ts";

const problem = (message: string) => new EditorRequestError({ message });
const validPath = (name: string) =>
  !name.includes("\\") &&
  !name.includes(":") &&
  name
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");

const parseBlame = (output: string): ReaderBlame | null => {
  const lines = output.split("\n");
  const commit = lines[0]?.trim().split(/\s+/, 1)[0];
  if (!commit || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return null;
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    if (line.startsWith("\t")) break;
    const separator = line.indexOf(" ");
    if (separator > 0) headers.set(line.slice(0, separator), line.slice(separator + 1));
  }
  const author = headers.get("author");
  if (author === undefined) return null;
  const authorTime = Number(headers.get("author-time"));
  // oxlint-disable-next-line effecttsgo/global-date -- Git blame timestamps are converted at this boundary.
  const date = Number.isFinite(authorTime) ? new Date(authorTime * 1000).toISOString() : null;
  const uncommitted = /^0+$/.test(commit);
  return {
    author: author.slice(0, 256),
    date,
    commit: uncommitted ? null : commit,
    summary: (headers.get("summary") ?? "").slice(0, 1024),
    uncommitted,
  };
};

export const makeReaderSnapshots = Effect.fn("ReaderSnapshots.make")(function* () {
  const git = yield* VcsProcess;
  const known = yield* KnownWorkspaces;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const internal = yield* makeIsServerInternalPath;
  const run = (cwd: string, args: string[], maxOutputBytes: number, stdin?: string) =>
    git
      .run({
        command: "git",
        operation: "reader.snapshot",
        cwd,
        args: ["--no-replace-objects", "--literal-pathspecs", ...args],
        maxOutputBytes,
        outputMode: "error",
        ...(stdin === undefined ? {} : { stdin }),
      })
      .pipe(Effect.map((output) => output.stdout));
  const read = Effect.fn("ReaderSnapshots.read")(function* (input: ReaderDocumentInput) {
    const root = yield* fs.realPath(input.cwd);
    yield* known.assertContains(root);
    if (!validPath(input.path) || (yield* internal(path.join(root, input.path))))
      return yield* problem("Invalid snapshot file.");
    const revision = (yield* run(
      root,
      ["rev-parse", "--verify", "--end-of-options", input.revision + "^{commit}"],
      128,
    )).trim();
    const entry = yield* run(root, ["ls-tree", "-lz", revision, "--", input.path], 32768);
    const match = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t([^\0]+)\0$/s.exec(entry);
    if (!match || match[3] !== input.path || Number(match[2]) > 1024 * 1024)
      return yield* problem("The snapshot does not contain a readable text file at this path.");
    const contents = yield* run(root, ["cat-file", "blob", match[1]!], 1024 * 1024);
    if (contents.includes("\0"))
      return yield* problem("Binary snapshots cannot be opened as source.");
    return { revision, contents };
  });
  const blame = Effect.fn("ReaderSnapshots.blame")(function* (input: ReaderBlameInput) {
    const root = yield* fs.realPath(input.cwd);
    yield* known.assertContains(root);
    if (!validPath(input.path) || (yield* internal(path.join(root, input.path))))
      return yield* problem("Invalid blame file.");
    const output = yield* run(
      root,
      [
        "blame",
        "--line-porcelain",
        "-L",
        `${input.line},${input.line}`,
        ...(input.revision === undefined ? [] : [input.revision]),
        "--",
        input.path,
      ],
      64 * 1024,
    ).pipe(
      Effect.catchTags({ VcsProcessExitError: () => Effect.succeed("") }),
      Effect.mapError(() => problem("Could not read Git blame.")),
    );
    return parseBlame(output);
  });
  // Copy only regular source/config blobs from the selected tree. Checking it out could run filters
  // or follow tracked symlinks and would modify repository worktree bookkeeping.
  const materialize = Effect.fn("ReaderSnapshots.materialize")(function* (
    cwd: string,
    revision: string,
  ) {
    yield* known.assertContains(cwd);
    const entries = yield* run(cwd, ["ls-tree", "-lrz", revision, "--", "."], 8 * 1024 * 1024);
    const files = [];
    let bytes = 0;
    for (const record of entries.split("\0")) {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/s.exec(record);
      if (!match) continue;
      const [, oid, size, name] = match;
      if (!name || !validPath(name) || !/\.(?:[cm]?[jt]sx?|json)$/i.test(name)) continue;
      bytes += Number(size);
      if (bytes > 96 * 1024 * 1024 || files.length >= 20000)
        return yield* problem("This snapshot is too large for project navigation.");
      files.push({ oid: oid!, size: Number(size), name });
    }
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "kode-source-" });
    for (let start = 0; start < files.length; start += 128) {
      const batch = files.slice(start, start + 128);
      const limit = batch.reduce((n, f) => n + f.size + 128, 0);
      const data = Buffer.from(
        yield* run(cwd, ["cat-file", "--batch"], limit, batch.map((f) => f.oid).join("\n") + "\n"),
      );
      let offset = 0;
      for (const f of batch) {
        const end = data.indexOf(10, offset);
        if (
          end < 0 ||
          data.toString("ascii", offset, end) !== f.oid + " blob " + f.size ||
          data[end + 1 + f.size] !== 10
        )
          return yield* problem("This snapshot contains unsupported source encoding.");
        const target = path.join(root, f.name);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFile(target, data.subarray(end + 1, end + 1 + f.size), { flag: "wx" });
        offset = end + 2 + f.size;
      }
    }
    return yield* fs.realPath(root);
  });
  return { read, materialize, blame };
});
