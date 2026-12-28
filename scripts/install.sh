#!/bin/sh
# Installs the Kode CLI from a GitHub Release archive. Needs only sh, tar,
# sha256sum or shasum, and curl or wget; no Node, npm, or compiler.
#
#   curl -fsSL https://raw.githubusercontent.com/rankangkang/kode/main/scripts/install.sh | sh
#
# Environment:
#   T3CODE_CHANNEL           release train to follow: stable, nightly, or preview
#                            (unset: pinned Kode nightly until a stable release ships)
#   T3CODE_VERSION           exact version to install (overrides T3CODE_CHANNEL)
#   T3CODE_HOME              T3 home directory (default: ~/.kode)
#   T3CODE_INSTALL_BIN_DIR   where the `kode` command goes (default: ~/.local/bin)
#   T3CODE_RELEASE_BASE_URL  mirror for releases/download (default: GitHub)
#
# The archive is unpacked into $T3CODE_HOME/runtime/versions/<version>, the
# same layout `kode service install` uses, so the service reuses this download
# instead of fetching the release again.
set -eu

repo="rankangkang/kode"
base_url="${T3CODE_RELEASE_BASE_URL:-https://github.com/${repo}/releases/download}"
t3_home="${T3CODE_HOME:-$HOME/.kode}"
case "$t3_home" in
  /*) ;;
  *)
    # Preserve cwd's trailing newlines; trim only pwd's newline and the sentinel.
    t3_cwd="$(pwd -P && printf .)"
    t3_home="${t3_cwd%??}/$t3_home"
    ;;
esac
bin_dir="${T3CODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"
# Trailing slashes would put `//` in the paths the kode command guard compares.
while [ "${t3_home%/}" != "$t3_home" ] && [ "$t3_home" != / ]; do t3_home="${t3_home%/}"; done
while [ "${bin_dir%/}" != "$bin_dir" ] && [ "$bin_dir" != / ]; do bin_dir="${bin_dir%/}"; done
# Absolute, so the PATH hint never adds a folder that changes with the working directory.
case "$bin_dir" in /*) ;; *) bin_dir="$PWD/$bin_dir" ;; esac

fail() {
  printf '\nkode install: %s\n' "$1" >&2
  exit 1
}

# Same pre-write guard as the SSH and WSL installers.
KODE_HOME="$t3_home"
case "$KODE_HOME" in
  /*) ;;
  *) kode_cwd="$(pwd -P && printf .)"; KODE_HOME="${kode_cwd%??}/$KODE_HOME" ;;
esac
kode_home_conflict() {
  printf 'Kode needs its own data and runtime directories, separate from ~/.t3.\n' >&2
  exit 1
}
kode_canonical_path() (
  [ "$2" -lt 64 ] || exit 1
  if [ -d "$1" ]; then cd -P "$1" && pwd -P; exit; fi
  location="${1%/}"
  directory="${location%/*}"
  parent="$(kode_canonical_path "${directory:-/}" "$(( $2 + 1 ))" && printf .)" || exit 1
  parent="${parent%??}"
  if [ -L "$location" ]; then
    link="$(readlink "$location" && printf .)" || exit 1
    link="${link%??}"
    case "$link" in /*) ;; *) link="$parent/$link" ;; esac
    kode_canonical_path "$link" "$(( $2 + 1 ))"
  else
    name="${location##*/}"
    case "$name" in
      .) printf '%s\n' "$parent" ;;
      ..) ancestor="${parent%/*}"; printf '%s\n' "${ancestor:-/}" ;;
      *) printf '%s/%s\n' "${parent%/}" "$name" ;;
    esac
  fi
)
kode_for_state_locations() (
  base="$1"; callback="$2"; shift 2
  physical="$(kode_canonical_path "$base" 0 && printf .)" || exit 1
  "$callback" "${physical%??}" "$@" || exit 1
  # A separate root can still link individual databases, state or runtime paths.
  for folder in "$base" "$base/userdata" "$base/userdata/secrets" "$base/userdata/themes"     "$base/runtime" "$base/runtime/versions" "$base/runtime/archives" "$base/runtime/versions/"*     "$base/runtime/archives/"* "$base/ssh-launch" "$base/ssh-launch/"* "$base/wsl-runtime" "$base/wsl-runtime/"*; do
    [ -d "$folder" ] || continue
    for entry in "$folder/"* "$folder/".[!.]* "$folder/"..?*; do
      if [ "$folder" = "$base" ]; then
        case "${entry##*/}" in
          userdata|dev|runtime|ssh-launch|wsl-runtime|bin|caches|worktrees|workflows|tools|source|scratch|usage-host-id|service.env) ;;
          *) continue ;;
        esac
      fi
      if [ -L "$entry" ]; then
        physical="$(kode_canonical_path "$entry" 0 && printf .)" || exit 1
        "$callback" "${physical%??}" "$@" || exit 1
      fi
    done
  done
)
kode_locations_disjoint() {
  case "${2%/}/" in "${1%/}/"*) return 1 ;; esac
  if [ "$KODE_ORIGINAL_PRESENT" = 1 ]; then
    case "${1%/}/" in "${2%/}/"*) return 1 ;; esac
  fi
  return 0
}
kode_compare_original_locations() {
  kode_for_state_locations "$HOME/.t3" kode_locations_disjoint "$1"
}
KODE_ORIGINAL_PRESENT=0
if [ -e "$HOME/.t3" ] || [ -L "$HOME/.t3" ]; then KODE_ORIGINAL_PRESENT=1; fi
kode_for_state_locations "$KODE_HOME" kode_compare_original_locations || kode_home_conflict
for file in "$KODE_HOME/userdata/"* "$KODE_HOME/userdata/secrets/"* "$KODE_HOME/userdata/themes/"*   "$KODE_HOME/runtime/"* "$KODE_HOME/runtime/versions/"*/* "$KODE_HOME/runtime/archives/"*/*   "$KODE_HOME/ssh-launch/"*/* "$KODE_HOME/wsl-runtime/"*/*; do
  [ -f "$file" ] || continue
  if [ "$file" -ef "$HOME/.t3/${file#"$KODE_HOME/"}" ]; then kode_home_conflict; fi
