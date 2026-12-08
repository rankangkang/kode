import { useCallback, useMemo } from "react";

import { updateReviewExpandedFileIds, updateReviewViewedFileIds } from "./reviewState";
import type { ReviewRenderableFile } from "./reviewModel";

// File ids are scoped to one diff text, so a refresh renames every file. Expansion is
// stored by path, which survives a refresh; the occurrence index keeps apart entries
// that share a path, such as the deletion and addition when a file becomes a symlink.
function getReviewFileExpansionKeys(
  files: ReadonlyArray<ReviewRenderableFile>,
): ReadonlyArray<string> {
  const seen = new Map<string, number>();
  return files.map((file) => {
    const occurrence = seen.get(file.path) ?? 0;
    seen.set(file.path, occurrence + 1);
    return `${file.gitSourceKind ?? occurrence}:${file.path}`;
  });
}

function getExpandedReviewFileKeys(
  keys: ReadonlyArray<string>,
  storedKeys: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (storedKeys === undefined) return keys;
  const stored = new Set(storedKeys);
  return keys.filter((key) => stored.has(key));
}

function toggleReviewFileId(fileIds: ReadonlyArray<string>, fileId: string): ReadonlyArray<string> {
  return fileIds.includes(fileId) ? fileIds.filter((id) => id !== fileId) : [...fileIds, fileId];
}

function removeReviewFileId(fileIds: ReadonlyArray<string>, fileId: string): ReadonlyArray<string> {
  return fileIds.includes(fileId) ? fileIds.filter((id) => id !== fileId) : fileIds;
}

// A repository filter shows part of a section; what is stored for the rest of it stays.
function withStoredOutsideView(
  inView: ReadonlyArray<string>,
  stored: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (stored === undefined) return next;
  const visible = new Set(inView);
  const outside = stored.filter((entry) => !visible.has(entry));
  return outside.length === 0 ? next : [...outside, ...next];
}

function viewedToken(file: ReviewRenderableFile) {
  return `${file.gitSourceKind ?? "review"}:${file.path}\0${file.fingerprint ?? file.cacheKey}`;
}

export function useReviewFileVisibility(input: {
  readonly threadKey: string | null;
  readonly sectionId: string | null;
  readonly files: ReadonlyArray<ReviewRenderableFile>;
  /** Every file of the section; `files` is part of it under a repository filter. */
  readonly sectionFiles: ReadonlyArray<ReviewRenderableFile>;
  readonly cachedExpandedFileIds: ReadonlyArray<string> | undefined;
  readonly cachedViewedFileIds: ReadonlyArray<string> | undefined;
}) {
  const { cachedExpandedFileIds, cachedViewedFileIds, files, sectionFiles, sectionId, threadKey } =
    input;

  const expansionKeys = useMemo(() => getReviewFileExpansionKeys(files), [files]);
  // Nothing stored means every file is expanded, which the first change has to write down.
  const sectionExpansionKeys = useMemo(
    () => getReviewFileExpansionKeys(sectionFiles),
    [sectionFiles],
  );
  const expandedFileIds = useMemo(() => {
    const expandedKeys = new Set(getExpandedReviewFileKeys(expansionKeys, cachedExpandedFileIds));
    return files
      .filter((_, index) => expandedKeys.has(expansionKeys[index]!))
      .map((file) => file.id);
  }, [cachedExpandedFileIds, expansionKeys, files]);
  const viewedFileIds = useMemo(
    () =>
      files
        .filter((file) => cachedViewedFileIds?.includes(viewedToken(file)))
        .map((file) => file.id),
    [cachedViewedFileIds, files],
  );
  const collapsedFileIds = useMemo(() => {
    const expandedFileIdSet = new Set(expandedFileIds);
    return files.reduce<string[]>((fileIds, file) => {
      if (!expandedFileIdSet.has(file.id)) {
        fileIds.push(file.id);
      }
      return fileIds;
    }, []);
  }, [expandedFileIds, files]);

  const toggleExpandedFile = useCallback(
    (fileId: string) => {
      if (!threadKey || !sectionId) {
        return;
      }

      const key = expansionKeys[files.findIndex((file) => file.id === fileId)];
      if (key === undefined) {
        return;
      }
      updateReviewExpandedFileIds(threadKey, sectionId, (existing = sectionExpansionKeys) =>
        withStoredOutsideView(
          expansionKeys,
          existing,
          toggleReviewFileId(getExpandedReviewFileKeys(expansionKeys, existing), key),
        ),
      );
    },
    [expansionKeys, files, sectionExpansionKeys, sectionId, threadKey],
  );

  const toggleViewedFile = useCallback(
    (fileId: string) => {
      if (!threadKey || !sectionId) {
        return;
      }

      const shouldCollapse = !viewedFileIds.includes(fileId);
      const file = files.find((file) => file.id === fileId);
      if (!file) return;
      const token = viewedToken(file);
      updateReviewViewedFileIds(threadKey, sectionId, (existing = []) =>
        existing.includes(token)
          ? existing.filter((value) => value !== token)
          : [
              ...existing.filter(
                (value) => !value.startsWith(`${file.gitSourceKind ?? "review"}:${file.path}\0`),
              ),
              token,
            ],
      );

      const key = expansionKeys[files.findIndex((file) => file.id === fileId)];
      if (shouldCollapse && key !== undefined) {
        updateReviewExpandedFileIds(threadKey, sectionId, (existing = sectionExpansionKeys) =>
          withStoredOutsideView(
            expansionKeys,
            existing,
            removeReviewFileId(getExpandedReviewFileKeys(expansionKeys, existing), key),
          ),
        );
      }
    },
    [expansionKeys, files, sectionExpansionKeys, sectionId, threadKey, viewedFileIds],
  );

  return {
    expandedFileIds,
    viewedFileIds,
    collapsedFileIds,
    toggleExpandedFile,
    toggleViewedFile,
  };
}
