# Bounded daemon log summary

This Rust helper replaces the shell's tail/AWK grouping for the daemon log
sections of the existing support export when `KAGAMI_LOG_SUMMARY_ENGINE=rust`
and a matching `bin/kagami-log-summary` helper are present. The default is
unchanged and the helper is not packaged automatically.

It opens only a caller-supplied regular log file, reads at most 512 KiB from
its end, and summarizes at most 1,200 complete recent lines. Output contains
only fixed labels, counts and up to 160 warning/error summaries with bounded
early-boot timestamps. No raw log lines, file paths or account strings are
copied. If the byte budget trims the requested window, the report says so.
An unavailable or disappearing log produces a fixed skipped-check notice;
logging settings and other export sections are unchanged.

```sh
p=tools/log-summary-rs
cargo build --locked --release --manifest-path "$p/Cargo.toml"
python3 "$p/test_log_summary.py" "$p/target/release/kagami-log-summary"
```

The first Cargo build fetches the pinned libc crate. The test invokes the same
diagnostics log section in a temporary directory and compares counts and event
ordering with its existing AWK path. It also checks privacy on oversize input,
named-pipe and symlink rejection, and legacy fallback.

The same existing Rust selection also formats the allow-listed WebUI snapshot
section of the support report. It does not read live diagnostics or change the
report fields. The shell retains the AWK fallback if the helper is absent or
does not support the internal snapshot mode.

```sh
cargo test --locked --offline --manifest-path tools/log-summary-rs/Cargo.toml \
  --test webui_snapshot
```

The same opt-in Rust path also formats the existing WebUI interaction timing
and session event sections. It preserves the legacy input limits, event
allow-list, and report text. Slow-frame detail remains unchanged.

The Module, Recovery and Storage sections also use this existing opt-in helper
for field extraction. The Rust path preserves the C-locale scalar matcher and
allow-list. It falls back to the previous shell pipeline if the helper is
unavailable or input falls outside the bounded byte path. No collection or
privileged behavior changes.
