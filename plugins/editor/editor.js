export * from "monaco-editor/editor/editor.api.js";
import "monaco-editor/features/register.all.js";
import "monaco-editor/languages/definitions/register.all.js";
import "monaco-editor/language/typescript/monaco.contribution.js";
import { languages } from "monaco-editor/editor/editor.api.js";
import { createTokenizationSupport } from "monaco-editor/languages/features/json/tokenization.js";

languages.register({ id: "json", extensions: [".json", ".jsonc", ".code-workspace"] });
languages.registerTokensProviderFactory("json", { create: () => createTokenizationSupport(true) });
