# Diffs and workspace files

Inspect changes, browse or edit workspace files, and send line-specific feedback directly to your agent without leaving the thread.

## Diff pane

Open the Diff pane in the right panel (web and desktop) and choose a source from the source picker:

- **Turn changes**: Files edited, committed, or conflict-resolved by a specific turn (excludes unrelated files brought in by `git pull`/`merge`/`rebase`).
- **Uncommitted** (default): Separate **Staged changes** and **Unstaged changes**, including untracked files. A partially staged file appears in both groups, each showing its own diff.
- **Staged**: Changes prepared for the next commit.
- **Unstaged**: Edits made since the staged version.
- **Branch changes**: Full branch comparison against your base branch.
- **Commits**: Inspect up to the newest 100 local commits individually.

In [multi-repo projects](./multi-repo-projects.md), use the repository picker beside the source picker to filter by repository.

- **Find in diff**: Click into a diff and press `mod+f` to search across all loaded files (automatically unfolds matching files; `Enter` / `Shift+Enter` navigates matches).

## Prepare a commit

Stage or unstage individual files from their diff headers or the changed-files list. On web and desktop, each supported text hunk also has actions; select changed lines to stage or unstage just that selection. Comment and Add to chat remain available alongside these actions. On mobile, use **Stage and discard** to select a file and hunk.

**Viewed** records your reading progress independently of staging. A file's mark clears when its compared content changes.

Use **Commit** in the diff or the thread's Git controls. The default commit includes only staged changes; remaining edits stay in the working tree. To include them, explicitly enable **Include unstaged changes**. When nothing is staged, the dialog offers **Stage all & Commit** and lets you stage individual files first. Use **Generate message** to fill an editable draft before committing, or leave the message empty to generate it when submitting. Generated messages use the same selected scope.

**Discard unstaged** restores tracked files to their staged versions and deletes selected untracked files. **Discard all uncommitted changes**, under the file's additional actions, also removes staged changes. Both require confirmation. Unstage preserves working files.

## Workspace files

Open files from agent file links, the file picker, or the Diff pane to read or edit them (editing over a remote connection requires `filesystem:write`).

On web and desktop, a file link in the chat opens in a dialog, so the right panel keeps what it was showing. **Open in panel** moves the file beside the conversation, and folder links always open there. To open files in the panel every time, change **Settings → Chat → Open file links in**.

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app and environment run on the same machine. If a remote file exceeds the preview download limit, select **Load anyway**.
- Files outside the workspace open read-only.
- Edits save on their own. If an agent changes the same file while you edit it, T3 Code keeps both texts and asks which one to use.

## Inline review comments

Select lines in any diff or workspace file to leave a review comment. Comments attach to your composer as inline context chips so you can collect feedback across multiple files and send it to the agent in one message.

## Diff settings

Configure defaults in **Settings → Diffs & pull requests**:

- **Default diff view**: Uncommitted, Unstaged, Branch changes, or Latest turn. Each thread remembers a manually selected scope; direct turn and commit links open that comparison. Mobile exposes this preference in its diff menu.
- **Diff layout**: Unified (stacked) or split (side-by-side).
- **Diff colors**: Standard or colorblind-friendly palettes.
- **Hide whitespace changes**: Ignore whitespace-only edits.
- **Default diff file state**: Expanded or collapsed by default.
- **Open pull requests and changes panels proactively**: Automatically open relevant panels when turns finish.
- **Open pull requests in T3 Code**: Open PR and local commit links inside T3 Code instead of an external browser (`Cmd/Ctrl+Click` always opens in your external browser).