done

kode_publish_runtime() (
  staged="$1"; target="$2"; version="$3"
  lock="$target.publish-lock"
  waited=0
  while ! (set -C; umask 077; printf '%s\n' "$$" > "$lock") 2>/dev/null; do
    previous="$(cat "$lock" 2>/dev/null || true)"
    case "$previous" in
      ''|*[!0-9]*|0) ;;
      *)
        if ! kill -0 "$previous" 2>/dev/null &&
          (set -C; umask 077; printf '%s\n' "$$" > "$lock.break") 2>/dev/null; then
          if [ "$(cat "$lock" 2>/dev/null || true)" = "$previous" ]; then rm -f "$lock"; fi
          rm -f "$lock.break"
          continue
        fi ;;
    esac
    if [ "$waited" -ge 30 ]; then
      printf 'Another Kode installer holds %s. Retry after it finishes.\n' "$lock" >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  trap 'if [ "$(cat "$lock" 2>/dev/null || true)" = "$$" ]; then rm -f "$lock"; fi' EXIT
  trap 'exit 1' HUP INT TERM
  if [ -f "$target/t3" ] && [ -x "$target/t3" ] &&
    [ "$(cat "$target/.install-complete" 2>/dev/null)" = "$version" ] &&
    [ "$(cat "$target/.kode-runtime" 2>/dev/null)" = "$version" ]; then
    exit 0
  fi
  stale="$staged.stale"
  if [ -e "$target" ] || [ -L "$target" ]; then
    mv "$target" "$stale" || exit 1
    if ! mv "$staged" "$target"; then
      [ -e "$target" ] || [ -L "$target" ] || mv "$stale" "$target"
      exit 1
    fi
    rm -rf "$stale" || true
  else
    mv "$staged" "$target"
  fi
)

# ANSI stays on stderr, so `curl ... | sh` still gets progress.
interactive=false
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then interactive=true; fi
reset= bold= muted= accent= green=
if "$interactive" && [ -z "${NO_COLOR:-}" ]; then
  reset="$(printf '\033[0m')"; bold="$(printf '\033[1m')"
  muted="$(printf '\033[2m')"; accent="$(printf '\033[94m')"; green="$(printf '\033[32m')"
