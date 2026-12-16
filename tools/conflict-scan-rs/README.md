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
python3 "$p/test_fixture.py" /tmp/kagami-conflict-fixture
python3 "$p/test_fixture.py" /tmp/kagami-conflict-fixture --benchmark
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
python3 "$p/test_module_metadata.py" /tmp/kagami-metadata-legacy /tmp/kagami-metadata-rust
```

A synthetic 16,000-directory Linux fixture produced identical results, with
medians of 7.20 ms (C++) and 6.96 ms (Rust). The fixture exercises neither
package creation nor an Android device.
