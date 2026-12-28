#!/bin/sh
set -eu
PATH=/usr/bin:/bin
unset CDPATH
cd "$(dirname "$0")"
credential=mcp-token.json
mode=${1:-}
case "$#:$mode" in
  0:|1:--win11) local_dir="$(dirname "$PWD")/win11/.local"; extra=meshc-data/root-cert-public.crt ;;
  1:--configured|1:--remote)
    local_dir="$(dirname "$PWD")/.local/meshcentral-mcp"; extra=server.json
    if [ "$1" = --remote ]; then credential=reader-client.json; fi ;;
  1:--pi)
    local_dir="${HOME:?}/.pi/agent/meshcentral"; extra=server.json; credential=reader-client.json ;;
  *) echo 'Usage: start.sh [--win11|--configured|--remote|--pi]' >&2; exit 2 ;;
esac
set -- src/index.js "$@"
if [ "$credential" = reader-client.json ]; then
  set -- --allow-fs-read="$local_dir/client.crt" --allow-fs-read="$local_dir/client.key" "$@"
fi
for node in /usr/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
  case "$(env -i PATH="$PATH" "$node" --version 2>/dev/null)" in
    v26.*) break ;;
    *) node='' ;;
  esac
done
if [ -z "$node" ] && [ "$(uname -s)" = Darwin ] && [ -n "${HOME:-}" ]; then
  node="$HOME/.local/lib/node-v26.15.1-darwin-x64/bin/node"
  # Only the exact Intel binary from the official archive is accepted outside system paths.
  digest=$(env -i PATH="$PATH" /usr/bin/shasum -a 256 < "$node")
  [ "${digest%% *}" = e1c662e6fbcaa462bebf5aad30346e71c77ee18fb4b82cce2acdef5613985bda ] || exit 1
fi
: "${node:?Node.js 26 not found in supported locations}"
set -- "$node" --permission --allow-net \
  --allow-fs-read="$PWD/src" --allow-fs-read="$PWD/node_modules" --allow-fs-read="$PWD/package.json" \
  --allow-fs-read="$local_dir/$credential" --allow-fs-read="$local_dir/$extra" \
  "$@"
if [ "$mode" = --pi ]; then set -- "HOME=$HOME" "$@"; fi
exec env -i PATH="$PATH" "$@"
