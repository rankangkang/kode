#!/bin/bash
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${VERSION:?}" "${REF:?}" "${RELEASE_CHANNEL:?}"
tag="v$VERSION"
repo="$GITHUB_REPOSITORY"
fail() { printf '%s\n' "$1" >&2; exit 1; }

assert_new_stable_version() {
  [[ "$RELEASE_CHANNEL" == stable ]] || return 0
  local published_tags
  published_tags="$(gh api --paginate "repos/$repo/releases?per_page=100" --jq '.[] | select(.draft == false) | .tag_name')"
  node -e 'require(process.argv[1]).assertStableVersionAdvances(process.argv[2], require("node:fs").readFileSync(0, "utf8").trim().split(/\r?\n/))' \
    "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.github/scripts/kode-release.cjs" "$VERSION" <<< "$published_tags"
}

draft="$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft 2>/dev/null || true)"
[[ "$draft" != false ]] || fail "$tag is already published. Use a new version."
[[ -z "$draft" || "$draft" == true ]] || fail "Could not determine the release state."
assert_new_stable_version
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
assert_new_stable_version
gh release edit "$tag" --repo "$repo" --draft=false "${flags[@]}"
