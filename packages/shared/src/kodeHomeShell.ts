// Keep the standalone install.sh guard in sync (scripts/install.test.ts).
export const KODE_HOME_ASSERT_SCRIPT = `case "$KODE_HOME" in
  /*) ;;
  *) kode_cwd="$(pwd -P && printf .)"; KODE_HOME="\${kode_cwd%??}/$KODE_HOME" ;;
esac
kode_home_conflict() {
  printf 'Kode needs its own data and runtime directories, separate from ~/.t3.\\n' >&2
  exit 1
}
kode_canonical_path() (
  [ "$2" -lt 64 ] || exit 1
  if [ -d "$1" ]; then cd -P "$1" && pwd -P; exit; fi
  location="\${1%/}"
  directory="\${location%/*}"
  parent="$(kode_canonical_path "\${directory:-/}" "$(( $2 + 1 ))" && printf .)" || exit 1
  parent="\${parent%??}"
  if [ -L "$location" ]; then
    link="$(readlink "$location" && printf .)" || exit 1
    link="\${link%??}"
    case "$link" in /*) ;; *) link="$parent/$link" ;; esac
    kode_canonical_path "$link" "$(( $2 + 1 ))"
  else
    name="\${location##*/}"
    case "$name" in
      .) printf '%s\\n' "$parent" ;;
      ..) ancestor="\${parent%/*}"; printf '%s\\n' "\${ancestor:-/}" ;;
      *) printf '%s/%s\\n' "\${parent%/}" "$name" ;;
    esac
  fi
)
kode_for_state_locations() (
  base="$1"; callback="$2"; shift 2
  physical="$(kode_canonical_path "$base" 0 && printf .)" || exit 1
  "$callback" "\${physical%??}" "$@" || exit 1
  # A separate root can still link individual databases, state or runtime paths.
  for folder in "$base" "$base/userdata" "$base/userdata/secrets" "$base/userdata/themes" \
    "$base/runtime" "$base/runtime/versions" "$base/runtime/archives" "$base/runtime/versions/"* \
    "$base/runtime/archives/"* "$base/ssh-launch" "$base/ssh-launch/"* "$base/wsl-runtime" "$base/wsl-runtime/"*; do
    [ -d "$folder" ] || continue
    for entry in "$folder/"* "$folder/".[!.]* "$folder/"..?*; do
      if [ -L "$entry" ]; then
        physical="$(kode_canonical_path "$entry" 0 && printf .)" || exit 1
        "$callback" "\${physical%??}" "$@" || exit 1
      fi
    done
  done
)
kode_locations_disjoint() {
  case "\${2%/}/" in "\${1%/}/"*) return 1 ;; esac
  if [ "$KODE_ORIGINAL_PRESENT" = 1 ]; then
    case "\${1%/}/" in "\${2%/}/"*) return 1 ;; esac
  fi
  return 0
}
kode_compare_original_locations() {
  kode_for_state_locations "$HOME/.t3" kode_locations_disjoint "$1"
}
KODE_ORIGINAL_PRESENT=0
if [ -e "$HOME/.t3" ] || [ -L "$HOME/.t3" ]; then KODE_ORIGINAL_PRESENT=1; fi
kode_for_state_locations "$KODE_HOME" kode_compare_original_locations || kode_home_conflict
for file in "$KODE_HOME/userdata/"* "$KODE_HOME/userdata/secrets/"* "$KODE_HOME/userdata/themes/"* \
  "$KODE_HOME/runtime/"* "$KODE_HOME/runtime/versions/"*/* "$KODE_HOME/runtime/archives/"*/* \
  "$KODE_HOME/ssh-launch/"*/* "$KODE_HOME/wsl-runtime/"*/*; do
  [ -f "$file" ] || continue
  if [ "$file" -ef "$HOME/.t3/\${file#"$KODE_HOME/"}" ]; then kode_home_conflict; fi
done`;
