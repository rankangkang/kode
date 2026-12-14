import * as monaco from "./editor.js";
import { applyEditorPalette, editorPresentation } from "./theme.js";
import { matchesKeybindingShortcut } from "@t3tools/shared/keybindingMatching";
import { PasteAction } from "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import { workspaceModels } from "./previewModels.js";
import { SymbolNavigationAction } from "monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands.js";
import { ReferencesController } from "monaco-editor/editor/contrib/gotoSymbol/browser/peek/referencesController.js";
import { ReferencesModel } from "monaco-editor/editor/contrib/gotoSymbol/browser/referencesModel.js";
import { createCancelablePromise } from "monaco-editor/base/common/async.js";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions.js";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands.js";
import {
  ContextKeyExpr,
  IContextKeyService,
} from "monaco-editor/platform/contextkey/common/contextkey.js";
import { IQuickInputService } from "monaco-editor/platform/quickinput/common/quickInput.js";
import {
  getJavaScriptWorker,
  getTypeScriptWorker,
  javascriptDefaults,
  JsxEmit,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
  typescriptDefaults,
} from "monaco-editor/languages/features/typescript/register.js";

const port = window.kodeReader;
const zh = (window.kodeReaderLocale || navigator.language).toLowerCase().startsWith("zh");
const text = (en, cn) => (zh ? cn : en);
const surface = document.querySelector("#editor");
const comparison = document.querySelector("#comparison");
const notice = document.querySelector("#notice");
const callbacks = new Map();
const searches = new Map();
const failedReferenceQueries = new WeakSet();
let sequence = 0;
let doc;
let code;
let marks;
let patch = "";
let diff;
let comparisonEditor;
let lastDiffSide = "modified";
let baseline;
let baseRevision;
let comparisonPath;
let emptyBase;
let comparisonLayout = "stacked";
let previousPath;
let noticeTimer;
let documentEpoch = 0;
const documentModels = new Map();
const documentViewStates = new Map();
const MAX_CACHED_DOCUMENTS = 24;
const defaultPreferences = {
  lineNumbers: true,
  wordWrap: false,
  languageTools: true,
  tabCompletion: true,
  formatOnSave: false,
};
let preferences = { ...defaultPreferences };
let quoteShortcuts = [
  { key: "l", modKey: true, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false },
];
let saveInProgress = false;
let presentationOptions = editorPresentation;
let enabledLanguageTools = true;
const readerContextMenu = new MenuId("KodeReaderEditorContext");
let languageToolsKey;
let createRuleKey;
let navigationAllowed = true;
let extendedNavigation = false;
let navigationExtensions = [];
const navigationContexts = [];

function applyPalette(data) {
  const next = applyEditorPalette(data);
  const fontChanged =
    presentationOptions.fontFamily !== next.fontFamily ||
    presentationOptions.fontSize !== next.fontSize;
  const editor = activeEditor();
  const view = fontChanged ? editor?.saveViewState() : null;
  const position = editor?.getPosition();
  const cursorVisible =
    view && position && editor.getVisibleRanges().some((range) => range.containsPosition(position));
  presentationOptions = next;
  code?.updateOptions(presentationOptions);
  comparisonEditor?.updateOptions(presentationOptions);
  if (view) editor.restoreViewState(view);
  if (cursorVisible)
    editor.revealPositionInCenterIfOutsideViewport(position, monaco.editor.ScrollType.Immediate);
}
let formatSequence = 0;

function languageForPath(path) {
  const lower = path.toLowerCase();
  if (/\.[cm]?tsx?$/.test(lower)) return "typescript";
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  )
    return "javascript";
  if (lower.endsWith(".json") || lower.endsWith(".jsonc") || lower.endsWith(".code-workspace"))
    return "json";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".scss")) return "scss";
  if (lower.endsWith(".less")) return "less";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return undefined;
}

function isTypeScriptModel(model) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(model.uri.path);
}

function isHistoricalModel(model) {
  return model.uri.scheme === "kode-base" || model.uri.query.startsWith("revision=");
}

function supportsNavigation(model) {
  return (
    navigationAllowed &&
    model &&
    (isTypeScriptModel(model) ||
      (extendedNavigation &&
        !isHistoricalModel(model) &&
        navigationExtensions.some((extension) => model.uri.path.toLowerCase().endsWith(extension))))
  );
}

function applyLanguageNavigation(data) {
  navigationAllowed = data.allowed === true;
  extendedNavigation = data.extended === true;
  navigationExtensions = data.extensions;
  for (const update of navigationContexts) update();
}

function configureLanguageDefaults() {
  const compilerOptions = {
    allowNonTsExtensions: true,
    allowJs: true,
    module: ModuleKind.ESNext,
    target: ScriptTarget.ES2020,
    moduleResolution: ModuleResolutionKind.NodeJs,
    jsx: JsxEmit.React,
  };
  for (const defaults of [typescriptDefaults, javascriptDefaults]) {
    defaults.setCompilerOptions(compilerOptions);
    defaults.setModeConfiguration({
      ...defaults.modeConfiguration,
      definitions: false,
      references: false,
    });
    defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
    defaults.setEagerModelSync(true);
  }
}

function registerSemanticColors() {
  // TypeScript's "2020" classifications encode the token type in the upper byte.
  const legend = {
    tokenTypes: [
      "class",
      "enum",
      "interface",
      "namespace",
      "typeParameter",
      "type",
      "parameter",
      "variable",
      "enumMember",
      "property",
      "function",
      "method",
    ],
    tokenModifiers: [],
  };
  for (const [language, getWorker] of [
    ["typescript", getTypeScriptWorker],
    ["javascript", getJavaScriptWorker],
  ]) {
    monaco.languages.registerDocumentRangeSemanticTokensProvider(
      [
        { language, scheme: "kode-workspace" },
        { language, scheme: "kode-base" },
      ],
      {
        getLegend: () => legend,
        async provideDocumentRangeSemanticTokens(model, range, cancel) {
          if (!preferences.languageTools || model.getValueLength() > 1024 * 1024) return null;
          const version = model.getVersionId();
          const start = model.getOffsetAt(range.getStartPosition());
          const length = model.getOffsetAt(range.getEndPosition()) - start;
          const factory = await getWorker();
          if (cancel.isCancellationRequested || model.isDisposed()) return null;
          const worker = await factory(model.uri);
          if (cancel.isCancellationRequested || model.isDisposed()) return null;
          const spans = await worker.kodeSemanticSpans(model.uri.toString(), start, length);
          if (
            cancel.isCancellationRequested ||
            model.isDisposed() ||
            version !== model.getVersionId()
          )
            return null;
          const data = [];
          let previousLine = 1;
          let previousColumn = 1;
          for (let i = 0; i < spans.length; i += 3) {
            const tokenType = (spans[i + 2] >> 8) - 1;
            if (tokenType < 0 || tokenType >= legend.tokenTypes.length) continue;
            const { lineNumber, column } = model.getPositionAt(spans[i]);
            data.push(
              lineNumber - previousLine,
              column - (lineNumber === previousLine ? previousColumn : 1),
              spans[i + 1],
              tokenType,
              0,
            );
            previousLine = lineNumber;
            previousColumn = column;
          }
          return { data: Uint32Array.from(data) };
        },
      },
    );
  }
}

