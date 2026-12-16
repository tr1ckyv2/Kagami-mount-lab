# Mountinfo audit prototype

A host-only Rust starting point for comparing an ordinary, already captured
Linux mount snapshot. Supports Rust 1.65 or later with no third-party crates.
No network, root, FFI, live device access or mount operations. It reads stdin
and never prints original paths or identifiers. It is not part of CMake,
the Android ZIP, startup, or runtime. It does not replace the C++ mount parser.

```sh
cargo test --offline --manifest-path tools/mountinfo-audit/Cargo.toml
cargo check --offline --target aarch64-linux-android --manifest-path tools/mountinfo-audit/Cargo.toml
cargo run --offline --release --manifest-path tools/mountinfo-audit/Cargo.toml < mountinfo-snapshot.txt
```

The Android check requires the corresponding Rust standard-library target and does
not link or run the tool on a device.

The JSON result includes the count of valid mounts, OverlayFS mounts, tmpfs
mounts, other filesystems, and malformed rows. `complete` is false when a row is
malformed; in that case the process exits with status 2. No summary is emitted
on I/O failure or if the input exceeds 8 MiB, 65,536 rows or 64 KiB per row.
Optional mount tags are deliberately ignored; no relation between IDs or
mounts is inferred. See the [kernel mountinfo format description](https://www.kernel.org/doc/html/latest/filesystems/proc.html).

See [the performance review](../../docs/performance-and-rust-review.md) for the
integration and measurement gates. Do not use prototype counts as live mount
proof.

## Compare with the existing C++ display parser

On Linux, build the host adapter and Rust release CLI, then pass a saved
ordinary snapshot. Python 3.9 or newer runs the comparison offline.

From the repository root:

```sh
g++ -std=c++20 -O3 -Wall -Wextra -Werror -Isrc \
  tools/mountinfo-audit/tests/native_counts.cpp -o /tmp/kagami-native-counts
cargo build --offline --release --manifest-path tools/mountinfo-audit/Cargo.toml
python3 tools/mountinfo-audit/compare.py \
  --cpp /tmp/kagami-native-counts \
  --rust tools/mountinfo-audit/target/release/kagami-mountinfo-audit \
  --snapshot mountinfo-snapshot.txt
```

Omit the snapshot for only synthetic fixtures. The comparison reports aggregate
counts, empty-input overhead, p50/p95 process timings and Linux child RSS
high-water marks. The timing includes process startup, reading and JSON output;
it does not measure a warm daemon or an Android build. Very small workloads may
show the same RSS because of launcher overhead and accounting granularity.
The shared limit is 1 MiB. The adapter never mounts, unmounts or runs the daemon.

Valid rows must produce identical counts. The malformed fixture intentionally
demonstrates a difference: the native *display* parser can accept an incomplete
row that the Rust auditor rejects. Replacing the native parser would change
behavior on such inputs; equal totals on valid data are not a porting approval.
