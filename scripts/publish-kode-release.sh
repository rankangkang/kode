#!/bin/bash
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${VERSION:?}" "${REF:?}" "${RELEASE_CHANNEL:?}"
tag="v$VERSION"
repo="$GITHUB_REPOSITORY"
fail() { printf '%s\n' "$1" >&2; exit 1; }

draft="$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft 2>/dev/null || true)"
[[ "$draft" != false ]] || fail "$tag is already published. Use a new version."
[[ -z "$draft" || "$draft" == true ]] || fail "Could not determine the release state."
tag_sha="$(gh api "repos/$repo/git/ref/tags/$tag" --jq .object.sha 2>/dev/null)" || tag_sha=""
if [[ -z "$tag_sha" ]]; then
  [[ -z "$draft" ]] || fail "An existing draft has no reserved tag."
  gh api --method POST "repos/$repo/git/refs" -f ref="refs/tags/$tag" -f sha="$REF" --silent
else
  tag_sha="$(gh api "repos/$repo/commits/refs%2Ftags%2F$tag" --jq .sha)"
  [[ "$tag_sha" == "$REF" ]] || fail "$tag belongs to a different commit. Use a new version."
fi

flags=(--latest=false --prerelease)
[[ "$RELEASE_CHANNEL" != stable ]] || flags=(--latest --prerelease=false)
if [[ -z "$draft" ]]; then
  gh release create "$tag" --repo "$repo" --verify-tag --title "Kode $VERSION" --draft --generate-notes "${flags[@]}"
fi
[[ "$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft)" == true ]] || fail "$tag is not a draft."
gh release upload "$tag" --repo "$repo" --clobber "$@"
gh release edit "$tag" --repo "$repo" --draft=false "${flags[@]}"