async function formatForSave(contents, path) {
  if (
    contents.length > 1024 * 1024 ||
    !["typescript", "javascript"].includes(languageForPath(path))
  )
    return contents;
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;";
  document.body.append(host);
  const language = languageForPath(path);
  const model = monaco.editor.createModel(
    contents,
    language,
    monaco.Uri.from({ scheme: "kode-format", path: "/" + path, query: String(++formatSequence) }),
  );
  const editor = monaco.editor.create(host, {
    model,
    automaticLayout: false,
    readOnly: false,
    domReadOnly: false,
    minimap: { enabled: false },
    lineNumbers: "off",
    scrollBeyondLastLine: false,
  });
  try {
    const action = editor.getAction("editor.action.formatDocument");
    if (!action) return contents;
    await action.run();
    return model.getValue();
  } catch {
    return contents;
  } finally {
    editor.dispose();
    model.dispose();
    host.remove();
  }
}

async function handleFormatForSave(data) {
  if (
    !data ||
    typeof data.id !== "number" ||
    typeof data.path !== "string" ||
    typeof data.contents !== "string"
  )
    return;
  const contents = await formatForSave(data.contents, data.path);
  port.postMessage({
    type: "formatForSaveResult",
    id: data.id,
    path: data.path,
    ...(typeof data.generation === "number" ? { generation: data.generation } : {}),
    contents,
  });
}

function applyPreferences(next) {
  preferences = { ...preferences, ...next };
  if (preferences.languageTools !== enabledLanguageTools) {
    enabledLanguageTools = preferences.languageTools;
    languageToolsKey?.set(enabledLanguageTools);
    for (const defaults of [typescriptDefaults, javascriptDefaults]) {
      defaults.setModeConfiguration({
        ...defaults.modeConfiguration,
        completionItems: enabledLanguageTools,
        hovers: enabledLanguageTools,
        rename: enabledLanguageTools,
        signatureHelp: enabledLanguageTools,
        codeActions: enabledLanguageTools,
      });
    }
  }
  if (!code) return;
  const lineNumbers =
    preferences.lineNumbers === false
      ? "off"
      : preferences.lineNumbers === "relative"
        ? "relative"
        : "on";
  code.updateOptions({
    lineNumbers,
    "semanticHighlighting.enabled": preferences.languageTools,
    wordWrap: preferences.wordWrap ? "on" : "off",
    quickSuggestions: preferences.languageTools !== false,
    suggestOnTriggerCharacters: preferences.languageTools !== false,
    tabCompletion: preferences.tabCompletion === false ? "off" : "on",
  });
  diff?.updateOptions({ lineNumbers, diffWordWrap: preferences.wordWrap ? "on" : "off" });
}

function symbolAt(editor = activeEditor(), position = editor?.getPosition()) {
  const model = editor?.getModel();
  if (!model || !position) return undefined;
  const word = model.getWordAtPosition(position);
  if (!word) return undefined;
  return {
    text: model.getValueInRange(
      new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
    ),
    startColumn: word.startColumn,
    endColumn: word.endColumn,
  };
}

function documentKey(data) {
  return data.historical
    ? `revision:${data.revision ?? ""}:${data.path}`
    : `workspace:${data.path}`;
}

function documentUri(data) {
  return monaco.Uri.from({
    scheme: "kode-workspace",
    path: "/" + data.path,
    ...(data.historical
      ? { query: `revision=${encodeURIComponent(data.revision ?? "HEAD")}` }
      : {}),
  });
}

function rememberDocument(key, model) {
  documentModels.delete(key);
  documentModels.set(key, model);
  const state = code?.saveViewState();
  if (state) {
    documentViewStates.delete(key);
    documentViewStates.set(key, { state, requestId: doc.requestId, position: viewport() });
  }
}

function releaseClosedDocuments(data, activeKey) {
  const openPaths = Array.isArray(data.openPaths) ? new Set(data.openPaths) : null;
  for (const [key, model] of documentModels) {
    const isOpenWorkspaceFile = key.startsWith("workspace:");
    const path = isOpenWorkspaceFile ? key.slice("workspace:".length) : null;
    if (key !== activeKey && openPaths && path !== null && !openPaths.has(path)) {
      model.dispose();
      documentModels.delete(key);
      documentViewStates.delete(key);
    }
  }
  if (!openPaths)
    while (documentModels.size > MAX_CACHED_DOCUMENTS) {
      const oldest = documentModels.keys().next().value;
      if (!oldest || oldest === activeKey) break;
      documentModels.get(oldest)?.dispose();
      documentModels.delete(oldest);
      documentViewStates.delete(oldest);
    }
}

function request(type, input, cancel) {
  if (cancel?.isCancellationRequested) return Promise.resolve(null);
  const id = ++sequence;
  return new Promise((resolve) => {
    const finish = (value) => {
      subscription?.dispose();
      callbacks.delete(id);
      resolve(value);
    };
    const subscription = cancel?.onCancellationRequested(() => finish(null));
    callbacks.set(id, finish);
    port.postMessage(type === "query" ? { type, queryId: id, ...input } : { type, id, ...input });
  });
}

function showNotice(message, action) {
  clearTimeout(noticeTimer);
  notice.replaceChildren(message);
  if (action) {
    const button = document.createElement("button");
    button.textContent = action.label;
    button.onclick = action.run;
    notice.append(button);
  }
  notice.hidden = false;
  noticeTimer = setTimeout(
    () => {
      notice.hidden = true;
    },
    action ? 12000 : 4500,
  );
}

function activeEditor() {
  if (!diff) return code;
  return lastDiffSide === "original" ? diff.getOriginalEditor() : diff.getModifiedEditor();
}

