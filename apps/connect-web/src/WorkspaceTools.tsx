import { useState, useDeferredValue, lazy, Suspense } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUp,
  FileText,
  Folder,
  GitBranch,
  RefreshCw,
  SquareTerminal,
  FilePlus2,
} from "lucide-react";
import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ThreadId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import { Dialog } from "./Dialog";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@t3tools/shared/proposedPlanText";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { useAction } from "./useAction";
import { run, writeFile, fileEntries, fileSearch, workspaceDiff, refs, session } from "./runtime";
const Shell = lazy(() => import("./Terminal"));
type Target = { environmentId: EnvironmentId; cwd: string };
type FilesProps = Target & { openFile: (path: string) => void; insert?: (path: string) => void };
export function WorkspaceTools(props: FilesProps & { threadId: ThreadId }) {
  const gt = useGT();
  const auth = useAtomValue(session.sessionStateValueAtom(props.environmentId));
  const [panel, setPanel] = useState<"files" | "changes" | "terminal" | null>(null);
  if (!auth || !props.cwd) return null;
  const files = sessionGrantsScope(auth, AuthFilesystemReadScope);
  const terminal = sessionGrantsScope(auth, AuthTerminalOperateScope);
  const close = () => setPanel(null);
  return (
    <div className="flex shrink-0 items-center rounded-full bg-grouped-card">
      {terminal && (
        <Button
          size="icon"
          variant="ghost"
          title={gt`Terminal`}
          aria-label={gt`Terminal`}
          onClick={() => setPanel("terminal")}
        >
          <SquareTerminal />
        </Button>
      )}
      {files && (
        <>
          <Button
            size="icon"
            variant="ghost"
            title={gt`Git changes`}
            aria-label={gt`Git changes`}
            onClick={() => setPanel("changes")}
          >
            <GitBranch />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={gt`Open files`}
            aria-label={gt`Open files`}
            onClick={() => setPanel("files")}
          >
            <Folder />
          </Button>
        </>
      )}
      {files && panel === "files" && (
        <Dialog label={gt`Workspace files`} close={close} fullScreen>
          <FileList
            {...props}
            {...(props.insert
              ? {
                  insert: (path: string) => {
                    props.insert?.(path);
                    close();
                  },
                }
              : {})}
          />
        </Dialog>
      )}
      {files && panel === "changes" && (
        <Dialog label={gt`Git changes`} close={close} fullScreen>
          <Changes {...props} />
        </Dialog>
      )}
      {terminal && panel === "terminal" && (
        <Dialog label={gt`Terminal`} close={close} fullScreen>
          <Suspense fallback={<T>Loading…</T>}>
            <Shell {...props} close={close} />
          </Suspense>
        </Dialog>
      )}
    </div>
  );
}

export function FileList({ environmentId, cwd, openFile, insert }: FilesProps) {
  const gt = useGT();
  const [directory, setDirectory] = useState("");
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const atom = search
    ? fileSearch({ environmentId, input: { cwd, query: search, limit: 100, kind: "file" } })
    : fileEntries({ environmentId, input: { cwd, directoryPath: directory, workspaceOnly: true } });
  const state = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(state, () => null);
  return (
    <div className="space-y-3">
      <Input
        type="search"
        placeholder={gt`Find a file`}
        aria-label={gt`Find a file`}
        maxLength={256}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="flex items-center gap-2 text-footnote text-foreground-muted">
        {!query && directory && (
          <Button
            variant="secondary"
            size="icon"
            aria-label={gt`Parent folder`}
            onClick={() => setDirectory(directory.split("/").slice(0, -1).join("/"))}
          >
            <ArrowUp />
          </Button>
        )}
        <span className="flex-1 wrap-anywhere">{search ? cwd : directory || cwd}</span>
        <Button variant="ghost" size="icon" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCw />
        </Button>
      </div>
      {state._tag === "Failure" ? (
        <p role="alert">
          <T>Could not load files.</T>
        </p>
      ) : !data ? (
        <T>Loading…</T>
      ) : (
        <div className="divide-y divide-separator">
          {!data.entries.length && <T>No files found</T>}
          {data.entries.map((entry) => (
            <div key={entry.path} className="flex items-center gap-2">
              <button
                className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 py-2 text-left hover:bg-row-hover"
                onClick={() =>
                  entry.kind === "directory" ? setDirectory(entry.path) : openFile(entry.path)
                }
              >
                {entry.kind === "directory" ? (
                  <Folder className="size-4 shrink-0 text-primary-text" />
                ) : (
                  <FileText className="size-4 shrink-0 text-foreground-muted" />
                )}
                <span className="wrap-anywhere">
                  {search ? entry.path : entry.path.split("/").at(-1)}
                </span>
              </button>
              {insert && entry.kind === "file" && (
                <Button
                  variant="ghost-muted"
                  size="icon-xl"
                  aria-label={gt`Mention file`}
                  title={gt`Mention file`}
                  onClick={() => insert(entry.path)}
                >
                  <FilePlus2 />
                </Button>
              )}
            </div>
          ))}
          {data.truncated && <T>Some results are hidden. Narrow your search.</T>}
        </div>
      )}
    </div>
  );
}

