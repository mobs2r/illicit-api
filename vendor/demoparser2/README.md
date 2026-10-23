# demoparser2 (patched for RUSH)

`demoparser2.linux-x64-gnu.node` is a build of [LaihoE/demoparser](https://github.com/LaihoE/demoparser) at commit `45ca85a` with one change. `support/chasterstrike/demoparser.cjs` loads it on glibc Linux x64 (Railway) and falls back to the npm package everywhere else.

The npm build (0.41.3 and 0.42.0) fails on every RUSH demo with `MalformedMessage`. RUSH's conveyor (`CFuncConveyor`) uses a body component whose `m_angRotation` is `qangle_precise` with a bit count of 32, which is sent as three plain floats. The parser read it as a 20-bit precise angle, lost its place and failed a few fields later. The fix, in `src/parser/src/first_pass/sendtables.rs`:

```diff
-        if field.encoder == "qangle_precise" {
+        // A 32 bit precise angle is sent as three plain floats.
+        if field.encoder == "qangle_precise" && field.bitcount != 32 {
             field.decoder = QanglePresDecoder;
         }
```

The build also drops the `voice` feature from `src/node/Cargo.toml`, since nothing here reads voice data. Output on upstream's `test_demo.dem` is byte-for-byte the same as npm 0.42.0.

To rebuild: install Rust and `protobuf-compiler`, apply the diff, run `cargo build --release` in `src/node`, then `strip --strip-unneeded -o vendor/demoparser2/demoparser2.linux-x64-gnu.node target/release/liblaihoe_demoparser2.so`. Delete this folder once an npm release reads RUSH demos.
