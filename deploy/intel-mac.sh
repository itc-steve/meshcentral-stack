#!/bin/bash
# intel-mac.sh — user-local Node.js/Python/OpenSSL provisioning for fresh Intel macOS.
# Bash 3.2. ~/.local only; pinned SHA-256 verified before extraction; conflicts refused;
# safe to re-run. No admin, no shell-profile or system edits.
set -euo pipefail
umask 077
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
log() { printf '==> %s\n' "$*"; }

[ -n "${HOME:-}" ] || die "HOME is not set"
NODE_URL="https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-x64.tar.gz"
NODE_SHA="e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32"
NODE_DIR="$HOME/.local/lib/node-v26.15.1-darwin-x64"
PY_URL="https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.14.11%2B20261215-x86_64-apple-darwin-install_only_stripped.tar.gz"
PY_SHA="9e108fdb39f20ebcd1e618c3ece8d34e9b98731429e5f81729c867e94604b191"
PY_DIR="$HOME/.local/lib/python-3.14.11"
SSL_URL="https://github.com/openssl/openssl/releases/download/openssl-3.5.10/openssl-3.5.10.tar.gz"
SSL_SHA="809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03"
SSL_DIR="$HOME/.local/lib/openssl-3.5.10"
[ "$(id -u)" -ne 0 ] || die "do not run as root"
[ "$(uname -s)" = "Darwin" ] || die "not macOS (kernel: $(uname -s))"
[ "$(uname -m)" = "x86_64" ] || die "not Intel x86_64 (arch: $(uname -m)); Apple Silicon unsupported"
[ "$(sysctl -in sysctl.proc_translated 2>/dev/null || echo 0)" != 1 ] || die "running under Rosetta 2"
xcode-select -p >/dev/null 2>&1 || die "Apple Command Line Tools missing; run: xcode-select --install"
for t in clang git make perl curl tar shasum awk; do
  command -v "$t" >/dev/null 2>&1 || die "required tool missing: $t"
done
for d in "$HOME/.local" "$HOME/.local/bin" "$HOME/.local/lib" "$NODE_DIR" "$PY_DIR" "$SSL_DIR"; do
  [ ! -L "$d" ] || die "refusing symlinked destination: $d"
done
mkdir -p "$HOME/.local/bin" "$HOME/.local/lib" || die "cannot create ~/.local/bin or ~/.local/lib"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/intel-mac.XXXXXX")" || die "mktemp failed"
trap 'rm -rf "$TMP"' EXIT
fetch() { # fetch URL SHA256 DEST
  local url="$1" want="$2" dest="$3" got
  log "fetching $url"
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 30 --max-time 600 --output "$dest" "$url" || die "download failed: $url"
  got="$(shasum -a 256 "$dest" | awk '{print $1}')"
  [ "$got" = "$want" ] || die "SHA-256 mismatch for $dest: got $got, want $want"
}
link() {
  local name="$1"
  local target="$2"
  local l="$HOME/.local/bin/$name"
  if [ -L "$l" ]; then
    [ "$(readlink "$l")" = "$target" ] || die "refusing $l (points to $(readlink "$l"), expected $target)"
    [ -e "$l" ] || die "refusing broken link $l; remove it manually"
  elif [ -e "$l" ]; then
    die "refusing to overwrite existing $l"
  else
    ln -s "$target" "$l"
  fi
}
install_node() {
  if [ -x "$NODE_DIR/bin/node" ]; then log "node present; skipping"; else
    [ ! -e "$NODE_DIR" ] || die "$NODE_DIR exists but incomplete; remove it manually"
    fetch "$NODE_URL" "$NODE_SHA" "$TMP/node.tgz"
    tar -xzf "$TMP/node.tgz" -C "$HOME/.local/lib"; [ -x "$NODE_DIR/bin/node" ] || die "node extraction failed"
  fi
  link node "$NODE_DIR/bin/node"; link npm "$NODE_DIR/bin/npm"; link npx "$NODE_DIR/bin/npx"
}
install_python() {
  if [ -x "$PY_DIR/bin/python3" ]; then log "python present; skipping"; else
    [ ! -e "$PY_DIR" ] || die "$PY_DIR exists but incomplete; remove it manually"
    fetch "$PY_URL" "$PY_SHA" "$TMP/py.tgz"
    mkdir "$TMP/py"; tar -xzf "$TMP/py.tgz" -C "$TMP/py"
    [ -d "$TMP/py/python" ] || die "unexpected python tarball layout"
    mv "$TMP/py/python" "$PY_DIR"
  fi
  link python3 "$PY_DIR/bin/python3"
}
install_openssl() {
  if [ -x "$SSL_DIR/bin/openssl" ]; then log "openssl present; skipping"; else
    [ ! -e "$SSL_DIR" ] || die "$SSL_DIR exists but incomplete; remove it manually"
    fetch "$SSL_URL" "$SSL_SHA" "$TMP/ssl.tgz"
    tar -xzf "$TMP/ssl.tgz" -C "$TMP"; [ -d "$TMP/openssl-3.5.10" ] || die "unexpected openssl tarball layout"
    ( cd "$TMP/openssl-3.5.10" &&
      ./Configure darwin64-x86_64-cc no-shared no-tests --prefix="$SSL_DIR" --openssldir="$SSL_DIR/ssl" &&
      make -j3 build_sw &&
      make install_sw install_ssldirs ) || die "openssl build failed"
    [ -x "$SSL_DIR/bin/openssl" ] || die "openssl not installed"
  fi
  link openssl "$SSL_DIR/bin/openssl"
}
check() { # check BIN EXPECTED ARGS...
  local bin="$1" expected="$2" out; shift 2
  out="$("$bin" "$@" 2>&1)" || die "self-check failed: $bin $* ($out)"
  case "$out" in *"$expected"*) log "ok: $out";; *) die "self-check failed: $bin printed '$out'";; esac
}
log "provisioning into $HOME/.local"
install_node
install_python
install_openssl
export PATH="$HOME/.local/bin:$PATH"
check "$HOME/.local/bin/node" "v26.15.1" --version
check "$HOME/.local/bin/npm" "11.21.3" --version
check "$HOME/.local/bin/python3" "Python 3.14.11" --version
check "$HOME/.local/bin/openssl" "OpenSSL 3.5.10" version
printf '\nAdd to your shell profile yourself:\n  export PATH="$HOME/.local/bin:$PATH"\n'
