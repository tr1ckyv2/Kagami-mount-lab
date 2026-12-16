# Performance review and incremental Rust plan

Baseline: [`e11ac14` on main](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/e11ac14ef0f6780b8192f6a85b1250a5d86ed415).

## What was reviewed

The complete reachable main history at the baseline contains 383 commits; 378
are on the first-parent chain. We traversed commit metadata and paths changed
against the first parent, then read current code and selected diffs in ordinary
WebUI, Hosts, mount observation, services, and boot/recovery. This is not a line
review of every historical diff. Changes to concealment and spoofing were
excluded from the implementation review.

| Period | Commits | Main themes |
|---|---:|---|
| Before Dec 10 | 74 | Initial controller, mount backends, WebUI, packaging |
| Dec 10–12 | 79 | Fork integration, recovery, configuration, Hosts |
| Dec 13–16 | 230 | WebUI changes, bounded reads/caches, compatibility and verification |

Counts by area overlap: WebUI 188, tools 137, native source 123 (126 including
public headers), tests 94, module tree 76, CI 40. Churn is highest around the
browser suite (104 commits), WebUI page rendering (101), WebUI entry point (91),
WebUI API (72), and native command dispatcher (67). Forty-one commits touched
WebUI and native source together; 33 touched WebUI and the module tree. Those
are review priorities, not evidence of performance problems.

Do not reimplement or undo existing work: the WebUI already batches searches,
drops stale reads, keeps DOM subtrees, and limits off-screen drawing; the
Hosts pipeline already has streamed merge, HTTP revalidation, bounded downloads
and atomic cache generations. The regular OverlayFS path already borrows
mountinfo tokens and rereads fresh topology instead of sharing old results after
a mount.

## Invariants by subsystem

| Area | Reviewed boundary | Decision for this pass |
| --- | --- | --- |
| WebUI routing and accessibility | Current route gates, one-frame batching, card swipes, focus, animations and appearance reload. | Preserve behavior; improve only search candidate selection. UI blur and motion are not reported as FPS bottlenecks without an Android measurement. |
| Feature screens | Read-only capability and status labels are separate from saved controls. | Keep existing view and refresh behavior. Do not convert saved preferences into claims of kernel support or change feature semantics as a side effect of performance work. |
| Module inventory and mount backends | Native scans distinguish planned, declared and observed state. OverlayFS/Magic Mount rollback must preserve current ordering and live evidence. | No persistent mount-topology cache or boot hook reordering. Verify cleanup and conflict fixtures before any later speedup. |
| Hosts and refresh service | Scheduled worker, exact-domain validation, foreground refresh, cache generation publication. | Skip only work that cannot lead to a refresh; preserve wake cadence, validator requests and generation boundaries. |
| Daemon and module services | Sequential request dispatch and ordered write/readback. | Measure read-only request timings and queue wait before changing dispatch. Do not parallelize mutations or cache live evidence across namespaces. |
| Recovery and packaging | Startup handshake, checkpoint checks and kernel module build/package contracts. | No change to recovery thresholds, rollback, ZIP contents or build workflow. A successful host fixture does not demonstrate device boot. |

