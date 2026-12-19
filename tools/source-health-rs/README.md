# Offline source checkout health

The primary standalone developer command for source checkout health. It checks the
expected checkout files, exact module ID agreement, three-part release version,
and whether the lkmloader checkout is populated. It does not parse full YAML,
execute source files, build an artifact, or access the Android runtime.
It emits only fixed check names and statuses, not checkout paths or values.

```sh
cargo test --locked --offline --manifest-path tools/source-health-rs/Cargo.toml
cargo run --locked --offline --release --manifest-path tools/source-health-rs/Cargo.toml -- --root .
```

Use a trusted, stable checkout. Like the Python utility, ordinary filesystem
checks follow regular-file symlinks. The Rust utility requires explicit
`--root`, caps each metadata input at 1 MiB, and checks ASCII release digits
rather than Python's Unicode decimal digits. Limit, encoding and I/O errors
return 2 without a JSON report. A complete report returns 1 when any check
fails, or 0 when none fail; an unpopulated submodule is unmeasured.
Neither command above requires Python. The Cargo tests exercise the existing
report contract across line endings, duplicate keys and byte boundaries. Package
CI still uses the historical Python source-health script; it is unchanged.
