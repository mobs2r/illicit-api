#!/usr/bin/env bash
# Build the glibc Linux x64 demoparser2 addon from a pinned upstream commit.
# Omerta's Railpack build runs this via `npm run build`. The .node file is not
# committed; see vendor/demoparser2/README.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PATCH="$ROOT/vendor/demoparser2/rush-qangle.patch"
OUT="$ROOT/vendor/demoparser2/demoparser2.linux-x64-gnu.node"
UPSTREAM_REPO="https://github.com/LaihoE/demoparser.git"
UPSTREAM_COMMIT="45ca85aeac8fb0de9d385124d2c7fe0e7b8ff0c8"
RUST_TOOLCHAIN="1.97.0"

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

for cmd in curl git patch strip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "build-demoparser2: missing $cmd" >&2
    exit 1
  fi
done
if ! command -v protoc >/dev/null 2>&1; then
  echo "build-demoparser2: missing protoc (protobuf-compiler)" >&2
  exit 1
fi

# Prefer the distro gcc. On this image `cc` is clang, and clang's libgcc search
# path records a different GCC note than the addon was first linked with.
if command -v gcc >/dev/null 2>&1; then
  export CC="${CC:-gcc}"
  export CXX="${CXX:-g++}"
fi

workdir="$(mktemp -d)"
cleanup() { rm -rf "$workdir"; }
trap cleanup EXIT

export RUSTUP_HOME="$workdir/rustup"
export CARGO_HOME="$workdir/cargo"
curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | \
  RUSTUP_INIT_SKIP_PATH_CHECK=yes sh -s -- -y --default-toolchain "$RUST_TOOLCHAIN" --profile minimal --no-modify-path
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

echo "build-demoparser2: fetching ${UPSTREAM_REPO} ${UPSTREAM_COMMIT}"
git -C "$workdir" init -q src
git -C "$workdir/src" remote add origin "$UPSTREAM_REPO"
git -C "$workdir/src" fetch --depth 1 origin "$UPSTREAM_COMMIT"
git -C "$workdir/src" checkout --quiet FETCH_HEAD
head="$(git -C "$workdir/src" rev-parse HEAD)"
if [[ "$head" != "$UPSTREAM_COMMIT" ]]; then
  echo "build-demoparser2: checkout ${head} is not ${UPSTREAM_COMMIT}" >&2
  exit 1
fi

git -C "$workdir/src" apply --check "$PATCH"
git -C "$workdir/src" apply "$PATCH"
grep -q 'field.encoder == "qangle_precise" && field.bitcount != 32' \
  "$workdir/src/src/parser/src/first_pass/sendtables.rs"

echo "build-demoparser2: cargo build --release --locked (${rustc_version})"
(
  cd "$workdir/src/src/node"
  cargo build --release --locked
)
strip --strip-unneeded -o "$OUT" "$workdir/src/src/node/target/release/liblaihoe_demoparser2.so"
chmod 755 "$OUT"
echo "build-demoparser2: $(sha256sum "$OUT")"
