# Editor

Editor is a built-in Kode workspace panel backed by Monaco. The web build bundles this source module and its workers on demand; there is no separate plugin installation or activation setting.

From the repository root:

```sh
vp i
vp run --filter kode-editor test
```

Select **Editor** from the workspace panel or command palette. The connected environment must support the editor's workspace operations; older upstream servers can be updated to a compatible Kode server.

- The editor follows the active App theme, code font and size, and diff color scheme from Appearance settings.
- Open a file from the sidebar or use **Ctrl/Cmd+P** to focus the file search. **Ctrl/Cmd+Shift+F** searches project contents and opens each match at its location.
- The editor menu controls Auto Save, Format on Save, line numbers, wrapping, blame and Tab completion. **Ctrl/Cmd+S** saves the current draft. Open tabs retain their editor models while you switch files.
- If the file changes on disk before a draft is saved, the editor pauses and asks whether to overwrite the file, discard your edits or cancel and keep editing.
- Click a gutter change marker or toggle **Diff view** to compare the file against HEAD. Switch between unified and split views, or jump to the previous or next change from the diff toolbar. **Open Source File** follows the focused side. The HEAD side opens a read-only revision. **Alt+Left/Right** moves through your navigation history.
- In TypeScript and JavaScript, **F12** jumps to a definition. **Find All References** (Alt+Shift+F12) lists matches in the right sidebar. **Go to References** (Shift+F12) jumps to a single match or opens an inline preview for multiple matches. **Peek → Peek References** explicitly opens a preview. Desktop and standalone Kode runtimes include a TypeScript-Go compiler; language queries run on the host with the worktree, including SSH environments. Set `KODE_TYPESCRIPT_LSP` on that host to override the bundled compiler with an absolute path to a compiler that supports `--lsp --stdio`. Other languages have syntax highlighting when supported by Monaco, but not workspace-wide semantic navigation yet.
- The TypeScript and JavaScript worker provides completion, renaming, formatting, applicable refactorings and import organization for documents loaded in the editor.
- Select source and use **Ctrl/Cmd+L** to add the text and its location to the current draft. **Ctrl/Cmd+Shift+L** adds the quote to a new chat draft. Click a quoted line range in the draft to reopen the original selection. **Create Rule** previews a manual project rule from a selection on hosts that support rule creation.

## Editor bridge

The built-in editor runs in an isolated frame so its DOM, styles and workers do not interfere with the surrounding workspace. The host supplies scoped workspace operations over the private `window.kodeReader` message port; the engine and bridge are built together.

The [editor engine](reader.js) installs its message handler before sending `{type: "ready"}`. Locations use one-based lines and UTF-16 columns.

| Direction      | Message                                                                                            | Behavior                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host to reader | `document`                                                                                         | Sends the path, contents, revision, edit generation, reveal request ID, and viewport. A historical document has a distinct model.                                |
| Host to reader | `preferences`, `palette`, `editorAction`                                                           | Applies editor settings, Kode theme colors and typography, or runs an editor action.                                                                             |
| Host to reader | `formatForSave`                                                                                    | Supplies an ID, path, and proposed contents. The reader returns `formatForSaveResult` using the Monaco formatter when available.                                 |
| Host to reader | `patch`, `command`, `openPaths`, `focus`                                                           | Supplies the current file comparison, invokes a semantic command, identifies open workspace tabs, or focuses Monaco.                                             |
| Reader to host | `edit`, `save`                                                                                     | Echo the path and generation of a document marked editable. An edit supplies contents. Save flushes pending writes.                                              |
| Reader to host | `view`, `open`, `back`, `forward`, `source`                                                        | Supply the viewport. To open a query result, also supply the query ID and result index.                                                                          |
| Reader to host | `query`                                                                                            | Supply a kind, presentation (`peek`, `results`, or `jump`), viewport, and optional symbol range. The reply carries the same ID and either locations or an error. |
| Reader to host | `read`, `list`, `search`                                                                           | Supply an integer request ID and a workspace-relative path or query. The reply is `{type: "response", id, value}`.                                               |
| Reader to host | `palette`, `files`, `searchContents`, `createRule`, `quote`, `quoteNew`, `quoteRule`, `comparison` | Open the relevant host control, request selected text or a symbol for chat/rule drafting, or report comparison visibility.                                       |
