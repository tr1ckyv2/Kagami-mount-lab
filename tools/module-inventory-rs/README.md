# Offline module inventory in Rust

Read-only offline inventory scanner. The previous Python implementation is
retained only as a parity fixture in `tests/`. Run the Rust command on
a stable, explicitly supplied offline directory containing ordinary module
source folders. It reads directory entries and file types, not file contents.
It does not mount anything, load modules, write settings, or discover a live
device path. Avoid concurrently modified or untrusted live trees: pathname
checks and later directory opens are not an isolation boundary.

By default the aggregate report omits module names and paths. Pass
`--include-paths` to inspect conflicting target paths and owner modules;
keep that detailed report local. Detail output is capped at 200 targets,
32 names per target, and an 800,000-byte budget. Nonprintable paths stay
in aggregate counts but are omitted from details. Character classification
is pinned to Unicode 15, so an older or newer Python Unicode database can
differ for recently assigned code points. Standalone partitions (such as `vendor/`) and their aliases
(`system/vendor/`) share a target. Repeated aliases inside the same module
cannot count as a conflict without another owner. Symlinks are not traversed.
The scanner caps entries at 250,000 and open directory depth at 64. On a limit
or read error it marks the result incomplete; partial counts are not suitable
as an exact inventory or for an absence claim.

```sh
cargo test --offline --manifest-path tools/module-inventory-rs/Cargo.toml
cargo build --locked --offline --release --manifest-path tools/module-inventory-rs/Cargo.toml
tools/module-inventory-rs/target/release/kagami-module-inventory ./copied-modules > inventory.json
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
target check passed. Detailed output also matches the legacy scanner in four fixture groups:
Unicode and escaped names, row and owner budgets, the serialized byte
budget, and the large synthetic tree. The tools can differ on partial
traversals; check `complete` before treating either result as authoritative.
The scanner is not wired into the Android status screen or a live device.

## Experimental successful-boot inventory engine

The existing `module/boot-history.sh` can use the Rust engine for capture and
comparison when `KAGAMI_BOOT_INVENTORY_ENGINE=rust` is set and a matching
`kagami-boot-inventory` executable is present in the module's `bin/` directory.
Without the helper the legacy engine remains in use. This is not packaged or
enabled by default.

Both engines use the same on-disk `boot-inventory.v1` format. Capture keeps
at most two completed inventories, skips repeat capture in the same boot,
and writes the snapshot by atomic rename. Compare emits only added, changed,
and removed counts. The Rust path bounds module metadata reads, rejects
malformed or oversized records, and does not inspect payloads or mount files.

```sh
cargo build --locked --offline --manifest-path tools/module-inventory-rs/Cargo.toml
python3 tools/module-inventory-rs/test_boot_cli.py \
  tools/module-inventory-rs/target/debug/kagami-boot-inventory
```
