#!/usr/bin/env bash
# Build the glibc Linux x64 demoparser2 addon from a pinned upstream commit.
# Omerta's Railpack build runs this via `npm run build`. The .node file is not
# committed; see vendor/demoparser2/README.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PATCH_DM="$ROOT/vendor/demoparser2/deathmatch-polymorphic.patch"
PATCH_RUSH="$ROOT/vendor/demoparser2/rush-qangle.patch"
OUT="$ROOT/vendor/demoparser2/demoparser2.linux-x64-gnu.node"
UPSTREAM_REPO="https://github.com/LaihoE/demoparser.git"
UPSTREAM_COMMIT="818034590d2b101c70b47b525c14b1d212718cbf"
RUST_TOOLCHAIN="1.97.0"
# rustup 1.29.2, the current static.rust-lang.org dist as of 2026-10-27.
# https://static.rust-lang.org/rustup/archive/1.29.2/x86_64-unknown-linux-gnu/rustup-init.sha256
RUSTUP_INIT_VERSION="1.29.2"
RUSTUP_INIT_SHA256="5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4"
RUSTUP_INIT_URL="https://static.rust-lang.org/rustup/archive/${RUSTUP_INIT_VERSION}/x86_64-unknown-linux-gnu/rustup-init"

on_railway=0
if [[ -n "${RAILWAY_ENVIRONMENT:-}${RAILWAY_SERVICE_ID:-}" ]]; then
  on_railway=1
fi
if [[ "$(uname -s)" != "Linux" || "$(uname -m)" != "x86_64" ]]; then
  if [[ "$on_railway" -eq 1 ]]; then
    echo "build-demoparser2: Railway image is not linux x64" >&2
    exit 1
  fi
  echo "build-demoparser2: skipping (linux x64 only)"
  exit 0
fi
if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
  if [[ "$on_railway" -eq 1 ]]; then
    echo "build-demoparser2: Railway image is not glibc" >&2
    exit 1
  fi
  echo "build-demoparser2: skipping (glibc only)"
  exit 0
fi

for cmd in curl git patch strip sha256sum; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "build-demoparser2: missing $cmd" >&2
    exit 1
  fi
done
if ! command -v protoc >/dev/null 2>&1; then
  echo "build-demoparser2: missing protoc (protobuf-compiler)" >&2
  exit 1
fi

# Prefer the distro gcc. On some images `cc` is clang, and clang's libgcc search
# path records a different GCC note than the addon was first linked with.
if command -v gcc >/dev/null 2>&1; then
  export CC="${CC:-gcc}"
  export CXX="${CXX:-g++}"
fi

if [[ -n "${DEMOPARSER_CACHE_DIR:-}" ]]; then
  CACHE_ROOT="$DEMOPARSER_CACHE_DIR"
elif [[ "$on_railway" -eq 1 ]]; then
  # Railpack mounts this path on the build step. See railpack.json.
  CACHE_ROOT="/opt/demoparser-cache"
else
  CACHE_ROOT="$ROOT/.cache/demoparser"
fi
mkdir -p "$CACHE_ROOT"

patch_hash="$(sha256sum "$PATCH_DM" "$PATCH_RUSH" | sha256sum | awk '{print $1}')"
stamp="${UPSTREAM_COMMIT} ${RUST_TOOLCHAIN} rustup-init ${RUSTUP_INIT_VERSION} ${RUSTUP_INIT_SHA256} patches ${patch_hash}"
if [[ "$(cat "$CACHE_ROOT/stamp" 2>/dev/null || true)" != "$stamp" ]]; then
  echo "build-demoparser2: pin changed, clearing compiled artifacts in ${CACHE_ROOT}"
  find "$CACHE_ROOT" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  printf '%s\n' "$stamp" > "$CACHE_ROOT/stamp"
fi

export RUSTUP_HOME="$CACHE_ROOT/rustup"
export CARGO_HOME="$CACHE_ROOT/cargo"
mkdir -p "$RUSTUP_HOME" "$CARGO_HOME"

if [[ ! -x "$CARGO_HOME/bin/rustc" ]] || ! "$CARGO_HOME/bin/rustc" --version 2>/dev/null | grep -q "^rustc ${RUST_TOOLCHAIN} "; then
  installer_dir="$(mktemp -d)"
  installer="$installer_dir/rustup-init"
  curl --proto '=https' --tlsv1.2 --retry 3 --retry-delay 2 -fsSL "$RUSTUP_INIT_URL" -o "$installer"
  actual="$(sha256sum "$installer" | awk '{print $1}')"
  if [[ "$actual" != "$RUSTUP_INIT_SHA256" ]]; then
    echo "build-demoparser2: rustup-init ${RUSTUP_INIT_VERSION} sha256 ${actual} != ${RUSTUP_INIT_SHA256}" >&2
    rm -rf "$installer_dir"
    exit 1
  fi
  chmod 755 "$installer"
  # rustup-init is a multicall binary. It installs only when argv0 is rustup-init.
  RUSTUP_INIT_SKIP_PATH_CHECK=yes "$installer" -y --default-toolchain "$RUST_TOOLCHAIN" --profile minimal --no-modify-path
  rm -rf "$installer_dir"
fi
# shellcheck disable=SC1091
source "$CARGO_HOME/env"
rustc_version="$(rustc --version)"
case "$rustc_version" in
  "rustc ${RUST_TOOLCHAIN} "*) ;;
  *)
    echo "build-demoparser2: expected rustc ${RUST_TOOLCHAIN}, got ${rustc_version}" >&2
    exit 1
    ;;
esac

src="$CACHE_ROOT/src"
if [[ ! -d "$src/.git" ]] || [[ "$(git -C "$src" rev-parse HEAD 2>/dev/null || true)" != "$UPSTREAM_COMMIT" ]]; then
  echo "build-demoparser2: fetching ${UPSTREAM_REPO} ${UPSTREAM_COMMIT}"
  rm -rf "$src"
  mkdir -p "$src"
  git -C "$src" init -q
  git -C "$src" remote add origin "$UPSTREAM_REPO"
  git -C "$src" fetch --depth 1 origin "$UPSTREAM_COMMIT"
  git -C "$src" checkout --quiet FETCH_HEAD
fi
head="$(git -C "$src" rev-parse HEAD)"
if [[ "$head" != "$UPSTREAM_COMMIT" ]]; then
  echo "build-demoparser2: checkout ${head} is not ${UPSTREAM_COMMIT}" >&2
  exit 1
fi

sendtables="$src/src/parser/src/first_pass/sendtables.rs"
if ! grep -q 'has_polymorphic_pointer' "$sendtables"; then
  git -C "$src" apply --check "$PATCH_DM"
  git -C "$src" apply "$PATCH_DM"
fi
grep -q 'has_polymorphic_pointer' "$sendtables"

if ! grep -q 'field.encoder == "qangle_precise" && field.bitcount != 32' "$sendtables"; then
  git -C "$src" apply --check "$PATCH_RUSH"
  git -C "$src" apply "$PATCH_RUSH"
fi
grep -q 'field.encoder == "qangle_precise" && field.bitcount != 32' "$sendtables"

echo "build-demoparser2: cargo build --release --locked (${rustc_version})"
(
  cd "$src/src/node"
  cargo build --release --locked
)
strip --strip-unneeded -o "$OUT" "$src/src/node/target/release/liblaihoe_demoparser2.so"
chmod 755 "$OUT"
echo "build-demoparser2: $(sha256sum "$OUT")"