function viewport(editor = activeEditor()) {
  const model = editor.getModel();
  const selection = editor.getSelection();
  const line = selection.positionLineNumber;
  const snippet = (n) =>
    n > 0 && n <= model.getLineCount() ? model.getLineContent(n).slice(0, 256) : undefined;
  return {
    ...(diff ? { diffSide: editor === diff.getOriginalEditor() ? "original" : "modified" } : {}),
    ...(diff && baseRevision ? { baseRevision } : {}),
    ...(diff && comparisonPath ? { basePath: comparisonPath } : {}),
    ...(diff && emptyBase ? { emptyBase: true } : {}),
    line,
    column: selection.positionColumn,
    anchorLine: selection.selectionStartLineNumber,
    anchorColumn: selection.selectionStartColumn,
    lineText: snippet(line),
    previousText: snippet(line - 1),
    nextText: snippet(line + 1),
    scrollTop: editor.getScrollTop(),
    scrollLeft: editor.getScrollLeft(),
  };
}

function restore(view, editor = code) {
  const model = editor.getModel();
  let line = Math.min(view.line, model.getLineCount());
  const matches = (n, value) =>
    value !== undefined &&
    n > 0 &&
    n <= model.getLineCount() &&
    model.getLineContent(n).slice(0, 256) === value;
  if (view.lineText !== undefined && !matches(line, view.lineText)) {
    let best = 0;
    for (let n = 1; n <= model.getLineCount(); n++) {
      const score =
        4 * Number(matches(n, view.lineText)) +
        Number(matches(n - 1, view.previousText)) +
        Number(matches(n + 1, view.nextText));
      if (
        score > best ||
        (score > 0 && score === best && Math.abs(n - view.line) < Math.abs(line - view.line))
      ) {
        best = score;
        line = n;
      }
    }
    if (best < 4)
      showNotice(
        text("The source line changed. Showing nearby editor.", "来源行已更改，已定位到附近代码。"),
      );
  }
  const delta = line - view.line;
  const selection = new monaco.Selection(
    Math.max(1, (view.anchorLine ?? view.line) + delta),
    view.anchorColumn ?? view.column,
    line,
    view.column,
  );
  editor.setSelection(selection);
  if (view.scrollLeft === undefined) editor.setScrollLeft(0);
  if (view.scrollTop === undefined) editor.revealRangeInCenterIfOutsideViewport(selection);
  else
    editor.setScrollTop(
      view.scrollTop + delta * editor.getOption(monaco.editor.EditorOption.lineHeight),
    );
  if (view.scrollLeft !== undefined) editor.setScrollLeft(view.scrollLeft);
}

function postView(type) {
  if (doc && code?.getModel())
    port.postMessage({
      type,
      path: doc.path,
      requestId: doc.requestId,
      canQuote: true,
      viewport: viewport(),
    });
}

async function locations(
  kind,
  position,
  cancel,
  editor = activeEditor(),
  presentation = "peek",
  includeDeclaration = true,
) {
  if (!preferences.languageTools) return [];
  const model = editor?.getModel();
  if (!model || !position) return [];
  if (
    !navigationAllowed ||
    (!isTypeScriptModel(model) && (!extendedNavigation || isHistoricalModel(model)))
  ) {
    if (kind === "references" && cancel) failedReferenceQueries.add(cancel);
    showNotice(
      !isTypeScriptModel(model) && isHistoricalModel(model)
        ? text(
            "Language navigation in Git revisions is only available for TypeScript and JavaScript.",
            "Git 历史版本的语言导航目前仅支持 TypeScript 和 JavaScript。",
          )
        : text(
            "Language navigation is unavailable for this file in the current environment.",
            "当前环境不支持此文件的语言导航。",
          ),
    );
    return [];
  }
  const epoch = documentEpoch;
  const source = viewport(editor);
  const symbol = symbolAt(editor, position);
  const response = await request(
    "query",
    {
      kind,
      presentation,
      ...(includeDeclaration ? {} : { includeDeclaration }),
      ...(symbol
        ? { symbol: symbol.text, startColumn: symbol.startColumn, endColumn: symbol.endColumn }
        : {}),
      viewport: { ...source, line: position.lineNumber, column: position.column },
    },
    cancel,
  );
  if (!response || epoch !== documentEpoch) return [];
  if (presentation === "results") return [];
  if (response.error) {
    if (kind === "references" && cancel) failedReferenceQueries.add(cancel);
    const word = editor.getModel().getWordAtPosition(position)?.word;
    showNotice(
      response.error,
      word && !doc.historical
        ? {
            label: text("Search workspace text", "搜索工作区文本"),
            run: async () => {
              if (doc.supportsContentSearch) {
                notice.hidden = true;
                port.postMessage({ type: "searchContents", viewport: source, selection: word });
                return;
              }
              const result = await request("search", { query: word });
              if (epoch !== documentEpoch) return;
              showNotice(
                (result?.matches ?? [])
                  .slice(0, 8)
                  .map((m) => m.path + ":" + m.lineNumber)
                  .join(" · ") || text("No matches", "未找到结果"),
              );
            },
          }
        : undefined,
    );
    return [];
  }
  const id = response.queryId;
  if (searches.size >= 16) searches.delete(searches.keys().next().value);
  searches.set(id, { source, results: response.locations });
  const word = editor.getModel().getWordAtPosition(position)?.word;
  return response.locations.map((hit) => ({
    uri: monaco.Uri.from({ scheme: "kode-result", authority: String(id), path: "/" + hit.path }),
    range: new monaco.Range(
      hit.line,
      hit.column,
      hit.endLine ?? hit.line,
      hit.endColumn ?? hit.column + (word?.length ?? 1),
    ),
  }));
}

function findReferences(editor = activeEditor()) {
  const position = editor?.getPosition();
  if (position) return locations("references", position, undefined, editor, "results");
}

function showCallers(editor = activeEditor()) {
  const position = editor.getPosition();
  const range = monaco.Range.fromPositions(position);
  const modelPromise = createCancelablePromise(async (token) => {
    const hits = await locations("callers", position, token, editor);
    return new ReferencesModel(hits, text("Incoming Calls", "调用方"));
  });
  ReferencesController.get(editor).toggleWidget(range, modelPromise, true);
}

function createComparisonEditor() {
  const instance = monaco.editor.createDiffEditor(document.querySelector("#diff"), {
    ...presentationOptions,
    automaticLayout: true,
    readOnly: true,
    originalEditable: false,
    useShadowDOM: false,
    editContext: false,
    minimap: { enabled: false },
    renderSideBySide: comparisonLayout === "split",
    useInlineViewWhenSpaceIsLimited: false,
    scrollBeyondLastLine: false,
  });
  for (const editor of [instance.getOriginalEditor(), instance.getModifiedEditor()]) {
    editor.onDidFocusEditorText(() => {
      lastDiffSide = editor === instance.getOriginalEditor() ? "original" : "modified";
      if (diff) postView("view");
    });
    useReaderContextMenu(editor);
    registerCallers(editor);
    registerEditorActions(editor);
    editor.onDidChangeCursorSelection(() => {
      if (diff && editor.hasWidgetFocus()) postView("view");
    });
    editor.onDidScrollChange(() => {
      if (diff && editor.hasWidgetFocus()) postView("view");
    });
  }
  return instance;
}

