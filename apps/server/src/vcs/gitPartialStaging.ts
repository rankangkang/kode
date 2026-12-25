import type { GitLineSelectionRange, GitPartialChangeTarget } from "@t3tools/contracts/git";

interface ParsedUnifiedDiffLine {
  readonly kind: "context" | "deletion" | "addition";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
  readonly displayIndex: number;
}

interface ParsedUnifiedDiffHunk {
  readonly index: number;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: ReadonlyArray<ParsedUnifiedDiffLine>;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parseUnifiedDiffHunks(patch: string): ReadonlyArray<ParsedUnifiedDiffHunk> {
  if (!patch) return [];
  const rawLines = patch.split("\n");
  const hunks: ParsedUnifiedDiffHunk[] = [];
  let displayIndex = 0;
  let current: {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    oldCursor: number;
    newCursor: number;
    lines: ParsedUnifiedDiffLine[];
  } | null = null;

  const flush = () => {
    if (!current) return;
    hunks.push({
      index: hunks.length,
      oldStart: current.oldStart,
      oldCount: current.oldCount,
      newStart: current.newStart,
      newCount: current.newCount,
      lines: current.lines,
    });
    current = null;
  };

  for (const rawLine of rawLines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const match = HUNK_HEADER_RE.exec(line);
    if (match) {
      flush();
      const oldStart = Number.parseInt(match[1] ?? "0", 10);
      const oldCount = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);
      const newStart = Number.parseInt(match[3] ?? "0", 10);
      const newCount = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
      current = {
        oldStart,
        oldCount,
        newStart,
        newCount,
        oldCursor: oldStart,
        newCursor: newStart,
        lines: [],
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("\\ ")) {
      continue;
    }
    if (line.startsWith(" ")) {
      current.lines.push({
        kind: "context",
        oldLine: current.oldCursor++,
        newLine: current.newCursor++,
        text: line.slice(1),
        displayIndex: displayIndex++,
      });
    } else if (line.startsWith("-")) {
      current.lines.push({
        kind: "deletion",
        oldLine: current.oldCursor++,
        newLine: null,
        text: line.slice(1),
        displayIndex: displayIndex++,
      });
    } else if (line.startsWith("+")) {
      current.lines.push({
        kind: "addition",
        oldLine: null,
        newLine: current.newCursor++,
        text: line.slice(1),
        displayIndex: displayIndex++,
      });
    } else if (line.startsWith("diff --git ")) {
      flush();
    }
  }
  flush();
  return hunks;
}

function splitByteLines(bytes: Uint8Array): ReadonlyArray<Uint8Array> {
  if (bytes.length === 0) return [];
  const lines: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) {
      lines.push(bytes.subarray(start, i + 1));
      start = i + 1;
    }
  }
  if (start < bytes.length) {
    lines.push(bytes.subarray(start));
  }
  return lines;
}

function detectLineEnding(oldBytes: Uint8Array, newBytes: Uint8Array): Uint8Array {
  const probe = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x0a) {
        return i > 0 && bytes[i - 1] === 0x0d ? "crlf" : "lf";
      }
    }
    return null;
  };
  const ending = probe(oldBytes) ?? probe(newBytes) ?? "lf";
  return ending === "crlf" ? new Uint8Array([0x0d, 0x0a]) : new Uint8Array([0x0a]);
}

function concatByteChunks(chunks: ReadonlyArray<Uint8Array>, lineEnding: Uint8Array): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  const resolved: Uint8Array[] = [];
  let totalLength = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    resolved.push(chunk);
    totalLength += chunk.length;
    if (i < chunks.length - 1 && chunk.length > 0 && chunk[chunk.length - 1] !== 0x0a) {
      resolved.push(lineEnding);
      totalLength += lineEnding.length;
    }
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of resolved) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/** Maps a line coordinate on a side into the continuous display-order index space. */
function resolveSelectionEndpoint(
  hunks: ReadonlyArray<ParsedUnifiedDiffHunk>,
  side: "additions" | "deletions",
  lineNumber: number,
  role: "start" | "end",
): number | null {
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (side === "deletions" && line.oldLine === lineNumber) {
        return line.displayIndex;
      }
      if (side === "additions" && line.newLine === lineNumber) {
        return line.displayIndex;
      }
    }
  }

  // The endpoint sits on an expanded unchanged line outside any hunk: place it between hunks.
  let lastBefore = -1;
  for (const hunk of hunks) {
    const hunkStart = side === "deletions" ? hunk.oldStart : hunk.newStart;
    const hunkCount = side === "deletions" ? hunk.oldCount : hunk.newCount;
    const hunkEnd = hunkCount === 0 ? hunkStart : hunkStart + hunkCount - 1;
    const firstLine = hunk.lines[0];
    const lastLine = hunk.lines[hunk.lines.length - 1];
    if (!firstLine || !lastLine) continue;
    if (lineNumber < hunkStart) {
      return role === "start" ? firstLine.displayIndex : lastBefore;
    }
    if (lineNumber > hunkEnd) {
      lastBefore = lastLine.displayIndex;
    }
  }
  return role === "start" ? Number.POSITIVE_INFINITY : lastBefore;
}

