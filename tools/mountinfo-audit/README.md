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