async function navigateComparison(kind, editor = activeEditor(), presentation = "peek") {
  const position = editor.getPosition();
  const hits = await locations(kind, position, undefined, editor, presentation);
  if (!hits.length || !diff) return;
  if (kind === "definition" && hits.length === 1) {
    const id = Number(hits[0].uri.authority);
    port.postMessage({ type: "open", queryId: id, index: 0, viewport: searches.get(id).source });
    return;
  }
  const title = text("Definitions", "定义");
  ReferencesController.get(editor).toggleWidget(
    monaco.Range.fromPositions(position),
    createCancelablePromise(async () => new ReferencesModel(hits, title)),
    true,
  );
}

function closeChanges(revealSource = false, focusEditor = true) {
  if (comparison.hidden) return;
  let position;
  if (revealSource) {
    position = viewport();
    if (lastDiffSide === "original") {
      let delta = 0;
      for (const change of diff.getLineChanges() ?? []) {
        if (change.originalStartLineNumber > position.line) break;
        if (position.line <= change.originalEndLineNumber) {
          delta = Math.max(1, change.modifiedStartLineNumber) - position.line;
          break;
        }
        delta =
          (change.modifiedEndLineNumber || change.modifiedStartLineNumber) -
          (change.originalEndLineNumber || change.originalStartLineNumber);
      }
      position = { line: Math.max(1, position.line + delta), column: position.column };
    }
  }
  if (comparison.contains(document.activeElement)) document.activeElement.blur();
  comparison.hidden = true;
  surface.hidden = false;
  const closing = diff;
  diff = undefined;
  closing?.setModel(null);
  baseline?.dispose();
  baseRevision = baseline = undefined;
  port.postMessage({ type: "comparison", comparing: false, path: doc?.path });
  if (position) restore(position);
  if (focusEditor) code.focus();
  if (position) postView("view");
}

async function openChanges(
  line,
  view = line === undefined ? viewport(code) : { line, column: 1 },
  focus = true,
) {
  if ((!patch && !view.diffSide) || doc.historical) return;
  const epoch = documentEpoch;
  const added = view?.emptyBase ?? /^--- \/dev\/null$/m.test(patch);
  const path = view?.basePath ?? previousPath ?? doc.path;
  const base = added
    ? { contents: "" }
    : await request("read", { path, revision: view?.baseRevision ?? "HEAD" });
  if (epoch !== documentEpoch || diff) return;
  if (!base || base.truncated)
    return showNotice(text("HEAD source unavailable", "无法读取 HEAD 源码"));
  const current = code.getModel();
  if (view.diffSide === "original" && comparisonLayout !== "split") {
    applyComparisonLayout("split");
  }
  baseRevision = base.revision;
  comparisonPath = path;
  emptyBase = added;
  baseline = monaco.editor.createModel(
    base.contents,
    current.getLanguageId(),
    monaco.Uri.from({ scheme: "kode-base", path: "/" + doc.path }),
  );
  const cursorVisible =
    !view.diffSide &&
    code
      .getVisibleRanges()
      .some((range) => range.containsPosition({ lineNumber: view.line, column: view.column ?? 1 }));
  // Blur before hiding so Monaco dispatches shortcuts to the focused comparison pane.
  if (surface.contains(document.activeElement)) document.activeElement.blur();
  comparison.hidden = false;
  surface.hidden = true;
  diff = comparisonEditor ??= createComparisonEditor();
  applyPreferences({});
  diff.setModel({ original: baseline, modified: current });
  const target =
    view?.diffSide === "original" ? diff.getOriginalEditor() : diff.getModifiedEditor();
  lastDiffSide = target === diff.getOriginalEditor() ? "original" : "modified";
  if (focus) target.focus();
  restore(view, target);
  if (line !== undefined && !view.diffSide) target.revealLineInCenter(line);
  else if (cursorVisible)
    target.revealPositionInCenterIfOutsideViewport(
      target.getPosition(),
      monaco.editor.ScrollType.Immediate,
    );
  port.postMessage({ type: "comparison", comparing: true, path: doc.path, diffSide: lastDiffSide });
  postView("view");
}

function decorate() {
  if (!marks || !code.getModel()) return;
  const decorations = [];
  for (const match of patch.matchAll(
    /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n([\s\S]*?)(?=^@@ |(?![\s\S]))/gm,
  )) {
    let line = Number(match[2]),
      removed = 0,
      added = 0;
    function change() {
      if (!removed && !added) return;
      const start = Math.max(1, line - added);
      const kind = added ? (removed ? "modified" : "added") : "deleted";
      decorations.push({
        range: new monaco.Range(start, 1, Math.max(start, line - 1), 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: "kode-" + kind,
          linesDecorationsTooltip: text("Show changes against HEAD", "查看与 HEAD 的差异"),
        },
      });
      removed = added = 0;
    }
    for (const row of match[4].split("\n")) {
      if (row.startsWith("-")) removed++;
      else if (row.startsWith("+")) {
        added++;
        line++;
      } else if (row.startsWith(" ")) {
        change();
        line++;
      }
    }
    change();
  }
  marks.set(decorations);
}

function registerCallers(editor) {
  editor.addAction({
    id: "kode.incomingCalls",
    label: text("Show Incoming Calls", "查看调用方"),
    precondition: "kodeLanguageTools && kodeNavigationSupported",
    run: () => showCallers(editor),
  });
}

function runEditorAction(actionId, editor = activeEditor()) {
  if (!editor) return;
  editor.focus();
  const action = editor.getAction(actionId);
  if (!action) {
    showNotice(
      text("This editor action is unavailable for this file.", "此文件不支持该编辑器操作。"),
    );
    return;
  }
  return action.run();
}

