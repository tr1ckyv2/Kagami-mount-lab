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
| OverlayFS child-path parsing | Implemented offline | Original C++ path output matched a saved snapshot and synthetic corpus; current live preflight is unchanged. |
| Normalize Hosts feed | Inherited prototype | 90,754 identical rows on saved public feed; no device measurement. |
| Normalize and sort individual Hosts snapshots | Implemented offline | Adds bounded Rust bytewise ordering and deduplication; native Awk and sort unchanged. |
| Merge several already-sorted ordinary Hosts snapshots | Implemented offline | Bounded streaming Rust helper compares with the GNU sort fast path; an error requires discarding partial stdout. No cache or boot wiring. |
| Aggregate module inventory | Implemented offline | Rust matched the standard Python report on complete fixtures. Detailed path output and partial-traversal policy remain Python-only. |
| Module display metadata | Implemented offline | Byte-preserving Rust parser matched native scanner on 70 fixtures; no filesystem or production integration. |
| Source checkout health | Implemented offline | Current checkout and 43 synthetic states matched the Python report except elapsed time; no build or runtime path changed. |
| Read-only configuration summaries | Next review | Start with isolated non-privileged data and use the actual legacy reader for parity. |

On Linux, run all five standalone Rust crates and all eight legacy parity
checks with `python3 scripts/check-rust-prototypes.py`. Requires Rust with
rustfmt and Clippy, Python 3.9+, a C++20 toolchain, Awk and GNU sort. Add
`--android-typecheck` if the arm64 Android standard library is installed.
The runner uses synthetic or repository fixtures, no downloaded inputs,
isolated temporary builds and one comparison trial per benchmark-capable tool.
Use the standalone tools for meaningful performance measurements.

This branch is not a release source. Stable UI, artwork, packaging and
documentation updates through main commit `a527bc5` are merged here; the
Rust prototypes still do not run in the Android module. The later live update
feed switch is intentionally outside this branch synchronization.

For just the Hosts sort stage, use:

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

### Sorted multi-source merge

Eight synthetic sorted sources produced 240,000 input rows (6,960,000
bytes), and both implementations returned the same 100,000 unique rows in
11 alternating runs. In this host process test, the Rust merge including
canonical-row validation took **58.9 ms p50** versus **45.1 ms** for GNU
`sort -m -u`. This iteration does not justify replacement: GNU sort does
not perform the Rust helper's format validation and remains the fast path.
Bad ordering, truncated lines, noncanonical rows and source limits were
also checked. The Hosts crate now has nine passing tests, plus Clippy and
the arm64 target check. Android link, memory and runtime remain unmeasured.


### Aggregate module inventory

The standalone [Rust scanner](../tools/module-inventory-rs/README.md) matched
the legacy Python scanner for aggregate counts and exit behavior on complete
fixtures. It keeps paths out of the report, skips symlinks, and marks bounded
or errored traversal incomplete. Across 11 alternating runs on 30 modules
and 15,000 files, process p50 was **80.8 ms Python / 21.6 ms Rust**, with
7,250 overlapping targets. Rust tests (2), legacy Python tests (4), Clippy,
and Rust arm64 type-check passed; Android linking, runtime and the detailed
report were not migrated in this pass.

### Module display metadata

The [Rust parser](../tools/module-props-rs/README.md) matched the original C++
scanner's output and size-limit behavior on 70 host fixtures, including the
repository's own module properties. It preserves raw field bytes and the
missing-vs-empty distinction for the name. Five Rust tests, Clippy and the
Android arm64 type check passed. No timing claim: this only isolates parsing,
and production also handles directory scanning and filesystem errors.

### Ordinary OverlayFS preflight path parsing

A separate [offline CLI](../tools/mountinfo-audit/README.md) matched the
original C++ OverlayFS reader across 56 cases (53 fixtures and three roots
in one saved Linux snapshot). It preserves literal path-prefix behavior,
octal escape decoding and byte ordering. Nine tests, Clippy and Android
arm64 type check passed. With a generated 20,000-row snapshot and 12
alternating timed host runs per binary, process p50 was **23.74 ms C++ /
6.44 ms Rust**, including startup and pipes. Rust refuses oversized snapshots
and does not replace the existing live preflight; no device timing or mount
was performed. Keep output local because it includes snapshot paths.

### Source checkout health

The [dependency-free Rust implementation](../tools/source-health-rs/README.md)
matched the Python tool's exit codes and check reports (excluding elapsed
time) on the checkout and 43 synthetic states. Rust separately rejects
oversized and invalid UTF-8 metadata and deliberately checks ASCII release
digits rather than Python's wider Unicode decimal classes. Three Rust tests,
the legacy source-health regression suite, Clippy, and an Android arm64 type
check passed in the prototype. The developer guide now runs the Rust CLI
directly, and Cargo integration tests check the established report and exit
codes without Python. Existing package and release CI checks were not changed.

### Hosts sort near the input budget

