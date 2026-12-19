# Read-only module file conflict scanner

This engine replaces the directory walk, conflict grouping, and JSON encoding
behind Kagami's ordinary `module check-conflicts` command **when explicitly
linked**. The default build still uses C++. Module eligibility and managed
partition selection remain in the existing caller; the scanner never loads
modules, mounts files, or opens a payload file. Symlinks inside a payload can
be reported as declarations; they are never traversed. On Linux and Android,
each directory is opened with no-follow and traversed from its open descriptor.

The Rust engine retains the existing JSON rows (exact conflicts first,
followed by nearest ancestor conflicts). It bounds walk depth, entry count,
index bytes, output size, and time. Errors leave stdout untouched. A
symlinked root or invalid UTF-8 path fails closed in this experimental path.

## Host-only verification

```sh
p=tools/conflict-scan-rs
cargo build --locked --release --manifest-path "$p/Cargo.toml"
c++ -O2 -std=c++17 -Isrc "$p/fixture.cpp" \
  "$p/target/release/libkagami_conflict_scan.a" -ldl -lm -pthread \
  -o /tmp/kagami-conflict-fixture
rustc --edition 2021 "$p/test_conflict_fixture.rs" -o /tmp/test-conflicts
/tmp/test-conflicts /tmp/kagami-conflict-fixture
/tmp/test-conflicts /tmp/kagami-conflict-fixture --benchmark
```

The first Cargo build fetches the pinned libc crate. For the native command,
the experimental CMake cache option `KAGAMI_RUST_CONFLICT_ARCHIVE` accepts a
prebuilt archive for the target ABI; when absent, the Rust code is not linked.
The Linux fixture links only the scanner, not the daemon or the module.

On 48,000 synthetic files in 32 copied module folders, the Linux fixture
produced byte-identical JSON; the median was **128 ms C++ / 37 ms Rust** over
five measured runs after one warmup per engine. The ARM64 Android compiler
check is not an Android link, packaging, or on-device test.

## Module listing and display metadata

With the same archive, the separate opt-in `KAGAMI_RUST_MODULE_METADATA`
CMake switch replaces the native module-list directory index and
`module.prop` display field parser. Rust reads installed/staged directory
names in one pass and parses the four display fields from the caller's existing
bounded input buffer. The C++ caller still owns runtime observations, staged
precedence, eligibility and sorting; no backend or rule logic changed.

```sh
p=tools/conflict-scan-rs
cargo build --locked --release --manifest-path "$p/Cargo.toml"
c++ -O2 -std=c++17 -Iinclude -Isrc "$p/module_fixture.cpp" src/mount/module_scan.cpp \
  -o /tmp/kagami-metadata-legacy
c++ -O2 -std=c++17 -DKAGAMI_RUST_MODULE_METADATA=1 -Iinclude -Isrc \
  "$p/module_fixture.cpp" src/mount/module_scan.cpp \
  "$p/target/release/libkagami_conflict_scan.a" -ldl -lm -pthread \
  -o /tmp/kagami-metadata-rust
rustc --edition 2021 "$p/test_module_metadata.rs" -o /tmp/test-module-metadata
/tmp/test-module-metadata /tmp/kagami-metadata-legacy /tmp/kagami-metadata-rust
```

Pass `--benchmark` to repeat the timing comparison without Python.

A synthetic 16,000-directory Linux fixture produced identical results, with
medians of 7.20 ms (C++) and 6.96 ms (Rust). The fixture exercises neither
package creation nor an Android device.

## Optional read-only partition discovery