async function runSourceEdit(editor, action) {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection || !doc?.editable || diff || !preferences.languageTools) return;
  const language = model.getLanguageId();
  if (language !== "typescript" && language !== "javascript") return;
  const version = model.getVersionId();
  const fileName = model.uri.toString();
  const range = {
    pos: model.getOffsetAt(selection.getStartPosition()),
    end: model.getOffsetAt(selection.getEndPosition()),
  };
  const current = () =>
    doc?.editable && !diff && editor.getModel() === model && model.getVersionId() === version;
  const { tabSize, insertSpaces } = model.getOptions();
  const options = {
    tabSize,
    indentSize: tabSize,
    indentStyle: 2,
    convertTabsToSpaces: insertSpaces,
    newLineCharacter: model.getEOL(),
  };
  try {
    const factory = await (language === "typescript"
      ? getTypeScriptWorker()
      : getJavaScriptWorker());
    const worker = await factory(model.uri);
    if (!current()) return;
    let edits;
    if (action === "refactor") {
      const items = await worker.kodeRefactors(fileName, range);
      if (!current()) return;
      if (items.length === 0) {
        showNotice(text("No refactorings for this selection.", "所选代码没有可用的重构。"));
        return;
      }
      const choice = await StandaloneServices.get(IQuickInputService).pick(
        items.map(({ refactor, name, description }) => ({ refactor, name, label: description })),
        { placeHolder: text("Choose a refactoring", "选择重构操作") },
      );
      if (!choice || !current()) return;
      edits = await worker.kodeRefactorEdits(
        fileName,
        range,
        choice.refactor,
        choice.name,
        options,
      );
    } else {
      edits = await worker.kodeOrganizeImports(fileName, options);
    }
    if (!current()) return;
    if (!edits?.length) {
      showNotice(text("No changes to apply.", "没有可应用的更改。"));
      return;
    }
    editor.pushUndoStop();
    editor.executeEdits(
      "kode.sourceEdit",
      edits.map((edit) => ({
        range: monaco.Range.fromPositions(
          model.getPositionAt(edit.span.start),
          model.getPositionAt(edit.span.start + edit.span.length),
        ),
        text: edit.newText,
      })),
    );
    editor.pushUndoStop();
    editor.focus();
  } catch {
    showNotice(text("This source operation is unavailable.", "当前无法执行此源代码操作。"));
  }
}

function registerReaderMenu() {
  const contextKeys = StandaloneServices.get(IContextKeyService);
  languageToolsKey = contextKeys.createKey("kodeLanguageTools", preferences.languageTools);
  createRuleKey = contextKeys.createKey("kodeSupportsCreateRule", false);
  const language = ContextKeyExpr.regex("editorLangId", /^(typescript|javascript)$/);
  const navigation = ContextKeyExpr.has("kodeNavigationSupported");
  const semantic = ContextKeyExpr.and(ContextKeyExpr.has("kodeLanguageTools"), navigation);
  const atSymbol = ContextKeyExpr.and(
    ContextKeyExpr.or(language, navigation),
    ContextKeyExpr.has("kodeSymbolAtCursor"),
  );
  const symbol = ContextKeyExpr.and(semantic, atSymbol);
  const hasSelection = ContextKeyExpr.has("editorHasSelection");
  const writable = ContextKeyExpr.and(
    ContextKeyExpr.has("kodeLanguageTools"),
    language,
    ContextKeyExpr.not("editorReadonly"),
  );
  monaco.editor.addKeybindingRules([
    {
      keybinding: monaco.KeyCode.F12,
      command: "editor.action.revealDefinition",
      when: "editorTextFocus && kodeLanguageTools && editorHasDefinitionProvider",
    },
    {
      keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12,
      command: "editor.action.goToImplementation",
      when: "editorTextFocus && kodeLanguageTools && editorHasImplementationProvider",
    },
  ]);
  const nativeItems = MenuRegistry.getMenuItems(MenuId.EditorContext);
  const native = (id, group, order, when) => {
    const item = nativeItems.find((candidate) => candidate.command?.id === id);
    if (item)
      MenuRegistry.appendMenuItem(readerContextMenu, {
        ...item,
        group,
        order,
        when: ContextKeyExpr.and(item.when, when),
      });
  };
  const action = (id, title, group, order, when, run, keybindings) => {
    monaco.editor.addEditorAction({
      id,
      label: title,
      precondition: when?.serialize(),
      keybindingContext: "editorTextFocus",
      keybindings,
      run,
    });
    const command = { id, title };
    MenuRegistry.appendMenuItem(readerContextMenu, { command, group, order, when });
    MenuRegistry.appendMenuItem(MenuId.CommandPalette, { command, when });
  };
  native("editor.action.revealDefinition", "1_navigation", 1, symbol);
  native("editor.action.goToTypeDefinition", "1_navigation", 2, symbol);
  native("editor.action.goToImplementation", "1_navigation", 3, symbol);
  native("editor.action.goToReferences", "1_navigation", 4, symbol);
  action(
    "kode.addToChat",
    text("Add Selection to Current Chat", "将选区添加到当前聊天"),
    "1_navigation",
    5,
    hasSelection,
    (editor) => requestQuote("chat", editor),
  );
  action(
    "kode.addSymbolToChat",
    text("Add Symbol to Current Chat", "将符号添加到当前聊天"),
    "1_navigation",
    5,
    ContextKeyExpr.and(atSymbol, ContextKeyExpr.not("editorHasSelection")),
    (editor) => requestQuote("symbol", editor),
  );
  action(
    "kode.quoteNew",
    text("Add to New Chat", "添加到新聊天"),
    "1_navigation",
    6,
    ContextKeyExpr.or(hasSelection, atSymbol),
    (editor) => requestQuote("new", editor),
    [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL],
  );
  const ruleSupported = ContextKeyExpr.has("kodeSupportsCreateRule");
  const canCreateRule = ContextKeyExpr.and(ruleSupported, hasSelection);
  const rule = {
    id: "kode.createRuleFromSelection",
    title: text("Create Rule", "创建规则"),
    precondition: canCreateRule,
  };
  monaco.editor.addEditorAction({
    id: rule.id,
    label: rule.title,
    precondition: canCreateRule.serialize(),
    run: () => port.postMessage({ type: "createRule" }),
  });
  MenuRegistry.appendMenuItem(readerContextMenu, {
    command: rule,
    group: "1_navigation",
    order: 7,
    when: ruleSupported,
  });
  const peek = nativeItems.find((item) => item.submenu === MenuId.EditorContextPeek);
  if (peek)
    MenuRegistry.appendMenuItem(readerContextMenu, {
      ...peek,
      group: "1_navigation",
      order: 8,
      when: symbol,
    });
  action(
    "kode.findReferences",
    text("Find All References", "在侧栏查找所有引用"),
    "2_results",
    1,
    symbol,
    findReferences,
    [monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.F12],
  );
  action(
    "kode.results.implementation",
    text("Find All Implementations", "查找所有实现"),
    "2_results",
    2,
    symbol,
    (editor) => locations("implementation", editor.getPosition(), undefined, editor, "results"),
  );
  native("editor.action.rename", "3_edit", 1, writable);
  native("editor.action.changeAll", "3_edit", 2);
  native("editor.action.formatDocument", "3_edit", 3);
  native(
    "editor.action.formatSelection",
    "3_edit",
    4,
    ContextKeyExpr.and(
      ContextKeyExpr.not("editorReadonly"),
      ContextKeyExpr.has("editorHasDocumentSelectionFormattingProvider"),
    ),
  );
  action(
    "kode.formatWith",
    text("Format Document With…", "使用格式化工具…"),
    "3_edit",
    5,
    ContextKeyExpr.and(writable, ContextKeyExpr.has("editorHasDocumentFormattingProvider")),
    formatWith,
  );
  action("kode.refactor", text("Refactor…", "重构…"), "3_edit", 6, writable, (editor) =>
    runSourceEdit(editor, "refactor"),
  );
  action(
    "kode.sourceAction",
    text("Source Action…", "源代码操作…"),
    "3_edit",
    7,
    writable,
    async (editor) => {
      const choice = await StandaloneServices.get(IQuickInputService).pick(
        [{ label: text("Organize Imports", "整理导入") }],
        { placeHolder: text("Choose a source action", "选择源代码操作") },
      );
      if (choice) await runSourceEdit(editor, "organizeImports");
    },
  );
  native("editor.action.clipboardCutAction", "4_clipboard", 1);
  native("editor.action.clipboardCopyAction", "4_clipboard", 2);
  native("editor.action.clipboardPasteAction", "4_clipboard", 3);
}

