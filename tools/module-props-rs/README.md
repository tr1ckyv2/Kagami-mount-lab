# Offline module display metadata

This dependency-free Rust prototype parses the four display fields Kagami's
native scanner reads from `module.prop`. Values borrow the original bytes.
It recognizes exact keys, takes the last matching value, distinguishes an
absent name from an empty name, and preserves carriage returns, invalid UTF-8
and embedded NULs. The 1 MiB limit matches the native scanner.

The prototype reads stdin; the caller selects a trusted regular file or saved
input. It does not discover modules, validate an install ZIP, execute input,
or read or change settings. Its framing is for differential tests, not for
displaying arbitrary bytes in a terminal. In order `name`, `version`, `author`,
`description`, each field is a decimal byte count and newline followed by
that many bytes; absent name alone is represented by `-\n`. Input overflow
exits 2 without a report. An output I/O failure can leave partial output.

Run the dependency-free Cargo tests from the repository root:

```sh
cargo test --offline --manifest-path tools/module-props-rs/Cargo.toml
```

The CLI tests cover byte framing, 64 field subsets and orders, usage errors, and
the exact-size and oversize cases. They need only Rust. The legacy comparison
below is separate and still used by the repository prototype check (Linux,
C++17 and Python 3.9+):

```sh
cargo build --offline --release --manifest-path tools/module-props-rs/Cargo.toml
python3 tools/module-props-rs/compare.py \
  tools/module-props-rs/target/release/kagami-module-props
```

The comparison compiles the original `src/mount/module_scan.cpp` into a
fixture-only host runner. It checks the repository's real module metadata,
encoding boundaries and a deterministic generated corpus. Native filesystem
handling (including non-regular files and read errors) remains outside this
parser; the production scanner and install-preview ZIP validation are unchanged.
