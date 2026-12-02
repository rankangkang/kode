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

Open **Settings → Editor → Language servers**, or choose **Language servers…** from the editor menu. Select the environment that holds the project. All language server configuration and installation is local to that host (including SSH, WSL and remote servers); it does not follow the browser or sync to other hosts. Kode checks executables without starting them, starts a server when you request navigation, and releases it when idle.

| Language                | Language server        | Setup                                                                                                                                                                               |
| ----------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript / JavaScript | TypeScript-Go          | Bundled. Host administrators can override it with an absolute `KODE_TYPESCRIPT_LSP` path supporting `--lsp --stdio`.                                                                |
| Python                  | Pyright                | Install in Kode, or install [Pyright](https://github.com/microsoft/pyright/blob/main/docs/installation.md) on the host.                                                             |
| PHP                     | Intelephense           | Install in Kode, or follow the [Intelephense guide](https://intelephense.com/docs). Definition and reference navigation are free; some other features require a commercial license. |
| Go                      | gopls                  | [Install gopls](https://go.dev/gopls/).                                                                                                                                             |
| Rust                    | rust-analyzer          | [Install rust-analyzer and rust-src](https://rust-analyzer.github.io/book/installation.html).                                                                                       |
| C / C++ / Objective-C   | clangd                 | [Install clangd](https://clangd.llvm.org/installation.html) and supply your project's compilation database.                                                                         |
| Swift                   | SourceKit-LSP          | Install a [Swift toolchain with SourceKit-LSP](https://github.com/swiftlang/sourcekit-lsp) and build your project.                                                                  |
| Java                    | Eclipse JDT LS         | [Install a supported JDK and the JDT LS wrapper](https://github.com/eclipse-jdtls/eclipse.jdt.ls).                                                                                  |
| Kotlin                  | Kotlin Language Server | [Install the Kotlin language server and its required JDK](https://github.com/fwcd/kotlin-language-server).                                                                          |
| Ruby                    | Ruby LSP               | [Install Ruby LSP for the project's Ruby version](https://github.com/Shopify/ruby-lsp/blob/main/jekyll/editors.markdown).                                                           |
| C#                      | csharp-ls              | [Install the required .NET SDK and csharp-ls](https://github.com/razzmatazz/csharp-language-server).                                                                                |
| Lua                     | LuaLS                  | [Install LuaLS](https://github.com/LuaLS/lua-language-server).                                                                                                                      |

**Install** downloads Pyright or Intelephense into Kode's private language-server directory when Node.js and npm are available on the selected host. It does not change global packages or run npm lifecycle scripts. Other presets provide their installation guide and detect host executables on PATH. After installing one manually, refresh the list. If the host PATH changed, restart the Kode server.

Disable a server without removing its configuration, or uninstall only the copy Kode installed. An enabled custom mapping takes precedence over presets for overlapping extensions. Removing or disabling it restores any other enabled mapping.

Go to definition, find references, type definition, implementation and incoming-call navigation depend on the server's advertised capabilities and the project setup. A detected executable does not guarantee its toolchain is configured. Retrying after indexing may help on large projects. Results must point inside the current workspace. Navigation in Git revisions remains TypeScript/JavaScript-only.

### Custom servers

Choose **Add custom server** and enter a name, the language ID (for example `php`), file extensions (for example `.php, .phtml`), the absolute path to the executable on the selected host, and one argument per line. For [Phpactor](https://phpactor.readthedocs.io/en/master/lsp/running.html), use its installed executable and the argument `language-server`. Save, edit, enable, disable or remove the configuration without restarting Kode. Removing a custom configuration does not delete the executable. Do not enter credentials in arguments.

Existing administrative `KODE_LANGUAGE_SERVERS` JSON configuration is still supported (including optional `initializationOptions`). Those entries are shown as host-managed and are changed on the host, followed by a server restart. Explicit app settings take priority over host-variable mappings. TypeScript/JavaScript retain their dedicated bundled server and override. Kode never discovers executable configuration from the project itself.

Additional language servers require terminal access on the environment because some servers load or build project code. Changing configuration or managing installations also requires permission to change environment settings.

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