Pass `--sorted --stress-sort` to `tools/hosts-normalize/compare.py` to
exercise a shuffled 330,000-domain snapshot. It generates 7,920,000
canonical output bytes, close to the 8 MiB sort limit. The Awk-plus-sort
and Rust outputs and exit status matched. A separate unit test verifies
a valid 253-byte domain emitted after a long run of duplicates near that
same limit.
A 400,001-duplicate case also checks that Rust rejects above its pre-dedup
row cap with zero output while the legacy transform still produces one row.

A compact four-byte sort index was also tried. Across 14 alternating runs
on this fixture (Linux x86-64, release builds, local file I/O), the
prototype lowered median per-process peak RSS from 13,912 to 11,264 KiB
but raised median runtime from 80.3 to 96.9 ms. The compact index was not
adopted; production and the offline sort strategy are unchanged. These
are host measurements, not Android results.

### Standalone Android Hosts linker helper

The Hosts CLI has a [separate Android build command](../tools/hosts-normalize/README.md#standalone-android-arm64-build)
at API 26. Its tests cover accepting the intended ELF shape, rejecting
a host/wrong-loader binary, and not publishing on failure. They use a
controlled Cargo fixture and real ELF inspection. An actual NDK link,
physical-device run and comparison with Android Awk/sort are still open.

### Complete offline Hosts staging

`--stage-sorted` couples single-source normalization/sorting and bounded
multi-source merging with a new-file-only final step. It keeps intermediate
files private on the same filesystem and never publishes a partial or empty
result. Seven end-to-end tests compare the file to the legacy transformation
on eight snapshots and cover a broken later source, source budgets, all-empty
input, symlink or file collisions, and concurrent writers. The production
refresh still uses its existing tools and data paths, and the Android binary
has not been linked or run. Treat this as a complete offline candidate
pipeline, not a faster live refresh or crash-durable cache replacement.

### On-ramp to the existing Hosts refresh

The optional shadow comparison runs from the real feed-refresh path after the
current Awk/sort succeeds. The legacy result remains the only value published.
Eight rootless end-to-end cases verify matching, mismatching, partial failure,
simulated timeout, absent or symlinked helper, opt-out, empty legacy result,
and the one-comparison-per-refresh budget. The match path invokes the actual
Rust binary on Linux. No kernel, DNS, update cadence, module packaging or
default behavior changed; neither the NDK-linked binary nor the Android
timeout/refresh path has been verified on a device.

### Cutover order

1. Finish linking and device shadow comparisons for ordinary Hosts feeds.
   Require exact bytes on real lists; keep the legacy path authoritative on
   mismatches and all failures. Measure standalone and end-to-end separately.
2. Migrate module display metadata and inventory into the read-only status
   path. Keep native implementations as fallback until missing-file,
   malformed-field and permissions fixtures agree.
3. Migrate ordinary mount planning data independently of privileged apply
   operations. Keep live mounting and boot recovery unchanged until there is
   a separate rollback and device validation plan.

### First direct replacement: Hosts normalization and sort

In this branch's opt-in Rust-first refresh, the Rust CLI owns the full
per-source transform; it is not a wrapper around Awk or sort. Linux
integration tests drive the real refresh entry point, prove the actual
Rust executable produced the published candidate while Awk normalization
was not called, and check legacy fallback on missing helper, empty or
partial output, and timeout. An initial rejection disables Rust for the
remainder of that refresh. Default boot/refresh and Android packaging
are unchanged; an NDK link and on-device acceptance remain open.

### Detailed module inventory in Rust

The standalone scanner now replaces both the aggregate and opt-in detailed
parts of the Python scanner for complete offline snapshots. It independently
scans ordinary module directories, reports which modules own the same canonical
target, and keeps the default report free of module names and paths. The
detailed collector retains only the smallest 200 printable targets and 32
owners per target, independent of directory iteration order; a byte budget
preserves the legacy report size rules. Four detailed fixture groups check
exact data/exit parity, including Unicode, invalid filename bytes, and a
30-module/15,000-file tree. Partial traversal can differ, and device status,
packaging and startup behavior are not changed by this commit.

### Offline inventory cutover

The documented inventory and benchmark now execute the Rust binary directly.
The old Python inventory is retained only under the Rust tool's tests as a
parity oracle; there is no runtime Python fallback or wrapper. The benchmark
uses the Rust-reported scan time and optionally records full CLI process time.
Old Python benchmark baselines are intentionally rejected by schema 2. This
replaces the offline tool only, not the Android controller's live module scan.

### Direct Hosts settings parser cutover

The optional Rust engine now owns the manual entry format and the exact
allow/deny format in the existing save paths. It also parses saved manual
entries when preparing the ordinary Hosts payload. Rootless end-to-end tests
compare case folding, order, deduplication, address validation, both distinct
grammars and rejection behavior with the actual previous Awk transforms.
Failure never replaces a saved rules file. Android linking/device tests and
the final priority merge remain separate work; the normal package is unchanged.