function selectChangedDisplayIndices(
  hunks: ReadonlyArray<ParsedUnifiedDiffHunk>,
  target: GitPartialChangeTarget,
): ReadonlySet<number> | { readonly error: string } {
  if (target.kind === "hunk") {
    const hunk = hunks[target.hunkIndex];
    if (!hunk) {
      return { error: "Selected hunk is no longer present in the diff." };
    }
    const selected = new Set<number>();
    for (const line of hunk.lines) {
      if (line.kind !== "context") selected.add(line.displayIndex);
    }
    if (selected.size === 0) {
      return { error: "Selected hunk does not contain any changes." };
    }
    return selected;
  }

  const range: GitLineSelectionRange = target.range;
  const startSide = range.side;
  const endSide = range.endSide ?? range.side;
  const firstPos = resolveSelectionEndpoint(hunks, startSide, range.start, "start");
  const secondPos = resolveSelectionEndpoint(hunks, endSide, range.end, "end");
  if (firstPos === null || secondPos === null) {
    return { error: "Selected lines could not be mapped to the current diff." };
  }
  const minPos = Math.min(firstPos, secondPos);
  const maxPos = Math.max(firstPos, secondPos);
  const selected = new Set<number>();
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "context") continue;
      if (line.displayIndex >= minPos && line.displayIndex <= maxPos) {
        selected.add(line.displayIndex);
      }
    }
  }
  if (selected.size === 0) {
    return { error: "The selected lines do not contain any changes." };
  }
  return selected;
}

export type PartialContentBuildResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | {
      readonly ok: false;
      readonly reason: "no-changes" | "whitespace-ambiguous" | "out-of-bounds";
      readonly message: string;
    };

