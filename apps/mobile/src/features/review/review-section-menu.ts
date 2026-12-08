import type { ReviewSectionItem } from "./reviewModel";

export interface ReviewSectionMenu {
  readonly workingTree: ReviewSectionItem | null;
  readonly staged: ReviewSectionItem | null;
  readonly unstaged: ReviewSectionItem | null;
  readonly branchChanges: ReviewSectionItem | null;
  readonly latestTurn: ReviewSectionItem | null;
  readonly turns: ReadonlyArray<ReviewSectionItem>;
}

export function buildReviewSectionMenu(
  sections: ReadonlyArray<ReviewSectionItem>,
): ReviewSectionMenu {
  const turns = sections.filter((section) => section.kind === "turn");

  return {
    staged: sections.find((section) => section.kind === "staged") ?? null,
    unstaged: sections.find((section) => section.kind === "unstaged") ?? null,
    workingTree: sections.find((section) => section.kind === "working-tree") ?? null,
    branchChanges: sections.find((section) => section.kind === "branch-range") ?? null,
    latestTurn: turns[0] ?? null,
    turns,
  };
}