fi
step() {
  if "$interactive"; then printf '\r\033[2K  %s%s%s' "$muted" "$1" "$reset" >&2
  else printf '  %s\n' "$1" >&2; fi
}
if "$interactive"; then
  printf '\n%s' "$bold" >&2
  printf '  %s\n' '██████████ ████████ ' >&2
  printf '  %s\n' '    ███       ▄██▀       Kode' >&2
  printf '  %s%s     %sCLI installer%s\n' '    ███       ████▄ ' "$reset" "$muted" "$reset$bold" >&2
  printf '  %s\n' '    ███    ▄     ███' >&2
  printf '  %s\n' '    ███    ███████▀ ' >&2
  printf '%s\n' "$reset" >&2
fi
step "Finding your release..."

# Sleeps 1, 2, then 4 s before retrying a 408, 429, 5xx, or network error. Not curl
# --retry: older curl waits out any Retry-After, however long.
backoff() {
  case "$1" in 408 | 429) ;; 4??) return 1 ;; esac
  [ "$2" -lt 4 ] && sleep "$((1 << ($2 - 1)))"
}

# Exit 44 on a 404 so callers can tell "no such asset" from a network failure.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    attempt=1
    while :; do
      code=0; status="$(curl -sSL -H "Accept: ${3:-*/*}" -w '%{http_code}' "$1" -o "$2")" || code=$?
      case "$code:$status" in 0:2??) break ;; esac
      backoff "$status" "$attempt" || break
      attempt=$((attempt + 1))
    done
    [ "$code" -eq 0 ] || return 1
    case "$status" in
      2??) return 0 ;;
      404) return 44 ;;
      *) printf 'GET %s returned HTTP %s\n' "$1" "$status" >&2; return 1 ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q --server-response --header="Accept: ${3:-*/*}" "$1" -O "$2" 2>"$2.headers" && rm -f "$2.headers" && return 0
    if grep -q ' 404 ' "$2.headers" 2>/dev/null; then rm -f "$2.headers"; return 44; fi
    cat "$2.headers" >&2; rm -f "$2.headers"; return 1
  else
    fail "curl or wget is required"
  fi
}

