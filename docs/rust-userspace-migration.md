# Kagami Rust userspace migration

Branch: `feat/rust-userspace-migration`. Baseline: `4901b6f`.
Keep experiments on this branch, separate from the active module.

## Scope and acceptance

Port pure transforms and read-only parsers before changing Android wiring.
Keep WebUI, DNS, boot, rollback, live mounts and module packaging unchanged in
this phase. Concealment, spoofing and detection-evasion code, kernel hooks and
privileged transport are outside this migration.

A host prototype is not a shipped port. Before enabling a Rust path:
- Verify output/status against the production implementation with real input
  as well as boundary and malformed-input fixtures.
- Verify the linked Android arm64 binary, peak memory, complete stage
  latency and fallback behavior on the same device. A Cargo target check is
  not a link or a runtime test.
- Keep existing state, ordering, temporary files and failure semantics. Do
  not let an incomplete comparison publish a cache or run a mount.
- Record independently reproducible measurements, separate from claims about
  end-to-end boot or refresh. If there is no measured improvement or if
  behavior differs, keep the legacy path authoritative.

## Branch ledger

| Stage | Status | Evidence and next decision |
| --- | --- | --- |
| Offline mountinfo counts | Inherited prototype | Real Linux count parity, different malformed-row policy. Not a substitute for native mount observation. |
| Normalize Hosts feed | Inherited prototype | 90,754 identical rows on saved public feed; no device measurement. |
| Normalize and sort individual Hosts snapshots | Implemented offline | Adds bounded Rust bytewise ordering and deduplication; native Awk and sort unchanged. |
| Merge several already-sorted ordinary Hosts snapshots | Next review | Determine whether current external/native merge is a bottleneck. If useful, implement and compare a streaming, bounded shadow helper that rejects order violations. |
| Read-only userspace metadata | Next review | Consider bounded compatibility evidence or ordinary inventories as independent units; do not migrate privileged dispatch or state transitions. |

Run the isolated crate tests and comparison from the repository root:

```sh
cargo test --offline --manifest-path tools/hosts-normalize/Cargo.toml
cargo build --offline --release --manifest-path tools/hosts-normalize/Cargo.toml
python3 tools/hosts-normalize/compare.py \
  tools/hosts-normalize/target/release/kagami-hosts-normalize --sorted
```

### Sort-stage measurements

Nine alternating runs on Linux x86-64, Rust 1.85.1 release and system Awk/sort.
All compared outputs matched byte for byte, including return 42 for empty
feeds. Timings include tool startup and pipe I/O, not downloads or cache
writes.

| Saved input | Unique output | Awk + sort p50 | Rust p50 |
| --- | ---: | ---: | ---: |
| 150,000 synthetic mixed rows | 93,779 rows | 249.2 ms | 47.0 ms |
| 2.74 MB public Hosts snapshot, SHA-256 as recorded in the crate README | 90,754 rows | 156.2 ms | 41.3 ms |

Six Rust tests, Clippy, and the Android arm64 type check passed. No module
build, physical-device run, or Android memory measurement was performed.
