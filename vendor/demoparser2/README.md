# demoparser2 (patched for CS2 updates, deathmatch, and RUSH)

`demoparser2.linux-x64-gnu.node` is not stored in git. `scripts/build-demoparser2.sh` checks out [LaihoE/demoparser](https://github.com/LaihoE/demoparser) at `818034590d2b101c70b47b525c14b1d212718cbf` (2026-12-28), applies `deathmatch-polymorphic.patch` and `rush-qangle.patch`, and builds it with Rust `1.97.0` for `x86_64-unknown-linux-gnu`. Omerta Chat's Railpack build runs that script (`npm run build` in `package.json`, with `protobuf-compiler` and a C toolchain from `railpack.json`). `support/chasterstrike/demoparser.cjs` loads the result on glibc Linux x64 and falls back to the npm package everywhere else.

## Upstream fixes included in `818034590d`

- **#375**: CS2 14197 (2026-11-11) `fixed8` encoder for 8-bit fields.
- **#382**: Decode `ResourceId_t` as 64-bit (fixes `EntityNotFound` on non-zero `m_primaryGraphId`).
- **#387**: Round to nearest in `QuantalizedFloat::quantize` (fixes `CBeam` entity stream desync).
- **#388 / #398 / #399 / #400**: Hardening against malformed/implausible demo field counts and vector sizes.

## Local patches

1. `deathmatch-polymorphic.patch`: Rebased from upstream [LaihoE/demoparser#389](https://github.com/LaihoE/demoparser/pull/389). Tracks polymorphic pointer target types (such as `m_pGameModeRules` -> `CCSGameModeRules_Deathmatch`) so deathmatch demos no longer throw `IllegalPathOp`.
2. `rush-qangle.patch`:
   - Keeps the RUSH conveyor (`CFuncConveyor`) fix in `src/parser/src/first_pass/sendtables.rs`: `qangle_precise` with `bitcount == 32` is sent as three plain floats rather than a 20-bit precise angle.
   - Pins `SteamDatabase/GameTracking-CS2` in `src/csgoproto/build.rs` to `980913a311f4f425dc4fdd2f01571d135aa04472` (2026-12-17) instead of floating HEAD.
   - Syncs `src/node/Cargo.lock` so `cargo build --release --locked` succeeds cleanly.

To rebuild by hand: `bash scripts/build-demoparser2.sh` on glibc Linux x64, with `protobuf-compiler` (protoc 3.21.x) installed. The script downloads rustup-init 1.29.2 from `static.rust-lang.org/rustup/archive/1.29.2/`, verifies its sha256 (`5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4`), and installs Rust 1.97.0.

The toolchain and Cargo registry live in `.cache/demoparser` (or `/opt/demoparser-cache` on Railway, mounted by the `demoparser` locked cache in `railpack.json`). A stamp of the upstream commit, Rust toolchain, rustup-init pin, and combined sha256 of both patches clears the cache whenever any of them change. CI caches the same directory with `actions/cache`.
