# Hosts feed normalization in Rust

This is the first migrated Hosts processing stage, run separately for parity
checks. It converts a **saved** text feed to ordinary Hosts rows and performs
no downloads, root operations, DNS changes, or mounts. It is not yet called
by the Android module. The shipped Awk normalizer is unchanged.

The Rust path supports bare domains, the existing four sink IPs, exact-owner
RPZ `CNAME .` rows, whitespace-delimited comments and CRLF. Output order and
duplicates match the existing transform. Sorting, cache publication and
scheduled refresh still belong to the existing pipeline. Rust 1.65+ is
declared; this pass used 1.85.1.

```sh
cargo test --offline --manifest-path tools/hosts-normalize/Cargo.toml
cargo build --offline --release --manifest-path tools/hosts-normalize/Cargo.toml
python3 tools/hosts-normalize/compare.py \
  tools/hosts-normalize/target/release/kagami-hosts-normalize
```

The comparison executes only the current Awk normalization function, not the
rest of the module script. It compares output bytes and exit status. Use
`--snapshot /path/to/saved/hosts` to add one local feed; only counts, sizes and
timings are printed. The Rust CLI limits input to 32 MiB, lines to 256 KiB
(including the newline) and output to 64 MiB. It deliberately rejects
ambiguous control bytes. Exit 42 means the input yielded no domains; exit 2
means an error. An error can leave partial stdout, which must be discarded.

## Host results

Linux x86-64, Rust 1.85.1 release binary and system Awk, nine alternating
runs. Timing includes startup and pipe I/O, but not download or sort:

| Input | Output | Awk p50 | Rust p50 |
| --- | ---: | ---: | ---: |
| 150,000 generated mixed rows | 112,608 rows | 228.7 ms | 35.5 ms |
| [StevenBlack Hosts snapshot](https://github.com/StevenBlack/hosts) | 90,754 rows | 139.8 ms | 26.1 ms |

The saved list was 2,739,162 bytes, SHA-256
`72e830823b948cc113c1d76fbc88f20c64319e9c0573cd0d9267f38aa365fa27`.
Both outputs matched byte-for-byte. Tests, Clippy and
`cargo check --target aarch64-linux-android` passed. The Android target check
does not link or run an Android binary.

Before any on-device rollout, compare against the device's actual Awk with
saved copies of its configured lists. Then measure the normalizer and
normalizer-plus-sort, check linked binary size and peak memory, and keep Awk
as an independent fallback. A parser error must never replace the active
cache. Do not change mount, DNS, refresh cadence, or boot behavior as part of
this migration.

## Offline normalize + sort

On the Rust migration branch, the optional `--sorted` mode emits bytewise
sorted, unique Hosts rows. It bounds normalized text to 8 MiB and the sort
index to 400,000 rows, independently of the streaming mode's input limits.
It emits nothing for a parse or budget error. A write error can still leave
an incomplete output; discard it. There is no automatic fallback or Android
wiring in this standalone mode.

Pass `--sorted` to `compare.py` to compare this mode against the real Awk
normalizer followed by `LC_ALL=C sort -u`. This host comparison times the
two processes through pipes (not the actual on-device temporary-file
pipeline). Six Rust tests, Clippy and the Android arm64 target check passed.

## Offline streaming merge

`--merge-sorted` accepts 1–32 stable, already-normalized regular snapshot
files and emits unique rows in byte order. Each source must have
newline-terminated canonical rows in nondecreasing order. The merge rejects
out-of-order rows, oversized rows, noncanonical domains and input beyond
128 MiB total; the output cap is 64 MiB. Empty sources are allowed and an
empty merge succeeds, like `sort -m -u`. On any error, discard **all**
stdout; this streaming mode can emit some rows before discovering an error.
It never stages, rewrites or publishes a live Hosts cache.

```sh
python3 tools/hosts-normalize/compare-merge.py \
  tools/hosts-normalize/target/release/kagami-hosts-normalize
```

The comparison uses the `LC_ALL=C sort -m -u` fast path and synthetic saved
inputs, not a feed refresh, Android run or module startup.

## Standalone Android ARM64 build

On a machine with the Rust ARM64 Android target installed and a working
[Android NDK](https://developer.android.com/ndk/guides/other_build_systems),
build only this CLI (not the Kagami module):

```sh
python3 tools/hosts-normalize/build-android.py \
  --ndk "$ANDROID_NDK" --output /tmp/kagami-hosts-normalize-arm64
```

The helper uses the NDK linker at Android API 26 (the module's native
API floor) and runs Cargo offline with the lockfile. It checks the
resulting ELF is ARM64 PIE with the Android loader before writing the
new output file. It never replaces an existing output. The regression
suite checks the helper's failure and publication paths with controlled
Cargo and real ELF inspection; that is not an NDK build or a device run.

The executable reads a saved snapshot on standard input and writes only
to standard output. For first device measurements, use saved feed copies
and temporary files rather than the active module's cache. Compare exact
bytes and exit status against the device's Awk/sort, and discard the entire
candidate output on an error. The module does not invoke this executable.

## Build a complete offline Hosts candidate

On Linux, macOS, or Android, combine one to eight saved feeds in one process:

```sh
kagami-hosts-normalize --stage-sorted ./combined.hosts ./feed-a.txt ./feed-b.txt
```

Use stable local regular files and a trusted destination directory. The
command normalizes, sorts and deduplicates each source, then merges duplicates
across sources. It stages privately in the destination filesystem and creates
a new, owner-only output only when every phase succeeds. It cannot replace
an existing file, even if another writer gets there first. A failure exits 2;
if all feeds yield no usable domains, it exits 42. Neither case publishes a
destination. Total raw input is capped at 64 MiB; the existing per-source
sort limits still apply. Interrupted work may leave a private temporary
directory. This mode is for offline candidates, not a crash-durable live
cache installer: no mounts, refresh, DNS, or device state are changed.

`test_stage.py <release-binary>` checks the complete output against the
current Awk transform plus C-locale sort, and exercises failure paths.

## Compare against a real refresh without changing its result

On the Rust migration branch, the optional process environment variable
`KAGAMI_HOSTS_RUST_SHADOW=1` lets a test deployment compare the first
successfully normalized fresh response of a refresh or retry. A compatible
helper has to be supplied separately as `bin/kagami-hosts-normalize` relative
to the module script. Nothing is bundled or enabled by default.

The shell path still creates and publishes the canonical cache. Rust receives
the same saved bytes and writes only a temporary comparison file. The
comparison is time- and size-limited, runs at most once per invocation, and
reports only `match`, `mismatch`, `failed`, or `unavailable` to stderr. It
does not print paths, source addresses, or contents. Even a successful
comparison never publishes the Rust output. This mode is for parity testing,
not benchmarking time savings or enabling the new backend.

## Use Rust as the first-choice feed processor on the migration branch

A test deployment can select `KAGAMI_HOSTS_ENGINE=rust` for a refresh or
retry and supply the matching Android CLI in the module's `bin` directory.
The versioned `--feed-sort-v1` entry point performs the actual normalize
and sort stage in Rust. On successful nonempty output, Awk and sort are
not run for that source. Downloader, publication, timestamps, and cache
validation retain their existing ownership.

If the tool is absent, rejects the snapshot, times out, or returns no usable
output, the partial candidate is discarded and the existing transform
runs. No more Rust attempts are made in that refresh. The default remains
legacy, and the optional comparison mode is ignored while Rust-first is
selected. Neither an Android-linked helper nor the new path is enabled by
the normal package. Set the engine back to legacy to bypass it entirely.

### Rust-first manual Hosts rules

The same branch-only engine choice, `KAGAMI_HOSTS_ENGINE=rust`, routes
manual Hosts entries and exact allow/deny lists through Rust when the module's
test helper and timeout command are available. The parser retains insertion
order, removes duplicate rows, and keeps the existing distinct input
grammars: manual entries may map a domain to IPv4/loopback, while allow and
deny require one exact domain per line.

It validates the whole input before writing rows. If the helper is absent,
the legacy parser is selected before reading input. If a selected helper
fails or rejects a list, the existing saved settings remain unchanged. This
does not change DNS, precedence between rules, payload publication or mount
handling. The Android helper is not included or enabled by default.

When the experimental engine is selected, the existing `hosts.sh prepare`
also uses the Rust reducer for the next-boot Hosts file. It reads the same
private allow, deny, manual and cached source snapshots as the legacy reducer.
An allow rule wins over a deny rule, and manual mappings win over feed rows.
Deny rows use saved order rather than AWK hash iteration order. The block
counter still counts distinct blocked names. The reducer streams feed input
with a 128 MiB byte budget and a 1,000,000 distinct blocked-name cap; a reducer
or feed read failure leaves the last payload untouched and does not mark the
new preparation ready. The experiment requires a matching helper binary.
The default engine, boot hook, mount calls, DNS and packaging are unchanged.

With the same opt-in engine and a matching binary, `hosts.sh inspect-domain`
and `inspect-domain-why` use Rust for read-only lookup. Their existing
boot/evidence checks and output formats are preserved; source evidence is
rechecked before returning the reason. The Rust path rejects malformed or
oversized evidence without printing a partial answer. It does not query DNS
or inspect or modify live mounts.
On Linux, the lookup and manual-rule parity fixtures use the real shell entry points,
local synthetic files and no Python, DNS, or Android device:

```sh
cargo test --offline --manifest-path tools/hosts-normalize/Cargo.toml --test lookup
cargo test --offline --manifest-path tools/hosts-normalize/Cargo.toml --test manual_rules
cargo test --offline --manifest-path tools/hosts-normalize/Cargo.toml --test stage
```
The staging fixture runs the standalone CLI against synthetic feeds and tests
output ordering, input limits and conflicting writers.

When all captured feed snapshots are marked sorted, experimental
`hosts.sh prepare` merges and deduplicates them in the same Rust process that
applies the allow/deny/manual rules. The merged feed is not staged in a
separate file or piped through a second reducer. Canonical feed names are
counted as they stream, without storing every name in the policy hash set.
Old unmarked snapshots still use the established sort fallback. Malformed
sorted feeds, timeouts and processing-budget errors cannot publish partial
results; the module's default engine and packaging are unchanged.

Rootless Linux benchmark of the real preparation entry point, with four
synthetic sorted feeds (800,000 rows and 320,000 distinct feed domains):
five measured runs per engine after one warmup yielded **399.7 ms** legacy
median versus **151.7 ms** fused Rust median, with identical payload SHA-256
and block counts. These are host fixture timings, not Android boot timings.
Run the Python-free Linux fixture from the repository root:

```sh
cargo test --offline --release --manifest-path tools/hosts-normalize/Cargo.toml --test manual_rules fused_prepare_benchmark -- --ignored --nocapture
```
The fixture uses local synthetic feeds, checks exact payload bytes and counts,
and does not perform mounts or network requests.

## Rust cache generation publication (roadmap #1)

The optional module-relative `bin/kagami-hosts-generation` executable manages
cache generation publication when `KAGAMI_HOSTS_ENGINE=rust` is selected.
Downloads and the existing refresh/snapshot locks remain unchanged. Staging
syncs immutable source files and the candidate pointer before acquiring the
snapshot lock. Publishing atomically replaces the existing `current` pointer
and syncs its directory. Cleanup revalidates and syncs the retained pointer
before removing stale, recognized flat cache generations. It leaves unrelated
or unexpected directory structures alone.

The shell disarms its candidate cleanup before publication. If the publishing
helper is interrupted after the rename, it cannot delete the active directory
or prematurely clean the previous generation. If the helper is absent,
the legacy publication path is unchanged.

```sh
cargo test --locked --offline --manifest-path tools/hosts-normalize/Cargo.toml --test generation
```

The fixtures run the real refresh and snapshot reader against local synthetic
feeds, including reader contention, invalid evidence and injected interruptions
on each side of the commit. They do not simulate physical power loss or verify
Android storage behavior. The Rust generation helper is not packaged by default.

When the opt-in Rust engine is present, the existing Hosts source settings save
also uses Rust for HTTPS URL validation and stable deduplication (roadmap #2).
The validator reads at most 40 KiB, validates the full list before emitting any
rows, and never resolves or fetches a URL. Rejected settings preserve the old
list. The default and missing-helper behavior still use the old shell path.

### Experimental HTTP cache decisions

With the Rust Hosts engine selected and the module-relative helper available,
`--http-cache-v1` parses final-response validators, classifies conditional
responses and maps curl errors. It never downloads or modifies DNS. The
refresh script still performs transport and the cache identity check: a 304
requires the same cached payload, and a redirect is followed only after
discarding the conditional request header. The Rust parser ignores oversized
header dumps (over 128 KiB) rather than caching a partial validator. The
legacy engine remains the default. Run the offline integration fixture with:

```sh
cargo build --locked --manifest-path tools/hosts-normalize/Cargo.toml
sh tools/hosts-normalize/test_http_cache.sh tools/hosts-normalize/target/debug
```

### Source health records

In the Rust engine, the generation helper writes each source's last-check,
last-success and outcome records into the unpublished generation. A 304
advances the success and check times without changing the payload's
modification time; a failure advances only the check time and preserves the
previous successful payload. The existing snapshot lock and generation
commit also cover these records. Health v1/v2/v3 and the plain status line
keep their existing format. The standalone integration fixture above checks
the Rust and legacy health views against the same cache.

### Experimental scheduled worker

The opt-in Rust engine uses the Rust scheduler for the existing Hosts worker
entry point. A nonblocking worker lock prevents duplicate pollers; scheduled
and manual refreshes still use the same separate publication lock. The worker
preserves the configured interval and five-minute poll. After a failed refresh
that actually recorded a new attempt, it may retry once after five minutes.
An intervening refresh cancels that retry. Busy is not a download failure.
The current settings and disable/remove markers still govern the worker.
Transport and the default legacy worker are unchanged.

```sh
sh tools/hosts-normalize/test_worker.sh tools/hosts-normalize/target/debug
```

### Old, unmarked caches

Boot/snapshot readers continue to sort old cached rows for output without
rewriting them. The Rust-engine refresh requires a fresh body for an unmarked
source and will not advance the snapshot on a partial refresh while an
active old payload is still present. A fully successful refresh can publish
canonical files and their sort markers together. All-marked caches keep
their ordinary partial-refresh behavior.

```sh
sh tools/hosts-normalize/test_legacy_migration.sh tools/hosts-normalize/target/debug
```

The Rust-engine refresh now compares the canonical source rows byte for
byte in bounded buffers. An unchanged HTTP 200 still keeps the cached
payload inode and its modification time. A changed payload still follows
the existing generation publication path. The shell compares with its
original command if the helper cannot complete, and the legacy default
is unchanged. This does not change the final boot payload assembly.

Hosts status reads the selected generation once in the Rust path and
formats the existing source rows in one bounded helper invocation. The
plain and health v1/v2/v3 output, count/interval header lines and source
order stay unchanged. Inputs outside the batch bounds retain the original
row-by-row path. Source URLs remain in the existing local status output;
this change does not add them to support summaries or logging.