Examples of existing work retained: [on-demand WebUI routes](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/7351d82),
[incremental WebUI rendering](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/75cc36d8),
[ordinary mountinfo parsing](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/5699bc2),
[Hosts HTTP cache validation](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/8f67443),
and [bounded boot inventories](https://github.com/tr1ckyv2/Kagami-mount-lab/commit/4cc11e54).

## Changes in this pass

### WebUI search

On snapshots of at least 128 modules, an extended text query searches only the
previous text matches. Backspacing/replacing an unrelated query starts from the
full snapshot. A different sort order or replacement snapshot cannot reuse
incompatible candidates. Live mount, pending and conflict filters still apply
fresh each time. The UI, swipe animation and shell requests were not changed.

On a synthetic Node run with 1,000 module records and 960 queries per trial,
median time across 11 alternating runs was **60.12 ms before, 39.27 ms after**
(about 35% less elapsed time for this workload). The sequence used typed
prefixes, a repeat, deleting characters and unrelated text. HTML equality was
checked over the tested queries across both sort orders and representative
filters. This is rendering/selection work in Node, not a phone FPS or
end-to-end latency result.

### Scheduled Hosts worker

The worker still checks every 300 seconds and uses the same due-time calculation
and clock-rollback rule. It no longer launches helpers to read a timestamp and
wall clock when the interval is disabled or the provider is off. It also skips
reading the mode when the interval is disabled. The foreground refresh, feed
parser, cache and reload behavior are unchanged.

Rootless fixture counts per steady tick, excluding the existing sleep:

| Configuration | Before | After |
|---|---:|---:|
| Automatic refresh disabled | 4 | 1 |
| Valid interval, backend off | 4 | 2 |
| Valid interval and active backend, not due | 4 | 4 |

At an uninterrupted five-minute cadence, those disabled states avoid up to
864 or 576 utility launches per day respectively. This does not establish
battery savings on Android. Fixtures also cover due refresh, clock rollback,
missing option files and module stop markers.

## Rust boundary and next steps

The first Rust work is the opt-in, no-dependency `tools/mountinfo-audit` utility.
It reads caller-provided snapshot bytes from stdin, produces aggregate counts
only, performs no mount operations, and is not imported by the Android build or
any boot script. The C++ implementation remains authoritative. This is a small
verification tool, not a daemon or kernel port.

With Rust 1.85.1 on GNU/Linux x86-64, the five parser tests and one CLI test
passed with Cargo offline. An independent synthetic reference matched the
JSON counts and malformed-row policy. The release CLI took a median of
**23.47 ms** across 15 executions consuming 50,000 rows (3,063,684 bytes),
including process and stdin overhead. The unstripped host executable was
448,808 bytes. Clippy passed with warnings treated as errors, and
`cargo check --target aarch64-linux-android` passed. The latter does not link
an APK or module, or run on a phone. This is not a comparison against the
current C++ runtime or a measurement of the Android artifact. The remaining verification also includes
127 WebUI API tests, 18 focused browser scenarios across source/bundle and
8 Hosts fixtures.

1. **Verify the standalone tool:** run offline Cargo tests, then compare output
   and error behavior against real ordinary mount snapshots and independent
   fixtures, including escaped paths, malformed lines and bounded inputs.
2. **Measure before sharing code:** compare median and p95, high-water memory,
   startup time and Android arm64 binary size against the existing read-only
   route. If there is a benefit, add an opt-in comparison path that cannot
   write state. Do not change default behavior unless the results match.
3. **Keep privileged boundaries stable:** boot hooks, rollback, mount
   namespaces, root transport, and kernel code should not move until a specific
   safe component has documented contracts and disposable-device recovery tests.
4. **Device acceptance:** on the same Android WebView, use the same wallpaper,
   power mode and fixtures. Check vertical scroll vs. card swipes, the compact
   dock, keyboard focus and rebuild/reopen/reboot persistence. For normal mount
   services, compare cold boot, recovery markers and rollback on a test device.
   Retain a known-good build when device testing is appropriate.

Do not lengthen the lifetime of the full status metadata response: it includes
live boot results. Do not add persistent cross-request caches around mount
topology or switch the privileged daemon to concurrent dispatch without evidence
that ordering and error recovery stay correct. On-device motion and blur costs
remain open measurements.

## Follow-up: repeatable comparisons

- The log viewer reuses escaped full-log markup for one unmodified snapshot
  (at most 128 Ki UTF-16 code units), without caching empty translated output.
  It discards the cached text at the existing navigation, source and suspension
  boundaries. Search, case preservation, copy text and 100-line rendering
  groupings are unchanged. On Node 24, 600 renders alternating occasional
  filters with repeated unchanged output for one 1,000-line fixture took
  305.1 ms before and 31.6 ms after (median of 13 alternating trials, identical
  HTML for every query). This isolates one intentionally cache-friendly
  workload and is not a WebView FPS result.
- The host WebUI harness now visits all six tabs, reports p95 as well as medians,
  uses a 160-module fixture, and follows current Settings and Logs controls.
  The run exercises a local appearance toggle, not a controller mutation.
  Features frame samples are now labeled Features rather than attributed to
  whichever supported tab was previously open. The exported categories remain
  a fixed allowlist, opt-in and bounded.
- The [Rust comparison runner](../tools/mountinfo-audit/README.md#compare-with-the-existing-c-display-parser)
  calls the actual C++ display parser through an isolated host adapter. Both
  tools counted the same 54 mounts from one 6,630-byte live Linux namespace
  captured to a file (5 overlay, 36 tmpfs, 13 other). Over 31 alternating
  runs, the whole C++ host process showed 4.20 ms p50 / 7.78 ms p95, and the
  Rust process showed 1.73 ms p50 / 4.52 ms p95. Identical reported RSS
  high-water marks (11.5 MiB) do not establish equivalent parser memory use.
  Empty-input overhead is substantial, so this is not a parser-only comparison.
  Escaped and unterminated valid rows matched as well; intentionally incomplete
  rows still demonstrate different error policy. The raw snapshot is not saved
  in this repository.
- An Android comparison still needs the same device, WebView version, refresh
  rate, thermal conditions and wallpaper. After reconnecting, keep the same
  content and repeat the same Status → Modules → Features → Hosts → Settings
  touch sequence with blur on and again in Performance mode, repeating vertical
  scroll, card swipe, and search-clear. Use the opt-in diagnostic export for
  slow-frame attribution and compare traces before drawing conclusions about
  motion/blur. Distinguish this from native read latency: a shell/process
  benchmark alone cannot isolate the daemon queue or Android scheduler. There
  has been no on-device WebView, rollback, arm64 link/size or warm daemon result
  in this pass. The existing runtime and package remain on C++.
