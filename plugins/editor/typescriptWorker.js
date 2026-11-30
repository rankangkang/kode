import { initialize, TypeScriptWorker } from "monaco-editor/language/typescript/ts.worker.js";

class KodeTypeScriptWorker extends TypeScriptWorker {
  kodeSemanticSpans(fileName, start, length) {
    return this.getLanguageService().getEncodedSemanticClassifications(
      fileName,
      { start, length },
      "2020",
    ).spans;
  }

  kodeRefactors(fileName, range) {
    return this.getLanguageService()
      .getApplicableRefactors(fileName, range, {})
      .flatMap((refactor) =>
        refactor.actions
          .filter((action) => !action.notApplicableReason)
          .map((action) => ({
            refactor: refactor.name,
            name: action.name,
            description: action.description,
          })),
      );
  }

  kodeRefactorEdits(fileName, range, refactor, name, options) {
    const result = this.getLanguageService().getEditsForRefactor(
      fileName,
      options,
      range,
      refactor,
      name,
      {},
    );
    return this.inFileEdits(fileName, result?.edits);
  }

  kodeOrganizeImports(fileName, options) {
    return this.inFileEdits(
      fileName,
      this.getLanguageService().organizeImports({ type: "file", fileName }, options, {}),
    );
  }

  inFileEdits(fileName, edits) {
    if (!edits || edits.some((edit) => edit.fileName !== fileName || edit.isNewFile)) return null;
    return edits.flatMap((edit) => edit.textChanges);
  }
}

self.onmessage = () => {
  initialize((context, options) => new KodeTypeScriptWorker(context, options));
};
