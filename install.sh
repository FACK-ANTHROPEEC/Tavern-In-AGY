#!/bin/sh
set -eu
agy_root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
agy_mode=install
if [ "${1-}" = '--uninstall' ]; then agy_mode=uninstall; shift; fi

agy_runtime=''
if command -v node >/dev/null 2>&1; then
  if [ "$(node -p "Number(process.versions.node.split('.')[0])>=20" 2>/dev/null)" = "true" ]; then
    agy_runtime=$(command -v node)
  fi
fi

case "$(uname -s)" in
  Darwin) agy_embedded="${ANTIGRAVITY_USER_DATA_DIR:-$HOME/Library/Application Support/Antigravity}/bin/agy-node" ;;
  *) agy_embedded="${ANTIGRAVITY_USER_DATA_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity}/bin/agy-node" ;;
esac
if [ -z "$agy_runtime" ] && [ -x "$agy_embedded" ]; then
  if [ "$("$agy_embedded" -p "Number(process.versions.node.split('.')[0])>=20" 2>/dev/null)" = "true" ]; then
    agy_runtime="$agy_embedded"
  fi
fi

if [ -z "$agy_runtime" ]; then
  printf '%s\n' 'Install Node.js 20 or later, or start Antigravity once first.' >&2
  exit 1
fi

if [ "$agy_mode" = uninstall ]; then
  agy_tmp="${TMPDIR:-/tmp}"
  cd "$agy_tmp" 2>/dev/null || true
fi

exec "$agy_runtime" "$agy_root/scripts/$agy_mode.mjs" "$@"
