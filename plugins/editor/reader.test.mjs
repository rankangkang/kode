import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { chromium } from "playwright";
import { buildEditorHtml } from "./build.ts";
import { mountEditor } from "../../apps/web/src/editor/runtime.ts";

NodeTest.test(
  "reference navigation distinguishes inline Peek from the results sidebar and restores the source selection",
  async () => {
    const html = await buildEditorHtml();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
      page.setDefaultTimeout(8000);
      await page.route("http://localhost/reader", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<button id="outside" type="button">outside</button><iframe style="display:none;width:950px;height:660px"></iframe>',
        }),
      );
      await page.goto("http://localhost/reader");
      await page.addScriptTag({ content: "window.mountEditor = " + mountEditor.toString() });
      await page.evaluate((html) => {
        const files = {
          "entry.ts": "\n".repeat(35) + "export function run() { return 3; }",
          "caller.ts": 'import { run } from "./entry";\nexport const output = run();',
          "entry.py": "from helper import run\nresult = run()",
          "helper.py": "def run():\n    return 3",
        };
        let requestId = 0;
        let path = "entry.ts";
        let origin;
        const first = { line: 36, column: 19, anchorLine: 36, anchorColumn: 17, scrollTop: 160 };
        window.mountEditor(
          document.querySelector("iframe"),
          html,
          (port) => {
            const send = (viewport) =>
              port.postMessage({
                type: "document",
                supportsSourceNavigation: true,
                supportsCreateRule: true,
                editable: true,
                generation: requestId + 1,
                contents: files[path],
                path,
                viewport,
                requestId: ++requestId,
              });
            window.requestQuote = () =>
              new Promise((resolve) => {
                port.addEventListener("message", function receive({ data }) {
                  if (data.type !== "selection") return;
                  port.removeEventListener("message", receive);
                  resolve(data.value);
                });
                port.postMessage({ type: "selection" });
              });
            window.setPreferences = (quoteShortcuts) =>
              port.postMessage({
                type: "preferences",
                lineNumbers: false,
                wordWrap: true,
                languageTools: true,
                tabCompletion: true,
                formatOnSave: false,
                quoteShortcuts,
              });
            window.setLanguageNavigation = (extended, allowed = true) =>
              port.postMessage({
                type: "languageNavigation",
                allowed,
                extended,
                extensions: [".py"],
              });
            window.setPalette = (appearance, codeSize = 13) =>
              port.postMessage({
                type: "palette",
                appearance,
                glass: { opacity: "80%", blur: "12px", saturation: "1.14" },
                colors: {
                  background: "#191919",
                  foreground: "#eeeeee",
                  "code-background": "#272727",
                  "code-foreground": "#eeeeee",
                  popover: "#202020",
                  "popover-foreground": "#eeeeee",
                  accent: "#303030",
                  "accent-foreground": "#eeeeee",
                  border: "#404040",
                  input: "#505050",
                  "muted-foreground": "#aaaaaa",
                  primary: "#4b81cf",
                  "primary-foreground": "#ffffff",
                  ring: "#4b81cf",
                  "info-foreground": "#90b8e7",
                  "warning-foreground": "#dcb579",
                  "destructive-foreground": "#df9696",
                  "diff-addition": "#71bf8a",
                  "diff-deletion": "#dc9290",
                  "diff-modified": "#90b8e7",
                  scrollbar: "#666666",
                  "scrollbar-hover": "#888888",
                  "search-match": "#8c6c1f",
                  "search-active": "#eea52b",
                  "search-active-foreground": "#21180a",
                },
                typography: {
                  sans: "system-ui, sans-serif",
                  mono: "monospace",
                  codeSize,
                  interfaceSize: 16,
                  radius: "8px",
                  smoothing: "antialiased",
                },
              });
            window.requestFormatForSave = () =>
              port.postMessage({
                type: "formatForSave",
                id: 7,
                path: "entry.ts",
                contents: "export const value={answer:42}",
              });
            window.switchTab = (name, viewport) => {
              path = name;
              const activeRequest = name === "entry.ts" ? requestId : 100;
              port.postMessage({
                type: "document",
                path,
                requestId: activeRequest,
                generation: activeRequest,
                editable: true,
                contents: files[name],
                openPaths: Object.keys(files),
                ...(viewport ? { viewport } : { line: 1 }),
              });
            };
            window.openPlain = () =>
              port.postMessage({
                type: "document",
                path: "notes.txt",
                requestId: 201,
                generation: 201,
                editable: true,
                contents: "Reading notes",
                line: 1,
              });
            window.openHistorical = () =>
              port.postMessage({
                type: "document",
                path: "entry.ts",
                requestId: 200,
                generation: 200,
                historical: true,
                revision: "b".repeat(40),
                editable: false,
                contents: "export function run() { return 4; }",
                line: 1,
                focus: false,
              });
            window.openFormattingExample = () =>
              port.postMessage({
                type: "document",
                path: "format.ts",
                requestId: 202,
                generation: 202,
                editable: true,
                contents: "const untouched={x:1};\nconst formatted={y:2};",
                viewport: { line: 2, column: 23, anchorLine: 2, anchorColumn: 1 },
              });
            window.openWideFile = (name) =>
              port.postMessage({
                type: "document",
                path: name,
                requestId: name === "wide-first.ts" ? 203 : 204,
                generation: name === "wide-first.ts" ? 203 : 204,
                editable: true,
                wordWrap: false,
                contents: "const " + name.replace(/[^a-z]/g, "") + " = '" + "x".repeat(400) + "';",
                viewport: { line: 1, column: 1, scrollTop: 0 },
              });
            window.openComparison = () => {
              port.postMessage({ type: "patch", patch: "diff --git a/entry.ts b/entry.ts" });
              port.postMessage({ type: "editorAction", action: "diff", focus: false });
            };
            window.referenceRequests = [];
            window.openReference = () => {
              origin = window.referenceRequests.at(-1).viewport;
              path = "caller.ts";
              send({ line: 2, column: 23 });
            };
            window.requestReferences = () =>
              port.postMessage({ type: "command", command: "references", presentation: "peek" });
            port.onmessage = ({ data }) => {
              if (data.type === "edit") {
                window.lastEdit = data;
                files[data.path] = data.contents;
              }
              if (data.type === "quote") {
                window.lastQuote = true;
                port.postMessage({ type: "selection" });
              }
              if (data.type === "quoteNew") {
                window.lastQuoteNew = data;
                port.postMessage({ type: "selection" });
              }
              if (data.type === "createRule") window.ruleRequested = true;
              if (data.type === "diffLayout") window.lastDiffLayout = data.layout;
              if (data.type === "formatForSaveResult") window.lastFormat = data;
              if (data.type === "save") window.lastSave = data;
              if (data.type === "query") {
                window.lastQuery = { ...data, path };
                if (data.kind === "references") {
                  window.referenceRequests.push(data);
                  if (window.referenceFailure || window.emptyReferences) {
                    port.postMessage({
                      type: "results",
                      queryId: data.queryId,
                      ...(window.referenceFailure
                        ? { error: window.referenceFailure }
                        : { locations: [] }),
                    });
                    return;
                  }
                }
                port.postMessage({
                  type: "results",
                  queryId: data.queryId,
                  locations: path.endsWith(".py")
                    ? [{ path: "helper.py", line: 1, column: 5, label: "helper.py" }]
                    : data.kind === "definition"
                      ? [{ path: "caller.ts", line: 2, column: 23, label: "caller.ts" }]
                      : [
                          { path: "entry.ts", line: 36, column: 17, label: "run" },
                          { path: "caller.ts", line: 1, column: 10, label: "run" },
                          { path: "caller.ts", line: 2, column: 23, label: "caller.ts" },
                        ],
                });
              }
              if (data.type === "read")
                port.postMessage({
                  type: "response",
                  id: data.id,
                  value: { contents: files[data.path], revision: "a".repeat(40) },
                });
              if (data.type === "source") {
                origin = data.viewport;
                send({ line: origin.line, column: origin.column });
              }
              if (data.type === "open") {
                origin = data.viewport;
                const python = path.endsWith(".py");
                path = python ? "helper.py" : "caller.ts";
                send(python ? { line: 1, column: 5 } : { line: 2, column: 23 });
              }
              if (data.type === "back") {
                path = "entry.ts";
                send(origin);
              }
              if (data.type === "view") {
                window.lastDocumentView = data;
                if (path === "entry.ts") window.lastViewport = data.viewport;
              }
            };
            window.readerReadyWhileHidden =
              getComputedStyle(document.querySelector("iframe")).display === "none";
            send(first);
            document.querySelector("iframe").style.display = "block";
          },
          () => {
            throw Error("Reader activation failed");
          },
        );
      }, html);
      const frame = page.frameLocator("iframe");
      await frame.locator('[data-uri="kode-workspace:/entry.ts"] .view-lines').waitFor();
      NodeAssert.equal(await page.evaluate(() => window.readerReadyWhileHidden), true);
      const editorRect = await frame.locator("#editor").evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      });
      NodeAssert.ok(editorRect.width > 0 && editorRect.height > 0);
      await page.evaluate(() => window.setPreferences());
      await page.evaluate(() => window.requestFormatForSave());
      await page.waitForFunction(() => window.lastFormat?.id === 7);
      NodeAssert.equal(typeof (await page.evaluate(() => window.lastFormat.contents)), "string");
      await page.keyboard.press("Shift+F12");
      const widget = frame.locator(".reference-zone-widget");
      await page.waitForFunction(() => window.referenceRequests[0]?.presentation === "peek");
      await widget.waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await widget.waitFor({ state: "hidden" });
      await page.keyboard.press("Alt+Shift+F12");
      await page.waitForFunction(() => window.referenceRequests[1]?.presentation === "results");
      await page.evaluate(() => window.requestReferences());
      await page.waitForFunction(() => window.referenceRequests[2]?.presentation === "results");
      await page.evaluate(() => window.openReference());
      await frame.locator('[data-uri="kode-workspace:/caller.ts"] .view-lines').waitFor();
      await page.keyboard.press("Alt+ArrowLeft");
      await frame.locator('[data-uri="kode-workspace:/entry.ts"] .view-lines').waitFor();
      const view = await page.evaluate(() => window.lastViewport);
      NodeAssert.equal(view.line, 36);
      NodeAssert.equal(view.anchorColumn, 17);
      NodeAssert.equal(view.column, 19);
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "ru");
      await page.locator("#outside").focus();
      await page.evaluate(() => window.openComparison());
      await frame.locator(".monaco-diff-editor").waitFor();
      NodeAssert.equal(await page.evaluate(() => document.activeElement?.id), "outside");
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "ru");
      await frame.getByRole("button", { name: "Show split diff" }).click();
      await page.waitForFunction(() => window.lastDiffLayout === "split");
      const original = frame.locator('#diff [data-uri="kode-base:/entry.ts"]');
      const originalSymbolLine = original
        .locator(".view-line")
        .filter({ hasText: /export.function.run/ });
      await originalSymbolLine.waitFor();
      await page.evaluate(() => window.setPalette("dark", 15));
      await page.frames()[1].waitForFunction(() => {
        const lines = [...document.querySelectorAll("#diff .view-lines")];
        const surfaces = [...document.querySelectorAll("#diff .monaco-editor[data-uri]")].map(
          (editor) => editor.querySelector(".monaco-editor-background"),
        );
        return (
          lines.length === 2 &&
          lines.every((line) => getComputedStyle(line).fontSize === "15px") &&
          surfaces.length === 2 &&
          surfaces.every(
            (surface) => surface && getComputedStyle(surface).backgroundColor === "rgb(25, 25, 25)",
          )
        );
      });
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "ru");
      await originalSymbolLine.getByText("run", { exact: true }).click();
      await page.keyboard.press("Alt+Shift+F12");
      await page.waitForFunction(
        () =>
          window.referenceRequests[3]?.presentation === "results" &&
          window.referenceRequests[3]?.viewport.diffSide === "original",
      );
      await widget.waitFor({ state: "hidden" });
      await page.keyboard.press("F12");
      await frame.locator('[data-uri="kode-workspace:/caller.ts"] .view-lines').waitFor();
      await page.keyboard.press("Alt+ArrowLeft");
      await original.locator(".view-lines").waitFor();
      await frame.locator("#back").click();
      await frame.locator("#editor").press("ControlOrMeta+f");
      const findWidget = frame.locator(".find-widget.visible");
      await findWidget.waitFor();
      const findInput = findWidget.locator('textarea[aria-label="Find"]');
      await findInput.fill("export function run");
      await findWidget.locator(".matchesCount").waitFor();
      NodeAssert.match(await findWidget.innerText(), /1/);
      await page.keyboard.press("Escape");
      await frame.locator("#editor").press("Control+g");
      const gotoLine = frame.locator(".quick-input-widget");
      await gotoLine.waitFor();
      await gotoLine.locator("input").fill("36");
      await gotoLine.locator("input").press("Enter");
      await frame
        .locator("#editor .view-line")
        .filter({ hasText: /export.function.run/ })
        .waitFor({ state: "attached" });
      await page.evaluate(() => window.setPalette("dark"));
      const runSymbol = frame.locator("#editor .view-line").getByText("run", { exact: true });
      await runSymbol.waitFor();
      await page
        .frames()[1]
        .waitForFunction(() =>
          [...document.querySelectorAll("#editor .view-line span")].some(
            (span) =>
              span.textContent === "run" && getComputedStyle(span).color === "rgb(229, 199, 135)",
          ),
        );
      await runSymbol.click();
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "");
      await page.keyboard.press("ControlOrMeta+l");
      await page.waitForFunction(() => window.lastQuote === true);
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "");
      await page.evaluate(() => (window.lastQuote = false));
      await runSymbol.click({ button: "right" });
      const menu = frame.getByRole("menu");
      const findReferences = menu.getByRole("menuitem", { name: /Find All References/ });
      await findReferences.waitFor();
      const items = await menu.getByRole("menuitem").allTextContents();

      for (const [index, title] of [
        "Go to Definition",
        "Go to Type Definition",
        "Go to Implementations",
        "Go to References",
        "Add Symbol to Current Chat",
        "Add to New Chat",
        "Create Rule",
        "Peek",
        "Find All References",
        "Find All Implementations",
        "Rename Symbol",
        "Change All Occurrences",
        "Format Document",
        "Format Document With",
        "Refactor",
        "Source Action",
        "Cut",
        "Copy",
        "Paste",
      ].entries()) {
        NodeAssert.ok(items[index]?.includes(title), items.join(", "));
      }
      NodeAssert.ok(
        await menu.evaluate((node) => {
          const theme = getComputedStyle(node);
          return (
            theme.getPropertyValue("--vscode-menu-background") &&
            theme.getPropertyValue("--vscode-menu-foreground")
          );
        }),
      );
      NodeAssert.equal(items.length, 19);
      NodeAssert.equal(
        await menu.getByRole("menuitem", { name: "Create Rule" }).getAttribute("aria-disabled"),
        "true",
      );
      await findReferences.click();
      await page.waitForFunction(() => window.referenceRequests[4]?.presentation === "results");
      await widget.waitFor({ state: "hidden" });
      await page.keyboard.press("Shift+F10");
      await findReferences.waitFor();
      await menu.getByRole("menuitem", { name: /Go to References/ }).click();
      await page.waitForFunction(() => window.referenceRequests[5]?.presentation === "peek");
      await widget.waitFor();
      await page.keyboard.press("Escape");
      await runSymbol.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Peek", exact: true }).hover();
      await frame.getByRole("menuitem", { name: /Peek References/ }).click();
      await page.waitForFunction(() => window.referenceRequests[6]?.presentation === "peek");
      await widget.waitFor();
      await page.keyboard.press("Escape");
      await frame
        .locator("#editor .view-line:visible")
        .filter({ hasText: /export.function.run/ })
        .click();
      await page.keyboard.press("End");
      await page.keyboard.insertText("1");
      await page.waitForFunction(() => window.lastEdit?.contents.endsWith("}1"));
      await page.keyboard.press("ControlOrMeta+s");
      await page.waitForFunction(() => window.lastSave?.generation === window.lastEdit.generation);
      await page.keyboard.press("Shift+ArrowLeft");
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "1");
      await page.keyboard.press("Shift+F10");
      await menu.getByRole("menuitem", { name: /Add Selection to Current Chat/ }).waitFor();
      await menu.getByRole("menuitem", { name: /Format Selection/ }).waitFor();
      NodeAssert.equal(
        await menu.getByRole("menuitem", { name: /Add Symbol to Current Chat/ }).count(),
        0,
      );
      await menu.getByRole("menuitem", { name: "Create Rule" }).click();
      await page.waitForFunction(() => window.ruleRequested);
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "1");
      await page.keyboard.press("ControlOrMeta+l");
      await page.waitForFunction(() => window.lastQuote === true);
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "1");
      await page.evaluate(() => window.switchTab("caller.ts"));
      await frame.locator('[data-uri="kode-workspace:/caller.ts"] .view-lines').waitFor();
      await page.evaluate(() => window.switchTab("entry.ts"));
      await frame.locator('[data-uri="kode-workspace:/entry.ts"] .view-lines').waitFor();
      NodeAssert.equal(await page.evaluate(() => window.requestQuote()), "1");
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction(() => window.lastEdit.contents.endsWith("return 3; }"));
      NodeAssert.equal(await page.evaluate(() => window.lastEdit.path), "entry.ts");
      await page.evaluate(() => window.switchTab("caller.ts"));
      await frame.locator('[data-uri="kode-workspace:/caller.ts"] .view-lines').waitFor();
      await frame
        .locator("#editor .view-line")
        .filter({ hasText: /export.const.output/ })
        .click();
      await page.keyboard.press("ControlOrMeta+Shift+l");
      await page.waitForFunction(() => window.lastQuoteNew?.type === "quoteNew");
      await page.locator("#outside").focus();
      await page.evaluate(() => window.openHistorical());
      await frame.locator('[data-uri*="revision%3D"] .view-lines').waitFor();
      NodeAssert.equal(await page.evaluate(() => document.activeElement?.id), "outside");
      await frame
        .locator('[data-uri*="revision%3D"] .view-lines')
        .getByText("run", { exact: true })
        .click({ button: "right" });
      await findReferences.waitFor();
      NodeAssert.equal(
        await menu
          .getByRole("menuitem", {
            name: /Rename Symbol|Format Document|Format Selection|Create Rule/,
          })
          .count(),
        0,
      );
      await page.keyboard.press("Escape");
      await frame.locator('[data-uri*="revision%3D"] .view-line:visible').first().click();
      // The host owns configurable shortcuts, including unassigning the default.
      await page.evaluate(() => {
        window.lastQuote = false;
        window.setPreferences([
          {
            key: "l",
            modKey: false,
            ctrlKey: false,
            metaKey: false,
            shiftKey: true,
            altKey: true,
          },
        ]);
      });
      // A reply on the same port confirms preferences were processed.
      await page.evaluate(() => window.requestQuote());
      await page.keyboard.press("ControlOrMeta+l");
      NodeAssert.equal(await page.evaluate(() => window.lastQuote), false);
      await page.keyboard.press("Alt+Shift+l");
      await page.waitForFunction(() => window.lastQuote === true);
      await page.evaluate(() => {
        window.lastQuote = false;
        window.setPreferences([]);
      });
      await page.evaluate(() => window.requestQuote());
      await page.keyboard.press("Alt+Shift+l");
      NodeAssert.equal(await page.evaluate(() => window.lastQuote), false);
      await page.evaluate(() => window.openPlain());
      await frame
        .locator('[data-uri="kode-workspace:/notes.txt"] .view-lines')
        .click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Copy", exact: true }).waitFor();
      NodeAssert.equal(
        await menu
          .getByRole("menuitem", { name: /References|Definition|Implementations|Refactor|Peek/ })
          .count(),
        0,
      );
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.switchTab("entry.py", { line: 2, column: 11 });
        window.setLanguageNavigation(true);
      });
      await frame.locator('[data-uri="kode-workspace:/entry.py"] .view-lines').waitFor();
      await page.keyboard.press("Shift+F10");
      await findReferences.waitFor();
      NodeAssert.equal(
        await menu.getByRole("menuitem", { name: /Rename Symbol|Refactor|Source Action/ }).count(),
        0,
      );
      await findReferences.click();
      await page.waitForFunction(
        () =>
          window.lastQuery?.path === "entry.py" &&
          window.lastQuery.kind === "references" &&
          window.lastQuery.presentation === "results",
      );
      await page.keyboard.press("F12");
      await frame.locator('[data-uri="kode-workspace:/helper.py"] .view-lines').waitFor();
      await page.evaluate(() => window.setLanguageNavigation(true, false));
      await page.keyboard.press("Shift+F10");
      await menu.getByRole("menuitem", { name: "Copy", exact: true }).waitFor();
      NodeAssert.equal(await findReferences.count(), 0);
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.setLanguageNavigation(false);
        window.switchTab("entry.ts", { line: 36, column: 19 });
        window.referenceFailure = "TypeScript service unavailable";
      });
      await runSymbol.click();
      // A configured quote chord wins over the editor's built-in save action.
      await page.evaluate(() => {
        window.lastQuote = false;
        window.lastSave = null;
        window.setPreferences([
          {
            key: "s",
            modKey: true,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
          },
        ]);
      });
      await page.evaluate(() => window.requestQuote());
      await page.keyboard.press("ControlOrMeta+s");
      await page.waitForFunction(() => window.lastQuote === true);
      NodeAssert.equal(await page.evaluate(() => window.lastSave), null);
      await page.evaluate(() => window.setPreferences([]));
      await page.evaluate(() => window.requestQuote());
      await page.keyboard.press("Shift+F12");
      await frame.getByText("TypeScript service unavailable").waitFor();
      NodeAssert.equal(await frame.getByText(/No references found/).count(), 0);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+F10");
      await menu.getByRole("menuitem", { name: "Peek", exact: true }).hover();
      await frame.getByRole("menuitem", { name: /Peek References/ }).click();
      await frame.getByText("TypeScript service unavailable").waitFor();
      NodeAssert.equal(await frame.getByText(/No references found/).count(), 0);
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.referenceFailure = null;
        window.emptyReferences = true;
      });
      await page.keyboard.press("Shift+F12");
      await frame
        .locator("#editor")
        .getByText(/No references found/)
        .waitFor();
      await page.evaluate(() => window.openFormattingExample());
      await frame.locator('[data-uri="kode-workspace:/format.ts"] .view-lines').waitFor();
      await page.keyboard.press("Shift+F10");
      await menu.getByRole("menuitem", { name: /Format Selection/ }).click();
      await page.waitForFunction(
        () => window.lastEdit?.contents === "const untouched={x:1};\nconst formatted = { y: 2 };",
      );
      await page.evaluate(() => window.openWideFile("wide-first.ts"));
      await frame.locator('[data-uri="kode-workspace:/wide-first.ts"] .view-lines').waitFor();
      await frame
        .locator('[data-uri="kode-workspace:/wide-first.ts"] .view-lines')
        .click({ position: { x: 10, y: 10 } });
      await page.keyboard.press("End");
      await page.waitForFunction(
        () =>
          window.lastDocumentView?.path === "wide-first.ts" &&
          window.lastDocumentView.viewport.scrollLeft > 0,
      );
      await page.evaluate(() => window.openWideFile("wide-second.ts"));
      await frame.locator('[data-uri="kode-workspace:/wide-second.ts"] .view-lines').waitFor();
      await page.waitForFunction(
        () =>
          window.lastDocumentView?.path === "wide-second.ts" &&
          window.lastDocumentView.viewport.scrollLeft === 0,
      );
    } finally {
      await browser.close();
    }
  },
);
