#!/bin/sh
set -eu
cd "$(dirname "$0")"
credential=mcp-token.json
case "$#:$*" in
  0:|1:--win11) local_dir="$(dirname "$PWD")/win11/.local"; extra=meshc-data/root-cert-public.crt ;;
  1:--configured|1:--remote)
    local_dir="$(dirname "$PWD")/.local/meshcentral-mcp"; extra=server.json
    if [ "$1" = --remote ]; then credential=reader-client.json; fi ;;
  *) echo 'Usage: start.sh [--win11|--configured|--remote]' >&2; exit 2 ;;
esac
set -- src/index.js "$@"
if [ "$credential" = reader-client.json ]; then
  set -- --allow-fs-read="$local_dir/client.crt" --allow-fs-read="$local_dir/client.key" "$@"
fi
exec env -i PATH=/usr/bin:/bin /usr/bin/node --permission --allow-net \
  --allow-fs-read="$PWD/src" --allow-fs-read="$PWD/node_modules" --allow-fs-read="$PWD/package.json" \
  --allow-fs-read="$local_dir/$credential" --allow-fs-read="$local_dir/$extra" \
  "$@"