function registerReferenceCommands() {
  for (const action of SymbolNavigationAction.all()) {
    const { id } = action.desc;
    if (id !== "editor.action.goToReferences" && id !== "editor.action.referenceSearch.trigger")
      continue;
    const command = new (class extends action.constructor {
      async _getLocationModel(features, model, position, token) {
        // Providers can only return locations. The token identifies the failed lookup to its command.
        const references = await super._getLocationModel(features, model, position, token);
        if (!failedReferenceQueries.has(token)) return references;
        references.dispose();
      }
    })();
    CommandsRegistry.registerCommand({
      id,
      metadata: CommandsRegistry.getCommand(id)?.metadata,
      handler: (accessor, ...args) => command.run(accessor, ...args),
    });
  }
}

async function formatWith(editor) {
  const choice = await StandaloneServices.get(IQuickInputService).pick(
    [
      {
        label: "TypeScript / JavaScript",
        description: text("Built-in formatter", "内置格式化工具"),
      },
    ],
    { placeHolder: text("Choose a formatter", "选择格式化工具") },
  );
  if (choice) await runEditorAction("editor.action.formatDocument", editor);
}

function useReaderContextMenu(editor) {
  // Monaco's native controller reads this ID, including for keyboard-opened menus.
  Object.defineProperty(editor, "contextMenuId", { value: readerContextMenu });
  const atSymbol = editor.createContextKey("kodeSymbolAtCursor", false);
  const navigation = editor.createContextKey("kodeNavigationSupported", false);
  const updateNavigation = () => navigation.set(Boolean(supportsNavigation(editor.getModel())));
  navigationContexts.push(updateNavigation);
  editor.onDidChangeModel(updateNavigation);
  updateNavigation();
  const updateSymbol = () => atSymbol.set(Boolean(symbolAt(editor)));
  editor.onDidChangeCursorPosition(updateSymbol);
  editor.onDidChangeModel(updateSymbol);
  editor.onDidChangeModelContent(updateSymbol);
  updateSymbol();
}

function registerEditorActions(editor) {
  editor.addAction({
    id: "kode.createRule",
    label: text("Draft project rule in chat", "在聊天中起草项目规则"),
    run: () => requestQuote("rule"),
  });
}

async function saveDocument() {
  if (!doc?.editable || diff || saveInProgress) return;
  saveInProgress = true;
  try {
    port.postMessage({ type: "save", path: doc.path, generation: doc.generation });
  } finally {
    saveInProgress = false;
  }
}

function requestQuote(mode = "chat", editor = activeEditor()) {
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!editor || !model || !selection) return;
  if (mode !== "chat" && selection.isEmpty()) {
    const symbol = symbolAt(editor);
    if (mode === "symbol" && !symbol) return;
    const line = editor.getPosition().lineNumber;
    editor.setSelection(
      new monaco.Range(
        line,
        symbol?.startColumn ?? (model.getLineFirstNonWhitespaceColumn(line) || 1),
        line,
        symbol?.endColumn ?? model.getLineMaxColumn(line),
      ),
    );
  }
  port.postMessage({ type: mode === "rule" ? "quoteRule" : mode === "new" ? "quoteNew" : "quote" });
}

function editorAction(action, focus) {
  if (!code) return;
  if (action === "diff") return void openChanges(undefined, undefined, focus);
  if (action === "source") return closeChanges(true, focus);
  if (action === "save") return void saveDocument();
  if (action === "references") return void findReferences();
  if (action === "formatWith") return void formatWith(activeEditor());
  if (action === "refactor") return void runSourceEdit(activeEditor(), action);
  if (action === "sourceAction") return void activeEditor().trigger("kode", "kode.sourceAction");
  const actions = {
    format: "editor.action.formatDocument",
    formatSelection: "editor.action.formatSelection",
    rename: "editor.action.rename",
    implementation: "editor.action.goToImplementation",
    typeDefinition: "editor.action.goToTypeDefinition",
  };
  const actionId = actions[action];
  if (actionId) return void runEditorAction(actionId);
  showNotice(text("This editor action is unavailable.", "此编辑器操作不可用。"));
}

