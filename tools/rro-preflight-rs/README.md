# Offline Android RRO preflight

This is the direct Rust replacement of the previous Python CLI. It reads a
decoded Android manifest and, optionally, a saved Overlay Manager listing.
It never opens an APK, contacts a device, or changes an overlay. Report schema
and exit codes are unchanged; package identifiers are opt-in.

```sh
cargo build --locked --release --manifest-path tools/rro-preflight-rs/Cargo.toml
tools/rro-preflight-rs/target/release/kagami-rro-preflight AndroidManifest.xml \
  --observed overlays.txt --expect enabled > rro-report.json
python3 tools/rro-preflight-rs/test_cli.py \
  tools/rro-preflight-rs/target/release/kagami-rro-preflight
```

The only dependency is a pinned roxmltree revision. Cargo fetches it on the
first build; later builds can add `--offline` with a populated cache. Inputs
are bounded to 1 MiB apiece; XML has an additional 100,000-node limit and
DTDs are rejected. The original parser remains only as a test oracle.
