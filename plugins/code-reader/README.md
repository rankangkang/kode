# Code Reader

Code Reader powers Kode's Code Editor surface with Monaco. The independent package contains the editor, its worker, grammars, icons, and license notices.

Build from this directory:

```sh
npm ci
npm run build
```

In **Settings → Maintenance → Code Editor plugins**, choose `build/editor-plugins/code-reader.json` from the repository root, then enable Code Reader. Select **Code Editor** from the workspace panel or command palette. Install a newer package with the same ID to update it. Uninstall from the same settings section.

- Open a file from the sidebar or use **Ctrl/Cmd+P** to focus the file search. **Ctrl/Cmd+Shift+F** searches project contents and opens each match at its location.
- The editor menu controls Auto Save, Format on Save, line numbers, wrapping, blame and Tab completion. **Ctrl/Cmd+S** saves the current draft. Open tabs retain their editor models while you switch files.
- If the file changes on disk before a draft is saved, the editor pauses and asks whether to overwrite the file, discard your edits or cancel and keep editing.
- Click a gutter change marker or toggle **Diff view** to compare the file against HEAD. Switch between unified and split views, or jump to the previous or next change from the diff toolbar. **Open Source File** follows the focused side. The HEAD side opens a read-only revision. **Alt+Left/Right** moves through your navigation history.
- In TypeScript and JavaScript, **F12** jumps to a definition. **Find All References** (Alt+Shift+F12) lists matches in the right sidebar. **Go to References** (Shift+F12) jumps to a single match or opens an inline preview for multiple matches. **Peek → Peek References** explicitly opens a preview. The host runs language queries on the machine with the worktree. Set `KODE_TYPESCRIPT_LSP` to the absolute path of a TypeScript compiler that supports `--lsp --stdio` if one is unavailable.
- The TypeScript and JavaScript worker provides completion, renaming, formatting, applicable refactorings and import organization for documents loaded in the editor.
- Select source and use **Ctrl/Cmd+L** to add the text and its location to the current draft. **Ctrl/Cmd+Shift+L** adds the quote to a new chat draft. Click a quoted line range in the draft to reopen the original selection. **Create Rule** previews a manual project rule from a selection on hosts that support rule creation.

## Host API 2

A package is a JSON object with `manifest` and `html`. The [manifest](manifest.json) supplies the ID, version, language IDs, capabilities, and offered commands. The host verifies activation in a sandbox before installing a package. Workspace data travels over the sandbox's private `window.kodeReader` message port. The activation probe receives no workspace contents.

The [reader](reader.js) installs its message handler before sending `{type: "ready", apiVersion: 2}`. Locations use one-based lines and UTF-16 columns.

| Direction      | Message                                                                                                        | Behavior                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host to reader | `document`                                                                                                     | Sends the path, contents, revision, edit generation, reveal request ID, and viewport. A historical document has a distinct model.                                  |
| Host to reader | `preferences`, `palette`, `editorAction`                                                                       | Applies editor settings and Kode theme colors or runs an editor action.                                                                                            |
| Host to reader | `formatForSave`                                                                                                | Supplies an ID, path, and proposed contents. The reader returns `formatForSaveResult` using the Monaco formatter when available.                                   |
| Host to reader | `patch`, `command`, `openPaths`, `focus`                                                                       | Supplies the current file comparison, invokes a semantic command, identifies open workspace tabs, or focuses Monaco.                                               |
| Reader to host | `edit`, `save`                                                                                                 | Echo the path and generation of a document marked editable. An edit supplies contents. Save flushes pending writes.                                                |
| Reader to host | `view`, `open`, `back`, `forward`, `source`                                                                    | Supply the viewport. To open a query result, also supply the query ID and result index.                                                                            |
| Reader to host | `query`                                                                                                        | Supply a kind, presentation (`peek`, `results`, or `jump`), viewport, and optional symbol range. The reply carries the same ID and either locations or an error.   |
| Reader to host | `read`, `list`, `search`                                                                                       | Supply an integer request ID and a workspace-relative path or query. The reply is `{type: "response", id, value}`.                                                 |
| Reader to host | `palette`, `files`, `searchContents`, `createRule`, `quote`, `quoteNew`, `quoteRule`, `features`, `comparison` | Open the relevant host control, request selected text or a symbol for chat/rule drafting, announce supported editor capabilities, or report comparison visibility. |
