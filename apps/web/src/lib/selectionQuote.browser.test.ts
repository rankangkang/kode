import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import {
  readRegisteredSelection,
  readTextSelection,
  registerSelectionQuote,
  selectionQuoteError,
  selectionSourceFocus,
} from "./selectionQuote";

it("routes the live selection to its own source and never asks another thread or a hidden source", () => {
  const first = document.createElement("div");
  const other = document.createElement("div");
  const input = document.createElement("input");
  first.textContent = "first selection";
  other.textContent = "other selection";
  first.append(input);
  document.body.append(first, other);
  using _cleanup = {
    [Symbol.dispose]: () => {
      document.getSelection()?.removeAllRanges();
      first.remove();
      other.remove();
    },
  };
  const readFirst = vi.fn(() => readTextSelection(first, "first", "first source"));
  const readOther = vi.fn(() => readTextSelection(other, "other", "other source"));
  using _first = {
    [Symbol.dispose]: registerSelectionQuote({ element: first, owner: "main", read: readFirst }),
  };
  using _other = {
    [Symbol.dispose]: registerSelectionQuote({ element: other, owner: "side", read: readOther }),
  };
  const selection = document.getSelection()!;
  selection.setBaseAndExtent(other.firstChild!, 0, other.firstChild!, "other selection".length);
  expect(selectionSourceFocus(other, "side")).toBe(true);
  expect(selectionSourceFocus(other, "main")).toBe(false);
  expect(selectionSourceFocus(input, "main")).toBe(false);
  expect(readRegisteredSelection("main", document.body)).toBeNull();
  expect(readFirst).not.toHaveBeenCalled();
  expect(readRegisteredSelection("side", document.body)?.quote).toEqual({
    kind: "excerpt",
    selection: { kind: "excerpt", label: "other", source: "other source" },
    text: "other selection",
  });
  expect(readRegisteredSelection("side", input)).toBeNull();
  other.hidden = true;
  expect(readRegisteredSelection("side", document.body)).toBeNull();
  expect(readOther).toHaveBeenCalledTimes(1);
});

it("rejects over-limit citations before serializing them", () => {
  const citation = {
    version: 1 as const,
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("message"),
    text: "x".repeat(8000),
    start: 0,
    end: 8000,
    prefix: "",
    suffix: "",
  };
  expect(selectionQuoteError({ kind: "assistant", citation })).toBeNull();
  expect(
    selectionQuoteError({
      kind: "assistant",
      citation: { ...citation, text: citation.text + "x", end: 8001 },
    }),
  ).toBe("too-long");
});