function Changes({ environmentId, cwd, openFile }: FilesProps) {
  const gt = useGT();
  const atom = workspaceDiff({ environmentId, input: { cwd, includeFileFingerprints: true } });
  const state = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(state, () => null);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-caption text-foreground-muted">
        <span className="min-w-0 flex-1 wrap-anywhere">{cwd}</span>
        <Button variant="secondary" size="icon" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCw />
        </Button>
      </div>
      {state._tag === "Failure" ? (
        <p role="alert">
          <T>Could not read Git changes. Check that this folder is in a repository.</T>
        </p>
      ) : !data ? (
        <T>Loading…</T>
      ) : !data.sources.some((source) => source.diff || source.files?.length) ? (
        <T>No changes</T>
      ) : (
        data.sources.map((source) => (
          <section key={source.id} className="space-y-2">
            <h3 className="font-medium">{source.title}</h3>
            {source.files?.map((file) => (
              <button
                key={file.path}
                className="flex min-h-10 w-full cursor-pointer items-center gap-2 text-left text-footnote hover:bg-row-hover"
                disabled={file.changeType === "deleted"}
                onClick={() => openFile(file.path)}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">{file.path}</span>
                <span className="text-green-600">+{file.additions}</span>
                <span className="text-red-500">−{file.deletions}</span>
              </button>
            ))}
            <pre className="overflow-x-auto rounded-xl bg-grouped-card py-3 font-mono text-xs leading-5">
              {Array.from(source.diff.matchAll(/^.*$/gm), ({ 0: line, index }) => (
                <span
                  key={index}
                  className={
                    "block min-w-fit px-3 " +
                    (line.startsWith("+")
                      ? "bg-green-500/10 text-green-700 dark:text-green-300"
                      : line.startsWith("-")
                        ? "bg-red-500/10 text-red-700 dark:text-red-300"
                        : line.startsWith("@@")
                          ? "text-primary-text"
                          : "")
                  }
                >
                  {line + "\n"}
                </span>
              ))}
            </pre>
            {source.truncated && <T>This diff is truncated.</T>}
          </section>
        ))
      )}
    </div>
  );
}
export function WorktreePicker({
  environmentId,
  cwd,
  value,
  change,
}: Target & { value: string; change: (ref: string) => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const result = useAtomValue(
    refs({ environmentId, input: { cwd, ...(search ? { query: search } : {}), limit: 100 } }),
  );
  const branches = AsyncResult.getOrElse(result, () => null);
  if (!branches?.isRepo) return null;
  return (
    <div className="space-y-2 text-footnote">
      <label className="flex min-h-9 items-center gap-2">
        <input
          type="checkbox"
          checked={!!value}
          disabled={!branches.refs.length && !value}
          onChange={(e) =>
            change(
              e.target.checked
                ? ((branches.refs.find((ref) => ref.current) ?? branches.refs[0])?.name ?? "")
                : "",
            )
          }
        />
        <T>New worktree</T>
      </label>
      {value && (
        <>
          <label>
            <T>Base branch</T>
            <select
              className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-grouped-card px-3"
              value={value}
              onChange={(e) => change(e.target.value)}
            >
              {!branches.refs.some((ref) => ref.name === value) && <option>{value}</option>}
              {branches.refs.map((ref) => (
                <option key={ref.name} value={ref.name}>
                  {ref.name}
                </option>
              ))}
            </select>
          </label>
          {(branches.nextCursor !== null || query) && (
            <Input
              placeholder={gt`Search branches`}
              aria-label={gt`Search branches`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </>
      )}
    </div>
  );
}

export function ProposedPlan({
  environmentId,
  cwd,
  markdown,
  openFile,
}: FilesProps & { markdown: string }) {
  const gt = useGT();
  const canWrite = useAtomValue(writeFile.permissionAtom(environmentId));
  const [show, setShow] = useState(false);
  const [path, setPath] = useState("plan.md");
  const [saved, setSaved] = useState("");
  const a = useAction();
  const contents = markdown.trimEnd() + "\n";
  return (
    <article className="mb-6 space-y-3 rounded-2xl border border-border bg-grouped-card p-4 text-base leading-relaxed wrap-anywhere">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 font-semibold">{proposedPlanTitle(markdown) ?? gt`Proposed plan`}</h3>
        <CopyButton text={contents} />
      </div>
      <Markdown text={stripDisplayedPlanMarkdown(markdown)} onOpenFile={openFile} />
      {canWrite && cwd && (
        <Button size="sm-touch" variant="secondary" onClick={() => setShow(true)}>
          <T>Save to workspace</T>
        </Button>
      )}
      {saved && (
        <p role="status" className="text-footnote">
          <T>Plan saved to workspace</T> ·{" "}
          <button className="cursor-pointer underline" onClick={() => openFile(saved)}>
            {saved}
          </button>
        </p>
      )}
      {show && canWrite && cwd && (
        <Dialog
          label={gt`Save plan to workspace`}
          close={() => {
            if (!a.busy) setShow(false);
          }}
        >
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!path.trim()) return;
              void a.act(async () => {
                const result = await run(writeFile, {
                  environmentId,
                  input: { cwd, relativePath: path.trim(), contents },
                });
                setSaved(result.relativePath);
                setShow(false);
              });
            }}
          >
            <p className="text-footnote text-foreground-muted">{cwd}</p>
            <p className="text-footnote">
              <T>
                Enter a workspace-relative path. Saving replaces any existing file at that path.
              </T>
            </p>
            <Input
              aria-label={gt`Workspace path`}
              value={path}
              disabled={a.busy}
              onChange={(event) => setPath(event.target.value)}
            />
            {a.error && <p role="alert">{a.error}</p>}
            <Button type="submit" disabled={a.busy || !path.trim()}>
              <T>Save</T>
            </Button>
          </form>
        </Dialog>
      )}
    </article>
  );
}
