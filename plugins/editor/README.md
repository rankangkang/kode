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
- The editor menu and **Settings → Editor → Editing** share the same device-level preferences for Auto Save, Format on Save, line numbers, wrapping, blame, language tools and Tab completion. **Ctrl/Cmd+S** saves the current draft. Open tabs retain their editor models while you switch files.
- If the file changes on disk before a draft is saved, the editor pauses and asks whether to overwrite the file, discard your edits or cancel and keep editing.
- Click a gutter change marker or toggle **Diff view** to compare the file against HEAD. Switch between unified and split views, or jump to the previous or next change from the diff toolbar. **Open Source File** follows the focused side. The HEAD side opens a read-only revision. **Alt+Left/Right** moves through your navigation history.
- **F12** jumps to a definition. **Find All References** (Alt+Shift+F12) lists matches in the right sidebar. **Go to References** (Shift+F12) jumps to a single match or opens an inline preview for multiple matches. **Peek → Peek References** explicitly opens a preview. Language navigation depends on the language server and project setup; see [Language servers](#language-servers).
- The TypeScript and JavaScript worker provides completion, renaming, formatting, applicable refactorings and import organization for documents loaded in the editor. Other languages retain Monaco's syntax highlighting and basic editing features. Their workspace language servers currently provide navigation, not completion, diagnostics, renaming, or formatting.
- Select source and use **Ctrl/Cmd+L** to add the text and its location to the current draft. **Ctrl/Cmd+Shift+L** adds the quote to a new chat draft. Click a quoted line range in the draft to reopen the original selection. **Create Rule** previews a manual project rule from a selection on hosts that support rule creation.

## Language servers

Open **Settings → Editor → Language servers**, or choose **Language servers…** from the editor menu. Select the environment that holds the project. Kode checks for executables on that host's PATH (including SSH or WSL hosts), not on the machine displaying the editor. It starts the required server only when you request navigation, and releases it when idle. A detected executable is not a guarantee that its toolchain or project is configured.

| Language                | Language server | Setup on the host                                                                                                                                                     |
| ----------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript / JavaScript | TypeScript-Go   | Bundled with desktop and standalone Kode runtimes. To override it, set `KODE_TYPESCRIPT_LSP` to an absolute path to a compatible compiler supporting `--lsp --stdio`. |
| Python                  | Pyright         | `npm install -g pyright` ([instructions](https://github.com/microsoft/pyright/blob/main/docs/installation.md))                                                        |
| Go                      | gopls           | `go install golang.org/x/tools/gopls@latest` ([instructions](https://go.dev/gopls/))                                                                                  |
| Rust                    | rust-analyzer   | `rustup component add rust-analyzer rust-src` ([instructions](https://rust-analyzer.github.io/book/installation.html))                                                |
| C / C++ / Objective-C   | clangd          | [Install clangd](https://clangd.llvm.org/installation.html) and supply your project's compilation database.                                                           |
| Swift                   | SourceKit-LSP   | Install a [Swift toolchain with SourceKit-LSP](https://github.com/swiftlang/sourcekit-lsp) and build your project so the index is available.                          |

Install the server on the host, ensure its executable is on the Kode server's PATH, then refresh the language server list. Restart the Kode server if its environment variables have changed. Definition, reference, type-definition, implementation and incoming-call navigation are available when the language server advertises the corresponding capabilities. If the first Swift or C/C++ query is missing results while the project index is building, retry after indexing completes. Results must point to files inside the current workspace. Navigation in historical Git revisions remains TypeScript/JavaScript-only.

Swift projects outside SwiftPM may need a SourceKit-LSP-compatible build server. Kode does not generate project build configurations.

### Custom servers

Set the environment variable `KODE_LANGUAGE_SERVERS` on the host to a JSON array and restart the Kode server:

```json
[
  {
    "name": "Lua",
    "languageId": "lua",
    "extensions": [".lua"],
    "command": "/absolute/path/to/lua-language-server",
    "args": []
  }
]
```

The executable path must be absolute. Arguments and optional `initializationOptions` are passed to the configured stdio LSP server. Custom entries can replace the presets for their extensions; TypeScript and JavaScript retain the dedicated override above. Kode never loads an executable configuration from the project itself. Additional language servers require terminal access on the environment because some servers load or build project code.

## Editor bridge

The built-in editor runs in an isolated frame so its DOM, styles and workers do not interfere with the surrounding workspace. The host supplies scoped workspace operations over the private `window.kodeReader` message port; the engine and bridge are built together.

The [editor engine](reader.js) installs its message handler before sending `{type: "ready"}`. Locations use one-based lines and UTF-16 columns.

| Direction      | Message                                                                                            | Behavior                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host to reader | `document`                                                                                         | Sends the path, contents, revision, edit generation, reveal request ID, and viewport. A historical document has a distinct model.                                |
| Host to reader | `preferences`, `palette`, `editorAction`                                                           | Applies editor settings, Kode theme colors and typography, or runs an editor action.                                                                             |
| Host to reader | `languageNavigation`                                                                               | Supplies the environment's language navigation permissions and recognized file extensions.                                                                       |
| Host to reader | `formatForSave`                                                                                    | Supplies an ID, path, and proposed contents. The reader returns `formatForSaveResult` using the Monaco formatter when available.                                 |
| Host to reader | `patch`, `command`, `openPaths`, `focus`                                                           | Supplies the current file comparison, invokes a semantic command, identifies open workspace tabs, or focuses Monaco.                                             |
| Reader to host | `edit`, `save`                                                                                     | Echo the path and generation of a document marked editable. An edit supplies contents. Save flushes pending writes.                                              |
| Reader to host | `view`, `open`, `back`, `forward`, `source`                                                        | Supply the viewport. To open a query result, also supply the query ID and result index.                                                                          |
| Reader to host | `query`                                                                                            | Supply a kind, presentation (`peek`, `results`, or `jump`), viewport, and optional symbol range. The reply carries the same ID and either locations or an error. |
| Reader to host | `read`, `list`, `search`                                                                           | Supply an integer request ID and a workspace-relative path or query. The reply is `{type: "response", id, value}`.                                               |
| Reader to host | `palette`, `files`, `searchContents`, `createRule`, `quote`, `quoteNew`, `quoteRule`, `comparison` | Open the relevant host control, request selected text or a symbol for chat/rule drafting, or report comparison visibility.                                       |
