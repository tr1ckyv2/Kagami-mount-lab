# Offline module inventory in Rust

Read-only aggregate counterpart to `scripts/module-inventory.py`. Run it on
a stable, explicitly supplied offline directory containing ordinary module
source folders. It reads directory entries and file types, not file contents.
It does not mount anything, load modules, write settings, or discover a live
device path. Avoid concurrently modified or untrusted live trees: pathname
checks and later directory opens are not an isolation boundary.

The aggregate report omits module names and paths, and there is no detailed
path mode. Standalone partitions (such as `vendor/`) and their aliases
(`system/vendor/`) share a target. Repeated aliases inside the same module
cannot count as a conflict without another owner. Symlinks are not traversed.
The scanner caps entries at 250,000 and open directory depth at 64. On a limit
or read error it marks the result incomplete; partial counts are not suitable
as an exact inventory or for an absence claim.

```sh
cargo test --offline --manifest-path tools/module-inventory-rs/Cargo.toml
cargo build --offline --release --manifest-path tools/module-inventory-rs/Cargo.toml
python3 tools/module-inventory-rs/compare.py \
  tools/module-inventory-rs/target/release/kagami-module-inventory
```

The bundled comparison checks the existing Python scanner on offline fixtures,
including conflict status, case, non-ASCII names, aliases, and symbolic links.
On a complete 30-module, 15,000-file synthetic snapshot, the aggregate reports
(excluding elapsed time) matched in all 11 alternating host runs. Process
p50 was **80.8 ms Python / 21.6 ms Rust** with 7,250 overlapping targets.
This includes launch and JSON serialization; it is not an Android measurement.
The Rust crate has no dependencies. Rust tests, Clippy and the Android arm64
target check passed. Python remains the active implementation; detailed output,
partial-traversal behavior, and Android linking/runtime are not equivalent or
verified by this comparison.
