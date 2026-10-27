# demoparser2 (patched for RUSH)

`demoparser2.linux-x64-gnu.node` is not stored in git. `scripts/build-demoparser2.sh` checks out [LaihoE/demoparser](https://github.com/LaihoE/demoparser) at `45ca85aeac8fb0de9d385124d2c7fe0e7b8ff0c8`, applies `rush-qangle.patch`, and builds it with Rust `1.97.0` for `x86_64-unknown-linux-gnu`. Omerta Chat's Railpack build runs that script (`npm run build` in `package.json`, with `protobuf-compiler` and a C toolchain from `railpack.json`). `support/chasterstrike/demoparser.cjs` loads the result on glibc Linux x64 and falls back to the npm package everywhere else.

The npm build (0.41.3 and 0.42.0) fails on every RUSH demo with `MalformedMessage`. RUSH's conveyor (`CFuncConveyor`) uses a body component whose `m_angRotation` is `qangle_precise` with a bit count of 32, which is sent as three plain floats. The parser read it as a 20-bit precise angle, lost its place and failed a few fields later. The fix, in `src/parser/src/first_pass/sendtables.rs`:

```diff
-        if field.encoder == "qangle_precise" {
+        // A 32 bit precise angle is sent as three plain floats.
+        if field.encoder == "qangle_precise" && field.bitcount != 32 {
             field.decoder = QanglePresDecoder;
         }
```

The patch also drops the `voice` feature from `src/node/Cargo.toml` (and the Opus crates that feature locked), because nothing here reads voice data and that feature is not defined on this commit. Upstream `src/csgoproto/build.rs` clones SteamDatabase/GameTracking-CS2 at floating HEAD and regenerates `protobuf.rs`. The patch pins that clone to `04d3e4a67ac60168d0e79594c69a2116bb3b7278`, the snapshot that was HEAD on 2026-10-23.

Output on upstream's `test_demo.dem` is byte-for-byte the same as npm 0.42.0 for the unpatched parser. Delete this folder and `support/chasterstrike/demoparser.cjs` once an npm release reads RUSH demos.

To rebuild by hand: `bash scripts/build-demoparser2.sh` on glibc Linux x64, with `protobuf-compiler` installed. The script downloads rustup-init 1.29.2 from `static.rust-lang.org/rustup/archive/1.29.2/` and checks its sha256 (`5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4`) before running it, then installs Rust 1.97.0.

The toolchain and Cargo registry live in `.cache/demoparser` (or `/opt/demoparser-cache` on Railway, mounted by the `demoparser` locked cache in `railpack.json`). The source checkout and its `target` directories stay in that same cache. The outer build does not set `CARGO_TARGET_DIR`: `parser/build.rs` runs `cargo run` in `csgoproto`, and a shared target directory deadlocks on Cargo's target lock. A stamp of the upstream commit, the Rust toolchain, the rustup-init pin and the patch sha256 clears the cache when any of them change, so a later deploy reuses the compile instead of starting over. CI caches the same directory with `actions/cache`.
