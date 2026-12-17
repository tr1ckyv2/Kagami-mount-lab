Kagami Mount Lab v0.2.0 — Combined Changelog

Full Kagami release range: 26c84f0 → a527bc5 · 185 commits, 199 files, +23,019 / −1,783 lines
Kasumi Next upstream review: 77d92f8 → 411bb13 · 40 commits.

Kasumi Next integration and policy

- Moved Kagami from Kasumi API 19 to Kasumi Next API 20. Feature availability is reported at runtime, and supported controls are driven by saved configuration.
- Added persistent policy profiles, WebUI rule editing, per-UID policy diagnostics, and rollback for partially applied presets. Device identity settings were separated from broader policy switches.
- Upstream kernel changes covered tmpfs entry lifecycle, on-demand probe registration, per-UID policy APIs, and Tr1Hook defaults.

Mounting, storage, and recovery

- Added OverlayFS writable-layer checks, file and directory conflict previews, and a comparison of configured mount modes with observed results.
- Magic Mount now unwinds failed operations in reverse order. OverlayFS stops if that cleanup is incomplete, and concurrent changes no longer silently overwrite the saved backend.
- Improved storage allocation checks, configuration checkpoint durability, and successful-boot history. A watcher timeout no longer clears failed boot attempts.

Hosts and DNS

- Published feed updates as coherent snapshots, improved cache reuse, and added per-source failure reasons and individual retries.
- Separated last check, last successful refresh, and last content change. Added local backup previews before import and a read-only explanation of the prepared Hosts policy.
- Streamed cached Hosts data during payload assembly. Uninstall restores DNS settings and preserves manually created checkpoints.

Diagnostics and WebUI

- Added kernel health, controller/API compatibility, boot reports, mount-stage timings, offline KMI comparisons, and redacted support exports. Diagnostic logging is opt-in.
- Redesigned mobile settings and swipe navigation, added the original Dusk Basin theme, and persisted motion and performance preferences. Editors no longer open the keyboard automatically.
- Reduced redundant rendering and stale reads, loaded route dependencies on demand, reused unchanged module rows, and limited log-search work.

Tooling and packaging

- Added standalone Rust tools for offline Hosts normalization and mount-table auditing. The larger Rust migration merged into main after v0.2.0.
- Expanded Linux, browser, rollback, and packaging checks. The release ZIP includes license texts and eight Android KMI variants.

Original GitHub release notes (https://github.com/tr1ckyv2/Kagami-mount-lab/releases/tag/v0.2.0) remain unchanged.
