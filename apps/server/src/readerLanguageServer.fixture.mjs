import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";

const rpc = createMessageConnection(
  new StreamMessageReader(process.stdin),
  new StreamMessageWriter(process.stdout),
);
let document;
let pendingIndex = false;
let exitOnOpen = false;
rpc.onRequest("initialize", ({ capabilities, initializationOptions }) => {
  if (!capabilities.general.positionEncodings.includes("utf-16"))
    throw new Error("position encoding");
  pendingIndex = initializationOptions?.simulateIndex === true;
  exitOnOpen = initializationOptions?.exitOnOpen === true;
  return { capabilities: { definitionProvider: true } };
});
rpc.onNotification("textDocument/didOpen", ({ textDocument }) => {
  if (exitOnOpen) process.exit(1);
  if (document) throw new Error("document still open");
  document = textDocument;
});
rpc.onNotification("textDocument/didClose", () => {
  document = undefined;
});
rpc.onRequest("textDocument/definition", async () => {
  if (document?.languageId !== "python") throw new Error("expected a Python document");
  const configuration = await rpc.sendRequest("workspace/configuration", {
    items: [{ section: "python" }],
  });
  if (configuration.length !== 1) throw new Error("configuration response missing");
  if (pendingIndex) {
    pendingIndex = false;
    const token = "initial-index";
    await rpc.sendRequest("window/workDoneProgress/create", { token });
    await rpc.sendNotification("$/progress", {
      token,
      value: { kind: "begin", title: "Indexing" },
    });
    await rpc.sendNotification("$/progress", { token, value: { kind: "end" } });
    return [];
  }
  const target = document.text.includes("second()") ? "second.py" : "first.py";
  const range = { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } };
  return [
    { uri: "untitled:virtual", range },
    { uri: NodeURL.pathToFileURL(NodePath.resolve("missing.py")).href, range },
    {
      targetUri: NodeURL.pathToFileURL(NodePath.resolve(target)).href,
      targetSelectionRange: range,
      targetRange: range,
    },
  ];
});
rpc.listen();