function initialize() {
  configureLanguageDefaults();
  registerReaderMenu();
  registerReferenceCommands();
  registerSemanticColors();
  // Native shortcut paste is available even when the sandbox disallows programmatic reads.
  PasteAction?.addImplementation(10001, "kode-sandbox-paste", () => {
    if (navigator.clipboard && document.featurePolicy?.allowsFeature("clipboard-read") !== false)
      return false;
    const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘V" : "Ctrl+V";
    showNotice(text(`Press ${shortcut} to paste here.`, `按 ${shortcut} 在此粘贴。`));
    return true;
  });
  const read = (uri) => {
    const source = searches.get(Number(uri.authority))?.source;
    const revision = source?.diffSide === "original" ? source.baseRevision : undefined;
    return request("read", { path: uri.path.slice(1), ...(revision ? { revision } : {}) });
  };
  code = monaco.editor.create(
    surface,
    {
      ...presentationOptions,
      model: null,
      automaticLayout: false,
      readOnly: true,
      domReadOnly: true,
      contextmenu: true,
      "semanticHighlighting.enabled": preferences.languageTools,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      // The iframe isolates styles. Keep popup menus in its themed document.
      useShadowDOM: false,
      editContext: false,
      glyphMargin: false,
      folding: true,
      lineNumbers: "on",
      stickyScroll: { enabled: true },
      quickSuggestions: true,
      suggestOnTriggerCharacters: true,
      tabCompletion: "on",
      gotoLocation: { multipleDefinitions: "peek" },
    },
    { textModelService: workspaceModels(read) },
  );
  const layout = () => {
    if (surface.hidden) return;
    const rect = surface.getBoundingClientRect();
    const width = rect.width || surface.clientWidth || window.innerWidth;
    const height = rect.height || surface.clientHeight || window.innerHeight;
    if (width > 0 && height > 0) code.layout({ width, height });
  };
  let layoutFrame;
  const scheduleLayout = () => {
    if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined;
      layout();
    });
  };
  // Embedded Peek editors receive explicit sizes from Monaco's split view.
  const resize = new ResizeObserver(() => {
    scheduleLayout();
  });
  resize.observe(surface);
  resize.observe(document.documentElement);
  resize.observe(document.body);
  window.addEventListener("resize", scheduleLayout);
  window.visualViewport?.addEventListener("resize", scheduleLayout);
  scheduleLayout();
  marks = code.createDecorationsCollection();
  const primary = [
    { scheme: "kode-workspace", language: "*" },
    { scheme: "kode-base", language: "*" },
  ];
  const forModel = (model) =>
    diff ? (model === baseline ? diff.getOriginalEditor() : diff.getModifiedEditor()) : code;
  monaco.languages.registerDefinitionProvider(primary, {
    provideDefinition: (model, pos, token) => locations("definition", pos, token, forModel(model)),
  });
  monaco.languages.registerReferenceProvider(primary, {
    provideReferences: (model, pos, context, token) =>
      locations("references", pos, token, forModel(model), "peek", context.includeDeclaration),
  });
  monaco.languages.registerTypeDefinitionProvider(primary, {
    provideTypeDefinition: (model, pos, token) =>
      locations("typeDefinition", pos, token, forModel(model)),
  });
  monaco.languages.registerImplementationProvider(primary, {
    provideImplementation: (model, pos, token) =>
      locations("implementation", pos, token, forModel(model)),
  });
  monaco.editor.registerEditorOpener({
    openCodeEditor(_from, uri, position) {
      if (uri.scheme !== "kode-result" || !position) return false;
      const id = Number(uri.authority);
      const match = searches.get(id);
      if (!match) return false;
      const line = position.startLineNumber ?? position.lineNumber;
      const column = position.startColumn ?? position.column;
      const index = match.results.findIndex(
        (hit) => hit.path === uri.path.slice(1) && hit.line === line && hit.column === column,
      );
      if (index < 0) return false;
      port.postMessage({ type: "open", queryId: id, index, viewport: match.source });
      return true;
    },
  });
  useReaderContextMenu(code);
  registerCallers(code);
  registerEditorActions(code);
  const hasChanges = code.createContextKey("kodeHasChanges", false);
  code.addAction({
    id: "kode.changes",
    label: text("Open Changes against HEAD", "查看相对 HEAD 的差异"),
    precondition: "kodeHasChanges",
    run: () => openChanges(),
  });
  code.onMouseDown((e) => {
    if (
      e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS &&
      e.target.position &&
      code
        .getModel()
        .getLineDecorations(e.target.position.lineNumber)
        ?.some((d) => d.options.linesDecorationsClassName?.startsWith("kode-"))
    ) {
      void openChanges(e.target.position.lineNumber);
    }
  });
  code.onDidChangeModelContent((event) => {
    if (event.isFlush || !doc?.editable || diff) return;
    const contents = code.getModel().getValue(undefined, true);
    if (contents === doc.contents) return;
    doc.contents = contents;
    port.postMessage({
      type: "edit",
      path: doc.path,
      generation: doc.generation,
      contents,
    });
  });
  code.onDidChangeCursorSelection(() => postView("view"));
  code.onDidScrollChange(() => postView("view"));
  return hasChanges;
}

let changed;
function command(kind, presentation = "peek") {
  const editor = activeEditor();
  if (!editor) return;
  if (kind === "references") return findReferences(editor);
  if (presentation === "results") {
    return locations(kind, editor.getPosition(), undefined, editor, presentation);
  }
  if (kind === "callers") return showCallers(editor);
  if (diff) return navigateComparison(kind, editor, presentation);
  const actions = {
    definition: "editor.action.revealDefinition",
    typeDefinition: "editor.action.peekTypeDefinition",
    implementation: "editor.action.peekImplementation",
  };
  const action = actions[kind];
  if (action) return runEditorAction(action, editor);
}
function showDocument(data) {
  if (!code) changed = initialize();
  const old = code.getModel();
  const key = documentKey(data);
  const same = old && doc && documentKey(doc) === key;
  const sameRequest = same && doc.requestId === data.requestId;
  const explicitReveal = data.viewport !== undefined || data.line != null;
  const navigated = !same || (!sameRequest && explicitReveal);
  const saved = same && (sameRequest || !explicitReveal) ? viewport() : null;
  const previousKey = doc && old ? documentKey(doc) : null;
  if (previousKey && old) rememberDocument(previousKey, old);
  closeChanges(false, false);
  doc = data;
  createRuleKey.set(data.supportsCreateRule === true);
  documentEpoch++;
  searches.clear();
  for (const finish of callbacks.values()) finish(null);
  let model = documentModels.get(key);
  if (!model) {
    model = monaco.editor.createModel(data.contents, languageForPath(data.path), documentUri(data));
    documentModels.set(key, model);
  } else if (model.getValue() !== data.contents) {
    if (same && sameRequest && data.formatted) {
      model.pushStackElement();
      model.pushEditOperations(
        [],
        [{ range: model.getFullModelRange(), text: data.contents }],
        () => null,
      );
      model.pushStackElement();
    } else {
      model.setValue(data.contents);
    }
  }
  if (code.getModel() !== model) code.setModel(model);
  code.updateOptions({
    readOnly: !data.editable,
    domReadOnly: !data.editable,
    ariaLabel: data.path,
    wordWrap: (data.wordWrap ?? preferences.wordWrap) ? "on" : "off",
  });
  applyPreferences({
    ...(data.lineNumbers !== undefined ? { lineNumbers: data.lineNumbers } : {}),
    ...(data.wordWrap !== undefined ? { wordWrap: data.wordWrap } : {}),
  });
  const cached = documentViewStates.get(key);
  // A tab still carries the reveal that originally opened it. Replaying that reveal
  // on every visit would discard the selection made since then.
  const resume = !same && cached && (cached.requestId === data.requestId || !explicitReveal);
  const view = saved ??
    (resume ? cached.position : data.viewport) ?? { line: data.line ?? 1, column: 1 };
  if (resume) code.restoreViewState(cached.state);
  else restore(view);
  releaseClosedDocuments(data, key);
  if (view.diffSide) void openChanges(view.line, view, data.focus !== false);
  decorate();
  if (navigated && data.focus !== false) code.focus();
  if (navigated && data.viewport?.query) void command(data.viewport.query);
}

