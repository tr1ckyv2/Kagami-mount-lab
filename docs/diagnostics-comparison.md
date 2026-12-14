# Offline diagnostics: project comparison

This is a source review, not a claim about on-device compatibility or
performance. Revisions: [Kagami Mount Lab](https://github.com/tr1ckyv2/Kagami-mount-lab/tree/643f1aa),
[NoMount](https://github.com/maxsteeel/nomount/tree/6849f00a342b80338fb4398765f75f014dbcd557),
and [NoMount Suite](https://github.com/Bouteillepleine/NoMount-Suite/tree/474c82eaeca922a89e08fd809aa8a63e51c1bfb5).
“Not verified” means the reviewed source did not establish the feature.

| Capability | Kagami baseline | NoMount | NoMount Suite |
| --- | --- | --- | --- |
| Hot load / unload | Kasumi-specific live operations; not verified for the other backends | Documented live operations | Runtime tools; cross-engine behavior not verified |
| Per-module inspection | Configured module rules in module view; observed rules in a separate view | Active rule JSON; dedicated per-module inspection not verified | Per-module plan inventory in Rules |
| Target collisions | Existing runtime-oriented same-target command and WebUI | Dedicated independent collision scanner not verified | Plan inventory; a separate cross-module target scanner not verified |
| Batch processing / scan speed | No published comparable offline benchmark found | Bounded rule batching documented; not a directory speed measurement | No comparable scan benchmark verified |
| Engine version and built-in / LKM | Kasumi protocol version and LKM status exposed | Engine version exposed | Built-in and external LKM packages/status documented |
| Diagnostic JSON / health | Source-health JSON and WebUI snapshot copy; live rules JSON | Active rule JSON | Developer Tools export and combined health checks |
| Expected vs. observed | Relevant views exist separately; not a per-module reconciliation | Active rule reporting; comparison not verified | Separate plan and device checks; can report unknown state |
| RRO | No dedicated RRO implementation verified | Dedicated RRO support not verified in reviewed revision | Documented via the Suite's own engine |
| Regression / update state | Native and WebUI tests; preserves configuration on current-fork updates | Equivalent update guarantees not verified | Cargo tests and settings preservation documented |

Evidence: Kagami's [native commands](https://github.com/tr1ckyv2/Kagami-mount-lab/blob/643f1aa/src/core/command.cpp)
and [WebUI pages](https://github.com/tr1ckyv2/Kagami-mount-lab/blob/643f1aa/webui/pages.js);
NoMount's [README](https://github.com/maxsteeel/nomount/blob/6849f00a342b80338fb4398765f75f014dbcd557/README.md)
and [changelog](https://github.com/maxsteeel/nomount/blob/6849f00a342b80338fb4398765f75f014dbcd557/CHANGELOG.md);
Suite's [README](https://github.com/Bouteillepleine/NoMount-Suite/blob/474c82eaeca922a89e08fd809aa8a63e51c1bfb5/README.md),
[plan/device checks](https://github.com/Bouteillepleine/NoMount-Suite/blob/474c82eaeca922a89e08fd809aa8a63e51c1bfb5/src/check.rs#L407)
and [Rules screen](https://github.com/Bouteillepleine/NoMount-Suite/blob/474c82eaeca922a89e08fd809aa8a63e51c1bfb5/module/webroot/js/40-rules.js#L28-L64).

## What was added

A separate, read-only scanner for copied source trees and a local WebUI report
viewer. The existing runtime conflict screen and engine code are unchanged.
The new scanner checks predicted file-target overlap, not actual mounts,
winning modules, filesystem-type conflicts, or device policy. It does not
infer that an absent result on a partial scan means a clean layout. It neither
runs module scripts nor reads file contents. No upstream implementation was
copied. No changes to live loading, RRO, per-app policy, or kernel behavior
are part of this work.

## Measuring the scanner

Run `python3 scripts/benchmark-module-inventory.py` on a development host.
The harness creates a reproducible synthetic fixture, warms both scanners,
alternates run order, checks that both counts match the known fixture, and
reports median and nearest-rank p95. Fixture construction is not timed.
In one Linux x86_64 / Python 3.12.16 run on 20 modules and 15,000 files
with 75 shared targets (15 trials), the scanner's median was 11.9 ms, versus
448.6 ms for the deliberately simple `pathlib` reference; p95 was 13.5 ms
versus 562.3 ms. These are local fixture timings, not a comparison with the
native Kagami scanner, or Android runtime.
CI checks correctness rather than imposing a timing threshold.

### Optional developer budget

Record a baseline and compare the same synthetic workload on the **same**
computer, Python version, filesystem and load conditions. For example:

```sh
python3 scripts/benchmark-module-inventory.py --fresh-process > baseline.json
# Switch to the candidate checkout before running the second command.
python3 scripts/benchmark-module-inventory.py --fresh-process --baseline baseline.json \
  --max-p95-regression-percent 15
```

Run once for a small fixture (pass `--modules 3 --files-per-module 100` to
both commands), then separately with the default 15,000-file fixture.
The hot, in-process scanner and optional fresh CLI process each have
independent median/P95 readings. Fresh process includes Python startup and
JSON output; it does **not** force cold filesystem cache. Exit 1 means a
measured budget was exceeded, 2 means a mismatched/invalid baseline. The
reference scanner is a correctness/control comparison, not a budget gate.
This only measures offline inventory; native startup, mirror copying, phone
boot and WebUI responsiveness need independent measurement.