`KAGAMI_RUST_PARTITION_DISCOVERY` uses the same archive for the existing
partition-suggestion command. Rust intersects block-backed mount observations
with nonempty partition payload directories from mounted/partial modules,
and reports configured names that lack partition evidence. It caches each
canonical partition lookup once per request. It does not alter configuration,
switch namespaces, inspect file contents or mount anything. The explicit
system view (for example, PID 1's root) remains the path used for lookups;
canonical names are comparison evidence only. The Rust path rejects
out-of-root aliases as evidence and bounds reads by entry count and time.
The existing C++ engine remains the default.

The host fixture links the same command implementation with either engine:

```sh
p=tools/conflict-scan-rs
cargo build --locked --release --manifest-path "$p/Cargo.toml"
c++ -O2 -std=c++17 -Iinclude -Isrc "$p/partition_fixture.cpp" src/mount/partition_scan.cpp \
  -o /tmp/kagami-partition-legacy
c++ -O2 -std=c++17 -DKAGAMI_RUST_PARTITION_DISCOVERY=1 -Iinclude -Isrc \
  "$p/partition_fixture.cpp" src/mount/partition_scan.cpp \
  "$p/target/release/libkagami_conflict_scan.a" -ldl -lm -pthread -o /tmp/kagami-partition-rust
rustc --edition 2021 "$p/test_partition_discovery.rs" -o /tmp/test-partition-discovery
/tmp/test-partition-discovery /tmp/kagami-partition-legacy /tmp/kagami-partition-rust
```

Pass `--benchmark` to repeat the 1,400-module comparison without Python.

With 1,400 synthetic modules, both engines agreed and the host medians were
40.1 ms (C++) and 21.9 ms (Rust), five measured runs with one warmup per engine.
That does not establish an Android-device speedup.

## Optional diagnostic log rotation

With the same archive, `KAGAMI_RUST_LOG_ROTATION` uses Rust for the durable
`P`/ `R` boot journal and file rotation. The existing C++ caller still owns
the diagnostics opt-in, private-directory preparation, advisory lock and
line formatting; default builds still use the C++ rotation. Rust returns an
append-only file descriptor to the existing writer. The journal preserves
the old inode across recovery from an interrupted rotation; symlinks,
hardlinks and nonregular files cannot serve as the active log or marker.
No logging rule, mount behavior, or privacy default changes.
On Linux, `cargo test --locked --manifest-path tools/conflict-scan-rs/Cargo.toml log_rotation`
runs the Rust rotation tests in disposable directories without Python or the
C++ fixture. Use the comparison below to check the integrated C++ caller.

```sh
p=tools/conflict-scan-rs
cargo build --locked --release --manifest-path "$p/Cargo.toml"
sources="src/core/log.cpp src/core/runtime.cpp src/core/config.cpp src/core/flat_json.cpp src/core/json_value.cpp"
c++ -O2 -std=c++17 -Isrc -Iinclude "$p/log_rotation_fixture.cpp" $sources -o /tmp/log-cpp
c++ -O2 -std=c++17 -DKAGAMI_RUST_LOG_ROTATION=1 -Isrc -Iinclude \
  "$p/log_rotation_fixture.cpp" $sources "$p/target/release/libkagami_conflict_scan.a" \
  -ldl -lm -pthread -o /tmp/log-rust
rustc --edition 2021 "$p/test_log_rotation.rs" -o /tmp/test-log-rotation
/tmp/test-log-rotation /tmp/log-cpp /tmp/log-rust
```

The rootless fixture covers same-boot idempotence, simulated interruptions on
both sides of the rename, opt-in, and rejected hardlinked or nonregular files.

### Read-only storage capacity

When the existing Rust archive is selected, the storage summary reads
`statvfs` and calculates the size, available space, used space and percentage
in Rust. It uses the same path selected by the native storage command, keeps
the existing JSON formatting and error response, and does not allocate
disk space or touch a mount. The default native-only build is unchanged.
Rebuild the matching Rust archive before selecting it. To check the C ABI
without building the module:

```sh
cargo build --release --locked --offline --manifest-path tools/conflict-scan-rs/Cargo.toml
c++ -std=c++17 -DKAGAMI_RUST_STORAGE_SUMMARY=1 -Isrc \
  tools/conflict-scan-rs/storage_fixture.cpp \
  tools/conflict-scan-rs/target/release/libkagami_conflict_scan.a \
  -pthread -ldl -lm -o /tmp/kagami-storage-fixture
/tmp/kagami-storage-fixture
```

The same opt-in archive uses Rust for the existing full-allocation block
estimate, preserving the native verdicts for unknown block size, exact
capacity and rounded-up requests. This arithmetic is still used only by the
existing full-allocation fallback; it is not a space reservation and does
not change the sparse or image creation commands. The storage fixture
compares native and Rust decisions over 1,331 integer input combinations.

### Cleanup diagnostic preview

The opt-in archive parses the existing ordinary-backend cleanup journal in
Rust. It validates the full bounded current-boot journal before calling the
same read-only mount-identity probe, in the same order. The existing status
and retained/unmatched counts are unchanged, and no paths are emitted in
the summary. It neither retries cleanup nor detaches any mount.

```sh
c++ -std=c++17 -DKAGAMI_RUST_CLEANUP_PREVIEW=1 -Isrc \
  tools/conflict-scan-rs/cleanup_preview_fixture.cpp \
  tools/conflict-scan-rs/target/release/libkagami_conflict_scan.a \
  -pthread -ldl -lm -o /tmp/kagami-cleanup-fixture
/tmp/kagami-cleanup-fixture
```

### Boot timing report

The existing opt-in archive reads and validates the current-boot timing
records in Rust. The native report still omits timing when the three phase
measurements are missing or stale, and includes scan time only when its
own record matches that boot. The producers, instrumentation and JSON
fields are unchanged.

```sh
c++ -std=c++17 -DKAGAMI_RUST_BOOT_TIMING=1 -Isrc \
  tools/conflict-scan-rs/boot_timing_fixture.cpp \
  tools/conflict-scan-rs/target/release/libkagami_conflict_scan.a \
  -pthread -ldl -lm -o /tmp/kagami-boot-timing-fixture
/tmp/kagami-boot-timing-fixture
```

### Ordinary backend preview

The existing opt-in archive calculates the backend name and reason for the
read-only OverlayFS/Magic Mount preview in Rust. It uses the same prepared
ordinary candidates and metadata; capability detection, live backend
selection, saved settings and actual mounts are unchanged. Unsupported
global modes still stay outside this preview.

```sh
c++ -std=c++17 -DKAGAMI_RUST_BACKEND_PREVIEW=1 -Iinclude -Isrc \
  tools/conflict-scan-rs/backend_preview_fixture.cpp \
  tools/conflict-scan-rs/target/release/libkagami_conflict_scan.a \
  -pthread -ldl -lm -o /tmp/kagami-backend-preview-fixture
/tmp/kagami-backend-preview-fixture
```

### Boot status records

The existing `KAGAMI_RUST_BOOT_TIMING` archive selection also reads the current
boot's mount-stage status and ordinary Magic Mount/OverlayFS result records in
Rust. The report fields and cleanup checks stay in the existing caller. This
does not change the journal writers, boot sequence or mount operations.

Compare the native and Rust-linked paths on synthetic records:

```sh
p=tools/conflict-scan-rs
cargo build --release --locked --offline --manifest-path "$p/Cargo.toml"
c++ -O2 -std=c++17 -Iinclude -Isrc "$p/boot_status_fixture.cpp" -o /tmp/boot-status-native
c++ -O2 -std=c++17 -DKAGAMI_RUST_BOOT_TIMING=1 -Iinclude -Isrc \
  "$p/boot_status_fixture.cpp" "$p/target/release/libkagami_conflict_scan.a" \
  -ldl -lm -pthread -o /tmp/boot-status-rust
rustc --edition 2021 "$p/test_boot_status.rs" -o /tmp/test-boot-status
/tmp/test-boot-status /tmp/boot-status-native /tmp/boot-status-rust
```

### Mount status counts

With the existing native Rust archive selected, the status command uses
Rust to classify and count each already-selected ordinary mount table row.
The selection of owned rows, mount operations, and report fields are unchanged.
The classifier uses non-following metadata checks and never opens payloads.

The standalone `live_counts_fixture.cpp` can be compiled with
`c++ -std=c++17 -Isrc` for the native path. For the Rust path, add
`-DKAGAMI_RUST_CONFLICT_SCAN=1`, link the matching archive and pass
`-ldl -lm -pthread`. Run each binary with its own empty temporary directory
and compare stdout; the fixture creates only synthetic files and symlinks.

With the same module metadata selection, Rust also reads the four display
fields from the already-open module directory. It uses the caller's existing
scratch buffer and preserves nonblocking handling and the 1 MiB cap.
Module eligibility and payload handling are unchanged. The module metadata
fixture above checks both the native and Rust-linked readers.