const diffLayoutButton = document.querySelector("#diff-layout");
function applyComparisonLayout(layout) {
  comparisonLayout = layout;
  const split = layout === "split";
  diffLayoutButton.textContent = split ? text("Split", "并排") : text("Unified", "统一");
  diffLayoutButton.setAttribute(
    "aria-label",
    split ? text("Show unified diff", "显示统一差异") : text("Show split diff", "显示并排差异"),
  );
  diff?.updateOptions({ renderSideBySide: split });
}
applyComparisonLayout(comparisonLayout);
diffLayoutButton.onclick = () => {
  const next = comparisonLayout === "split" ? "stacked" : "split";
  diff?.getModifiedEditor().focus();
  applyComparisonLayout(next);
  port.postMessage({ type: "diffLayout", layout: next });
};
for (const [id, direction, label] of [
  ["#previous-change", "previous", text("Previous change", "上一处改动")],
  ["#next-change", "next", text("Next change", "下一处改动")],
]) {
  const button = document.querySelector(id);
  button.setAttribute("aria-label", label);
  button.title = label;
  button.onclick = () => {
    diff?.getModifiedEditor().focus();
    diff?.goToDiff(direction);
  };
}

document.querySelector("#baseline").textContent = text("HEAD ↔ Working Tree", "HEAD ↔ 工作区");
document.querySelector("#back").textContent = text("Open Source File ↗", "打开源码 ↗");
document.querySelector("#back").onclick = () =>
  doc.supportsSourceNavigation ? postView("source") : closeChanges(true);
document.addEventListener(
  "keydown",
  (e) => {
    if (
      !e.isComposing &&
      e.keyCode !== 229 &&
      doc &&
      activeEditor()?.hasTextFocus() &&
      !e.target.closest(".find-widget, .quick-input-widget, .peekview-widget")
    ) {
      const current = quoteShortcuts.some((shortcut) =>
        matchesKeybindingShortcut(e, shortcut, navigator.platform),
      );
      const newChat = (e.ctrlKey || e.metaKey) && e.code === "KeyL" && e.shiftKey && !e.altKey;
      if (current || newChat) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) requestQuote(current ? "chat" : "new");
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.code === "KeyW" && !e.shiftKey && !e.altKey && doc) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) postView("close");
      return;
    }
    if (
      (e.metaKey || e.ctrlKey) &&
      e.code === "KeyS" &&
      !e.shiftKey &&
      !e.altKey &&
      doc?.editable &&
      !diff
    ) {
      e.preventDefault();
      e.stopPropagation();
      void saveDocument();
      return;
    }
    if (
      e.key === "F12" &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      diff &&
      !e.target.closest(".peekview-widget")
    ) {
      e.preventDefault();
      e.stopPropagation();
      void navigateComparison("definition");
      return;
    }
    if (e.key === "Escape" && !e.repeat && !e.isComposing) {
      if (
        e.target.closest('[role="menu"], .quick-input-widget, .find-widget, .peekview-widget') ||
        activeEditor()
          ?.getDomNode()
          ?.querySelector(".peekview-widget, .find-widget.visible, .suggest-widget.visible") ||
        document.querySelector(".context-view:not([style*='display: none'])")
      )
        return;
      if (diff) {
        e.preventDefault();
        closeChanges(true);
        return;
      }
      notice.hidden = true;
      postView("dismiss");
    }
    if (
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      !e.altKey &&
      e.code === "KeyF" &&
      doc?.supportsContentSearch
    ) {
      e.preventDefault();
      e.stopPropagation();
      const editor = activeEditor();
      const selection = editor.getSelection();
      const model = editor.getModel();
      port.postMessage({
        type: "searchContents",
        viewport: viewport(editor),
        selection:
          selection.startLineNumber === selection.endLineNumber &&
          model.getValueLengthInRange(selection) <= 512
            ? model.getValueInRange(selection)
            : "",
      });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyP") {
      e.preventDefault();
      e.stopPropagation();
      postView(e.shiftKey ? "palette" : "files");
      return;
    }
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      postView(e.key === "ArrowLeft" ? "back" : "forward");
    }
  },
  true,
);
port.onmessage = ({ data }) => {
  if (data.type === "syncEdits") port.postMessage({ type: "editsSynced", id: data.id });
  else if (data.type === "formatForSave") void handleFormatForSave(data);
  else if (data.type === "preferences") {
    if (Array.isArray(data.quoteShortcuts)) quoteShortcuts = data.quoteShortcuts;
    applyPreferences(data);
    if (data.diffLayout === "stacked" || data.diffLayout === "split") {
      applyComparisonLayout(data.diffLayout);
    }
  } else if (data.type === "languageNavigation") applyLanguageNavigation(data);
  else if (data.type === "palette") applyPalette(data);
  else if (data.type === "document") showDocument(data);
  else if (data.type === "editorAction") editorAction(data.action, data.focus !== false);
  else if (data.type === "openPaths") {
    releaseClosedDocuments({ openPaths: data.openPaths }, doc ? documentKey(doc) : null);
  } else if (data.type === "focus" && code) activeEditor().focus();
  else if (data.type === "selection" && code) {
    const editor = activeEditor();
    const selection = editor.getSelection();
    const model = editor.getModel();
    const value =
      model.getValueLengthInRange(selection) <= 64000 ? model.getValueInRange(selection) : null;
    port.postMessage({ type: "selection", viewport: viewport(editor), value });
  } else if (data.type === "command" && code) {
    activeEditor().focus();
    void command(data.command, data.presentation);
  } else if (data.type === "patch") {
    patch = data.patch;
    previousPath = data.basePath;
    changed?.set(Boolean(patch));
    decorate();
  } else if (data.type === "results") callbacks.get(data.queryId)?.(data);
  else if (data.type === "response") callbacks.get(data.id)?.(data.value);
};
port.postMessage({ type: "ready" });