export function buildPartialContent(input: {
  readonly oldBytes: Uint8Array;
  readonly newBytes: Uint8Array;
  readonly exactPatch: string;
  readonly mode: "forward" | "reverse";
  readonly target: GitPartialChangeTarget;
  readonly displayPatchWhenIgnoringWhitespace?: string | undefined;
}): PartialContentBuildResult {
  const exactHunks = parseUnifiedDiffHunks(input.exactPatch);
  if (exactHunks.length === 0) {
    return {
      ok: false,
      reason: "no-changes",
      message: "No textual changes are available for this file.",
    };
  }

  let effectiveTarget: GitPartialChangeTarget = input.target;
  if (input.displayPatchWhenIgnoringWhitespace !== undefined) {
    const displayHunks = parseUnifiedDiffHunks(input.displayPatchWhenIgnoringWhitespace);
    if (input.target.kind === "hunk") {
      const displayHunk = displayHunks[input.target.hunkIndex];
      if (!displayHunk) {
        return {
          ok: false,
          reason: "out-of-bounds",
          message: "Selected hunk is no longer present in the diff.",
        };
      }
      // Require exact hunk equivalence so hidden whitespace edits are never silently swept in.
      const matchingExact = exactHunks.find(
        (candidate) =>
          candidate.oldStart === displayHunk.oldStart &&
          candidate.oldCount === displayHunk.oldCount &&
          candidate.newStart === displayHunk.newStart &&
          candidate.newCount === displayHunk.newCount &&
          candidate.lines.length === displayHunk.lines.length &&
          candidate.lines.every((line, idx) => {
            const other = displayHunk.lines[idx];
            return (
              line.kind === other?.kind &&
              line.oldLine === other.oldLine &&
              line.newLine === other.newLine &&
              line.text === other.text
            );
          }),
      );
      if (!matchingExact) {
        return {
          ok: false,
          reason: "whitespace-ambiguous",
          message:
            "This hunk contains hidden whitespace changes. Show whitespace changes before staging or discarding it.",
        };
      }
      effectiveTarget = { kind: "hunk", hunkIndex: matchingExact.index };
    } else {
      const displaySelected = selectChangedDisplayIndices(displayHunks, input.target);
      const exactSelected = selectChangedDisplayIndices(exactHunks, input.target);
      if ("error" in displaySelected || "error" in exactSelected) {
        return {
          ok: false,
          reason: "whitespace-ambiguous",
          message:
            "Show whitespace changes before staging or discarding selected lines in this range.",
        };
      }
      const changedCoordinates = (
        hunks: ReadonlyArray<ParsedUnifiedDiffHunk>,
        selected: ReadonlySet<number>,
      ) =>
        hunks.flatMap((hunk) =>
          hunk.lines
            .filter((line) => selected.has(line.displayIndex))
            .map((line) => [line.kind, line.oldLine, line.newLine, line.text]),
        );
      if (
        JSON.stringify(changedCoordinates(displayHunks, displaySelected)) !==
        JSON.stringify(changedCoordinates(exactHunks, exactSelected))
      ) {
        return {
          ok: false,
          reason: "whitespace-ambiguous",
          message:
            "The selected range includes hidden whitespace changes. Show whitespace changes before applying this action.",
        };
      }
    }
  }

  const selected = selectChangedDisplayIndices(exactHunks, effectiveTarget);
  if ("error" in selected) {
    return {
      ok: false,
      reason: "no-changes",
      message: selected.error,
    };
  }

  const oldLines = splitByteLines(input.oldBytes);
  const newLines = splitByteLines(input.newBytes);
  const lineEnding = detectLineEnding(input.oldBytes, input.newBytes);
  const outputChunks: Uint8Array[] = [];

  if (input.mode === "forward") {
    let oldCursor = 0;
    for (const hunk of exactHunks) {
      const targetOldStart = hunk.oldCount === 0 ? hunk.oldStart : Math.max(0, hunk.oldStart - 1);
      while (oldCursor < targetOldStart && oldCursor < oldLines.length) {
        outputChunks.push(oldLines[oldCursor++]!);
      }
      for (const line of hunk.lines) {
        if (line.kind === "context") {
          const idx = (line.oldLine ?? 1) - 1;
          if (idx >= 0 && idx < oldLines.length) {
            outputChunks.push(oldLines[idx]!);
            oldCursor = Math.max(oldCursor, idx + 1);
          }
        } else if (line.kind === "deletion") {
          const idx = (line.oldLine ?? 1) - 1;
          if (idx >= 0 && idx < oldLines.length) {
            if (!selected.has(line.displayIndex)) {
              outputChunks.push(oldLines[idx]!);
            }
            oldCursor = Math.max(oldCursor, idx + 1);
          }
        } else {
          const idx = (line.newLine ?? 1) - 1;
          if (selected.has(line.displayIndex) && idx >= 0 && idx < newLines.length) {
            outputChunks.push(newLines[idx]!);
          }
        }
      }
    }
    while (oldCursor < oldLines.length) {
      outputChunks.push(oldLines[oldCursor++]!);
    }
  } else {
    let newCursor = 0;
    for (const hunk of exactHunks) {
      const targetNewStart = hunk.newCount === 0 ? hunk.newStart : Math.max(0, hunk.newStart - 1);
      while (newCursor < targetNewStart && newCursor < newLines.length) {
        outputChunks.push(newLines[newCursor++]!);
      }
      for (const line of hunk.lines) {
        if (line.kind === "context") {
          const idx = (line.newLine ?? 1) - 1;
          if (idx >= 0 && idx < newLines.length) {
            outputChunks.push(newLines[idx]!);
            newCursor = Math.max(newCursor, idx + 1);
          }
        } else if (line.kind === "deletion") {
          const idx = (line.oldLine ?? 1) - 1;
          if (selected.has(line.displayIndex) && idx >= 0 && idx < oldLines.length) {
            outputChunks.push(oldLines[idx]!);
          }
        } else {
          const idx = (line.newLine ?? 1) - 1;
          if (idx >= 0 && idx < newLines.length) {
            if (!selected.has(line.displayIndex)) {
              outputChunks.push(newLines[idx]!);
            }
            newCursor = Math.max(newCursor, idx + 1);
          }
        }
      }
    }
    while (newCursor < newLines.length) {
      outputChunks.push(newLines[newCursor++]!);
    }
  }

  return { ok: true, bytes: concatByteChunks(outputChunks, lineEnding) };
}