mb() {
  tenths=$((($1 * 10 + 524288) / 1048576))
  printf '%s.%s' "$((tenths / 10))" "$((tenths % 10))"
}
download_start() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -w '%{http_code}' -D "$2.headers" "$1" -o "$2" >"$2.status" 2>"$2.errors" &
  else
    wget -q --server-response "$1" -O "$2" 2>"$2.headers" &
  fi
  download_pid=$!
}
# Reaps the finished download, then restarts it if curl hit a transient error.
download_retry() {
  result=0; wait "$download_pid" || result=$?
  download_pid=
  [ "$result" -ne 0 ] && [ -f "$2.status" ] && backoff "$(cat "$2.status")" "$attempt" || return 1
  attempt=$((attempt + 1))
  download_start "$1" "$2"
}
# Poll the file written by the downloader; no progress-output parsing or extra request.
download() {
  if ! "$interactive"; then fetch "$1" "$2"; return; fi
  attempt=1
  download_start "$1" "$2"
  previous=-1
  cr="$(printf '\r')"
  while kill -0 "$download_pid" 2>/dev/null || download_retry "$1" "$2"; do
    bytes=0; total=0
    if [ -f "$2" ]; then bytes="$(wc -c < "$2")"; fi
    if [ -f "$2.headers" ]; then
      while read -r key value; do
        case "$key" in
          HTTP/*) total=0 ;;
          [Cc]ontent-[Ll]ength:) total="${value%"$cr"}" ;;
        esac
      done < "$2.headers"
    fi
    case "$total" in ''|*[!0-9]*) total=0 ;; esac
    if [ "$bytes" -ne "$previous" ]; then
      if [ "$total" -gt 0 ]; then
        percent=$((bytes * 100 / total)); [ "$percent" -le 100 ] || percent=100
        filled=$((percent * 32 / 100)); bar=; rest=; n=0
        while [ "$n" -lt 32 ]; do
          if [ "$n" -lt "$filled" ]; then bar="${bar}■"; else rest="${rest}·"; fi
          n=$((n + 1))
        done
        printf '\r\033[2K  %s%s%s%s%s %3d%%  %s%s / %s MB%s' "$accent" "$bar" "$reset$muted" "$rest" "$reset" "$percent" "$muted" "$(mb "$bytes")" "$(mb "$total")" "$reset" >&2
      else
        printf '\r\033[2K  %sDownloading%s  %s MB' "$muted" "$reset" "$(mb "$bytes")" >&2
      fi
      previous="$bytes"
    fi
    sleep 0.1
  done
  if [ "$result" -ne 0 ]; then
    printf '\n' >&2
    if [ -f "$2.errors" ]; then cat "$2.errors" >&2; else cat "$2.headers" >&2; fi
    return "$result"
  fi
  size="$(mb "$(wc -c < "$2")")"
  printf '\r\033[2K  %s■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■%s 100%%  %s%s / %s MB%s\n' "$accent" "$reset" "$muted" "$size" "$size" "$reset" >&2
  rm -f "$2.headers" "$2.errors" "$2.status"
}

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "unsupported operating system $(uname -s); use the desktop app or npm" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch="arm64" ;;
  x86_64 | amd64) arch="x64" ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac
if [ "${platform}-${arch}" = darwin-x64 ]; then
  fail "there is no t3 CLI for Intel Macs. Install the desktop app from https://github.com/${repo}/releases, or run a server from source: https://github.com/${repo}/blob/main/docs/user/install.md#intel-macs"
fi
command -v tar >/dev/null 2>&1 || fail "tar is required"
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum < "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 < "$1" | cut -d' ' -f1; }
else
  fail "sha256sum or shasum is required"
fi

channel="${T3CODE_CHANNEL:-}"
version="${T3CODE_VERSION:-}"
if [ -z "$version" ] && [ -z "$channel" ]; then
  version="0.1.16-nightly.20261213.14"
fi
if [ -z "$version" ]; then
  case "$channel" in
    stable) tag_pattern='v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)' ;;
    nightly | preview) tag_pattern="v\([0-9][^\"]*-${channel}\.[0-9]*\.[0-9]*\)" ;;
    *) fail "T3CODE_CHANNEL must be stable, nightly, or preview" ;;
  esac
  # GitHub can return an entire release page on one line. Match fields in API order.
  first_release_version() {
    LC_ALL=C tr '{},' '\n\n\n' < "$tmp_index" |
      LC_ALL=C sed -n "s/^[[:space:]]*\"tag_name\"[[:space:]]*:[[:space:]]*\"${tag_pattern}\"[[:space:]]*$/\1/p" |
      head -n 1
  }
  tmp_index="$(mktemp)"
  if [ "$channel" = stable ]; then
    # release.yml marks only plain stable releases latest. This is a github.com
    # page, so it is not cut off by a page of newer nightlies or the API quota.
    fetch "https://github.com/${repo}/releases/latest" "$tmp_index" application/json
    version="$(first_release_version)"
  else
    page=1
    while [ -z "$version" ] && [ "$page" -le 10 ]; do
      fetch "https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}" "$tmp_index"
      version="$(first_release_version)"
      grep -q '"tag_name"' "$tmp_index" || break
      page=$((page + 1))
    done
  fi
  rm -f "$tmp_index"
  [ -n "$version" ] || fail "could not find a ${channel} release; set T3CODE_VERSION"
fi
case "$version" in
  *-preview.*)
    printf '%s\n' \
      "t3 ${version} is a preview build." \
      "  Preview builds are cut by maintainers from unreleased branches to exercise the release" \
      "  pipeline. They can be broken, receive no fixes, and are never offered as updates." \
      "  Set T3CODE_CHANNEL=nightly for the latest Kode nightly." >&2
    if [ "$channel" != "preview" ] && [ -z "${T3CODE_VERSION:-}" ]; then
      fail "refusing a preview build that was not explicitly requested"
    fi
    ;;
esac

# True when version $1 (X.Y.Z or X.Y.Z-prerelease) is newer than $2. macOS sort may lack -V.
newer_version() (
  a="${1%%-*}" b="${2%%-*}"
  a_pre= b_pre=
  case "$1" in *-*) a_pre="${1#*-}" ;; esac
  case "$2" in *-*) b_pre="${2#*-}" ;; esac
  IFS=.
  set -- $a $b
  [ "$1" -eq "$4" ] || { [ "$1" -gt "$4" ]; exit; }
  [ "$2" -eq "$5" ] || { [ "$2" -gt "$5" ]; exit; }
  [ "$3" -eq "$6" ] || { [ "$3" -gt "$6" ]; exit; }
  if [ -z "$a_pre" ]; then [ -n "$b_pre" ]; exit; fi
  [ -n "$b_pre" ] || exit 1
  while [ -n "$a_pre" ] && [ -n "$b_pre" ]; do
    a_id="${a_pre%%.*}" b_id="${b_pre%%.*}"
    case "$a_pre" in *.*) a_pre="${a_pre#*.}" ;; *) a_pre= ;; esac
    case "$b_pre" in *.*) b_pre="${b_pre#*.}" ;; *) b_pre= ;; esac
    [ "$a_id" = "$b_id" ] && continue
    a_num=0 b_num=0
    case "$a_id" in *[!0-9]*) ;; *) a_num=1 ;; esac
    case "$b_id" in *[!0-9]*) ;; *) b_num=1 ;; esac
    if [ "$a_num" = 1 ] && [ "$b_num" = 1 ]; then
      [ "$a_id" -gt "$b_id" ]; exit
    fi
    if [ "$a_num" != "$b_num" ]; then
      [ "$a_num" = 0 ]; exit
    fi
    [ "$(printf '%s\n%s\n' "$a_id" "$b_id" | LC_ALL=C sort | tail -n 1)" = "$a_id" ]; exit
  done
  [ -n "$a_pre" ]
)
# An older kode cannot open a database the desktop app's newer build has migrated, so the default
# run keeps the app's kode command. A chosen version or channel still replaces it.
if [ -z "${T3CODE_VERSION:-}${T3CODE_CHANNEL:-}" ] &&
  [ "$(readlink "${bin_dir}/kode" 2>/dev/null || true)" = "${t3_home}/bin/kode" ]; then
  # Under `curl | sh` stdin is this script, so the launcher must not read it.
  desktop_version="$(NO_COLOR=1 "${bin_dir}/kode" --version </dev/null 2>/dev/null | sed -n 's/^t3 v\([0-9].*\)$/\1/p')"
  desktop_release="$(printf '%s\n' "$desktop_version" | sed -n 's/^\([0-9]\{1,\}\.[0-9]\{1,\}\.[0-9]\{1,\}\)\(-.*\)\{0,1\}$/\1/p')"
  # Kode's default channel can be a pinned nightly, so compare full versions.
  if [ -n "$desktop_release" ] && newer_version "$desktop_version" "$version"; then
    if "$interactive"; then printf '\r\033[2K' >&2; fi
    printf '  Kept the kode command from your desktop app: it runs %s, newer than %s.\n  To replace it anyway, set T3CODE_CHANNEL=stable and run this again.\n\n' "$desktop_version" "$version" >&2
    case ":${PATH}:" in
      *":${bin_dir}:"* | *":${bin_dir}/:"*) ;;
      *) printf '  %s is not on your PATH yet. Add it in the desktop app under Settings > About > kode command.\n\n' "$bin_dir" ;;
    esac
    exit 0
  fi
fi

stem="t3-${version}-${platform}-${arch}"
archive="${stem}.tar.gz"
versions_dir="${t3_home}/runtime/versions"
target_dir="${versions_dir}/${version}"

if [ -f "${target_dir}/t3" ] && [ -x "${target_dir}/t3" ] &&
  [ "$(cat "${target_dir}/.install-complete" 2>/dev/null)" = "$version" ] &&
  [ "$(cat "${target_dir}/.kode-runtime" 2>/dev/null)" = "$version" ]; then
  step "Version ${version} is already downloaded."
else
  mkdir -p "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  download_pid=
  trap '[ -z "$download_pid" ] || { kill "$download_pid" 2>/dev/null || true; wait "$download_pid" 2>/dev/null || true; }; rm -rf "$staging"' EXIT
  trap 'printf "\n" >&2; exit 130' INT
  trap 'printf "\n" >&2; exit 143' TERM

  if "$interactive"; then printf '\r\033[2K' >&2; fi
  printf '  %sInstalling%s Kode %s%s%s\n\n' "$muted" "$reset" "$bold" "$version" "$reset" >&2
  step "Downloading..."
  fetch_status=0
  fetch "${base_url}/v${version}/SHA256SUMS" "${staging}/SHA256SUMS" || fetch_status=$?
  if [ "$fetch_status" -eq 44 ]; then
    fail "Kode ${version} has no release archive for ${platform}-${arch}"
  elif [ "$fetch_status" -ne 0 ]; then
    fail "could not download the release checksums"
  fi
  expected="$(grep " \*\{0,1\}${archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || fail "t3 ${version} has no release archive for ${platform}-${arch}"
  download "${base_url}/v${version}/${archive}" "${staging}/${archive}" || fail "could not download ${archive}"

  step "Verifying the download..."
  actual="$(checksum "${staging}/${archive}")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive}"

  step "Extracting Kode..."
  tar -xzf "${staging}/${archive}" -C "$staging" --strip-components=1
  rm -f "${staging}/${archive}" "${staging}/SHA256SUMS"
  [ "$(cat "${staging}/.kode-runtime" 2>/dev/null)" = "$version" ] || fail "the archive does not contain the requested Kode runtime ($version)"
  [ "$("${staging}/t3" --version)" = "t3 v$version" ] || fail "the downloaded Kode executable does not report the requested version"
  printf '%s\n' "$version" > "${staging}/.install-complete"

  kode_publish_runtime "$staging" "$target_dir" "$version"
  rm -rf "$staging"
  trap - EXIT
fi

step "Setting up the kode command..."
mkdir -p "$bin_dir"
# Exec by absolute path: through a symlink, argv0 is the link, and the Cursor SDK looks for its
# helpers beside it. t3 update and t3 install write the same script.
nl='
'
launcher_head="#!/bin/sh${nl}exec '"
launcher_tail="' \"\$@\"${nl}"
# The x keeps a trailing newline in the path through command substitution.
launcher_script() {
  quoted="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$launcher_head" "${quoted%x}" "$launcher_tail"
}
# The executable an unedited launcher script at $1 runs; a user's own wrapper prints nothing.
script_t3() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -le 4096 ] || return 0
  contents="$(cat "$1"; printf x)"
  contents="${contents%x}"
  case "$contents" in "$launcher_head"*"$launcher_tail") ;; *) return 0 ;; esac
  quoted="${contents#"$launcher_head"}"
  unquoted="$(printf '%sx' "${quoted%"$launcher_tail"}" | sed "s/'\\\\''/'/g")"
  unquoted="${unquoted%x}"
  [ -n "$unquoted" ] && [ "$(launcher_script "$unquoted"; printf x)" = "${contents}x" ] && printf '%s' "$unquoted"
  return 0
}
# Replace only this home's own t3 launchers: into its versions, or the desktop app's launcher.
# Anything else (a user's script, a copied binary) belongs to someone else.
# Exactly <versions>/<version>/t3 ($1 under $2), never another program inside a version.
version_t3() {
  case "$1" in "$2"/*) ;; *) return 1 ;; esac
  case "${1#"$2"/}" in */*/*) return 1 ;; */t3) return 0 ;; *) return 1 ;; esac
}
slot_empty=true
if [ -e "${bin_dir}/kode" ] || [ -L "${bin_dir}/kode" ]; then
  slot_empty=false
  owned=false
  real_versions_dir="$(CDPATH='' cd -P -- "$versions_dir" && pwd)"
  if [ -L "${bin_dir}/kode" ]; then
    existing="$(readlink "${bin_dir}/kode" 2>/dev/null || true)"
    case "$existing" in /*) ;; *) existing="${bin_dir}/${existing}" ;; esac
  else
    existing="$(script_t3 "${bin_dir}/kode")"
  fi
  if [ -n "$existing" ]; then
    # Through a symlinked T3 home the path names the alias; resolve its folder to compare.
    existing_dir="$(CDPATH='' cd -P -- "$(dirname -- "$existing")" 2>/dev/null && pwd || true)"
    # The text alone counts only without . or .. segments (a pruned version leaves a dangling path).
    case "$existing" in
      */./* | */../* | */. | */..) ;;
      *)
        if version_t3 "$existing" "$versions_dir" || version_t3 "$existing" "$real_versions_dir" ||
          [ "$existing" = "${t3_home}/bin/kode" ]; then owned=true; fi
        ;;
    esac
    if [ -n "$existing_dir" ] && version_t3 "${existing_dir}/${existing##*/}" "$real_versions_dir"; then
      owned=true
    fi
  fi
  "$owned" || fail "another kode is already at ${bin_dir}/kode. Remove it and run this again, or run ${target_dir}/t3 directly."
