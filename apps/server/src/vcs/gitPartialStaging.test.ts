import { describe, expect, it } from "vite-plus/test";
import { buildPartialContent } from "./gitPartialStaging.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const patch = "@@ -1,3 +1,3 @@\n first\n-old\n+new\n last\n";

describe("partial index content", () => {
  it.each(["\n", "\r\n"])(
    "keeps the exact bytes and line endings when selecting only deletion lines (%j)",
    (ending) => {
      const oldBytes = bytes(`first${ending}old${ending}last`);
      const newBytes = bytes(`first${ending}new${ending}last`);
      const result = buildPartialContent({
        oldBytes,
        newBytes,
        exactPatch: patch,
        mode: "forward",
        target: { kind: "lines", range: { start: 2, end: 2, side: "deletions" } },
      });
      expect(result).toEqual({ ok: true, bytes: bytes(`first${ending}last`) });
      const reverse = buildPartialContent({
        oldBytes,
        newBytes,
        exactPatch: patch,
        mode: "reverse",
        target: { kind: "lines", range: { start: 2, end: 2, side: "additions" } },
      });
      expect(reverse).toEqual({ ok: true, bytes: bytes(`first${ending}last`) });
    },
  );

  it("preserves non-UTF-8 bytes without decoding the blob", () => {
    const result = buildPartialContent({
      oldBytes: Uint8Array.of(0xe9, 10, 97, 10),
      newBytes: Uint8Array.of(0xe9, 10, 98, 10),
      exactPatch: "@@ -1,2 +1,2 @@\n é\n-a\n+b\n",
      mode: "forward",
      target: { kind: "hunk", hunkIndex: 0 },
    });
    expect(result).toEqual({ ok: true, bytes: Uint8Array.of(0xe9, 10, 98, 10) });
  });

  it("rejects hidden whitespace changes even when the displayed selection has the same number of lines", () => {
    const result = buildPartialContent({
      oldBytes: bytes("before\nother\n"),
      newBytes: bytes("before \nchanged\n"),
      exactPatch: "@@ -1,2 +1,2 @@\n-before\n-other\n+before \n+changed\n",
      displayPatchWhenIgnoringWhitespace: "@@ -1,2 +1,2 @@\n before\n-other\n+changed\n",
      mode: "forward",
      target: { kind: "hunk", hunkIndex: 0 },
    });
    expect(result).toMatchObject({ ok: false, reason: "whitespace-ambiguous" });
  });
});