fi
launcher_tmp="$(mktemp "${bin_dir}/.kode.XXXXXX")"
trap 'rm -f "$launcher_tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
launcher_script "${target_dir}/t3" > "$launcher_tmp"
chmod 755 "$launcher_tmp"
# An empty spot is hard-linked without -f, so a file that appears after the check above is kept.
if "$slot_empty"; then
  ln "$launcher_tmp" "${bin_dir}/kode" || fail "could not write ${bin_dir}/kode; something else was created there."
else
  # Known race, accepted: a file written here after the ownership check above is overwritten.
  # mv replaces a legacy symlink rather than writing through it.
  mv -f "$launcher_tmp" "${bin_dir}/kode"
fi
rm -f "$launcher_tmp"
trap - EXIT
# Pruning keeps what this launcher points at; a background service cannot see bin_dir otherwise.
launcher="$(CDPATH='' cd -P -- "$bin_dir" && pwd)/kode"
launchers="${t3_home}/runtime/launchers"
grep -qxF "$launcher" "$launchers" 2>/dev/null || printf '%s\n' "$launcher" >> "$launchers"
if "$interactive"; then printf '\r\033[2K' >&2; fi
printf '  %sInstalled Kode %s%s\n\n' "$green" "$version" "$reset" >&2
# The folder a shell reads its startup file from: $1 when set and safe to paste, else $2 when
# unset. A set but unsafe folder prints nothing, since the default would never be read.
read_from() {
  case "$1" in
    "") printf '%s' "$2" ;;
    /*) case "$1" in *[!A-Za-z0-9_./-]*) ;; *) printf '%s' "$1" ;; esac ;;
  esac
}
# A command to paste for zsh, Linux bash, or fish, like `kode install` prints. macOS bash reads only
# one of several startup files, so no single file is safe to change there.
path_command=
path_rest="$bin_dir"
path_prefix=
case "$bin_dir" in "$HOME"/*) path_rest="${bin_dir#"$HOME"}" path_prefix='$HOME' ;; esac
case "$path_rest" in *[!A-Za-z0-9_./-]*) path_rest= ;; esac
if [ -n "$path_rest" ]; then
  # Last on PATH, so it never shadows another kode.
  path_line="export PATH=\"\$PATH:${path_prefix}${path_rest}\""
  shell_name="${SHELL:-}"
  case "${shell_name##*/}" in
    zsh)
      # zsh reads .zshrc from ZDOTDIR when it is set; ~/.zshrc would never be read then.
      zsh_dir="$(read_from "${ZDOTDIR:-}" '~')"
      [ -z "$zsh_dir" ] || path_command="printf '\\n%s\\n' '${path_line}' >> ${zsh_dir}/.zshrc" ;;
    bash) [ "$platform" = darwin ] || path_command="printf '\\n%s\\n' '${path_line}' >> ~/.bashrc" ;;
    fish)
      # --path changes $PATH itself; fish_user_paths would go ahead of the system folders.
      config_dir="$(read_from "${XDG_CONFIG_HOME:-}" '~/.config')"
      fish_dir="${config_dir}/fish"
      [ -z "$config_dir" ] || path_command="mkdir -p ${fish_dir} && printf '\\n%s\\n' 'fish_add_path --append --path ${path_prefix}${path_rest}' >> ${fish_dir}/config.fish" ;;
  esac
fi
# A t3 earlier on PATH runs instead; the PATH command adds this folder last.
# A PATH entry with a trailing slash gives `dir//t3`.
first_t3="$(command -v kode 2>/dev/null | tr -s / || true)"
case "$first_t3" in "" | "${bin_dir}/kode") first_t3= ;; esac
if [ -n "$first_t3" ]; then
  shown="$(printf '%sx' "${bin_dir}/kode" | sed "s/'/'\\\\''/g")"
  printf "  Another kode at %s runs first, so run %s'%s'%s to use this one.\\n\\n" "$first_t3" "$bold" "${shown%x}" "$reset"
else
  case ":${PATH}:" in
    *":${bin_dir}:"* | *":${bin_dir}/:"*) printf '  Run %skode%s to use Kode here, or %skode up%s to use it from your other devices.\n\n' "$bold" "$reset" "$bold" "$reset" ;;
    *)
      if [ -n "$path_command" ]; then
        printf '  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %skode%s.\n\n' "$bin_dir" "$path_command" "$bold" "$reset"
      else
        printf '  Add %s to your PATH, then run %skode%s.\n\n' "$bin_dir" "$bold" "$reset"
      fi
      ;;
  esac
fi
