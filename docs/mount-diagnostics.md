# Reading mount diagnostics

`kagamid api system` separates **live state** from **the current boot's mount
operation**. Both are reported without running mount, unmount, Hosts or DNS actions.

- `mountStats.total_mounts` counts matching mount-table entries visible to the
  controller. `files_mounted`, `dirs_mounted` and `unclassified_mounts` split those
  entries by observed target type. An inaccessible, missing or non-regular
  target is unclassified, not silently counted as a file or directory. Directory
  mounts are counted once, not once per file inside them. `tmpfs_mounts` and
  `overlayfs_mounts` are subsets by live filesystem type.
- `mountStats.kasumi_mapped_paths` counts distinct active add/merge target paths
  separately. For instance, 0 kernel mounts and 8 mapped paths is a valid
  result. A missing reading is `null`, not zero.
- `bootMount.mount_stage_result` is the current mount command's exit status
  (`"0"` is success), `"running"`, or empty if the current boot has no record.
  `bootMount.backends` contains current-boot results for Magic Mount, OverlayFS
  and Kasumi Next: `ok`, `failed`, `skipped`, or `null` if not recorded. A preparation
  or namespace failure before a backend starts can leave it unrecorded even
  though the overall mount command failed.
- `bootMount.failed_backends` counts recorded backend failures, not failed
  individual syscalls; check `observed_backends` (out of 3, including skips)
  for completeness. The old constant `failed_mounts` and derived
  `success_rate` are no longer emitted. `successful_mounts` remains a legacy
  alias for the live mount count.
- A successful Magic Mount result also records actual newly created module
  symlinks in that boot operation. It does not count pre-existing symlinks or
  links copied from the base filesystem. An old or failed run is not a count of
  zero. The boot results do not change when Hosts is loaded or unloaded.

The Status page shows the same live counts and the independent backend results.
An update needs a fresh boot to capture results the previous version did not
record.

With diagnostic logging enabled, the current boot’s mount phase is available in the
copied boot report and the full diagnostic export. It distinguishes APK
preparation, Hosts preparation, and the mount command. It is the last observed
checkpoint, not proof of what caused a boot failure. No phase is captured or
exposed while diagnostic logging is disabled. This does not change bootloop
counting, reset behavior, or recovery decisions.

## Review a module mode change

Open **Modules → [module] → Mounting mode**. Before saving, the dialog shows
the saved and draft modes, the current module evidence (if known), the latest
recorded Kasumi Next boot result across modules, and potential target conflicts
involving this module. Checking or dismissing the preview does not write
configuration, apply rules, or mount files. Saving the mode still uses the
existing next-boot flow.

The target preview reuses the ordinary conflict scan. It lists current
candidate declarations, not every target in the module, and does not simulate
the draft backend or predict a winning module. A failed or timed-out scan is
not displayed as clean. The list is capped with a visible omitted count.

Use **Open an offline Kasumi Next boot report** in the same dialog to load an
optional report from Kasumi Next's `tools/mount_preview/boot_result.py`. The
preview filters entries to the current module, bounds display and file size,
and does not upload, persist, or validate the file against the current device.
The imported evidence and built-in boot status are independent.

## Kernel compatibility in the WebUI

Open **Kasumi Next → Kernel Compatibility → View details**. The same rules classify
controller status in **Mount Outcomes**. An installed module is not proof that
the controller can reach its API. Two verified matching API versions indicate
protocol compatibility; this does not guarantee that every feature will work.
If the native response omits the Android release, the field stays unknown.
The device section of the existing full report still records the Android release.

The view uses existing system/module observations and reuses recent results
on entry. An explicit refresh requests a new observation. A failed read
marks retained evidence stale; the last successful time remains historical.
The reported response time measures WebUI reads, including bridge overhead,
not kernel execution alone. Up to eight status transitions stay in memory
until the WebUI closes; the view starts no new background polling.

**Copy summary** copies an allowlisted snapshot. **Export diagnostics** uses
the existing opt-in Downloads flow. The added report section excludes raw
messages, package names, file paths and configuration values. A missing or
invalid WebUI snapshot is omitted, not presented as proof of a working link.
Viewing or refreshing does not write settings or change any mount behavior.

### On-demand live status

**Check live status** reads the existing controller, LKM, saved settings, Hosts
and recovery snapshots. It shows persisted values separately from the API link,
mount counts, last boot backend outcomes and current Hosts mount state. Runtime
counts are scoped to what Kagami reports, not what an arbitrary app can see.
A configured backend may have zero work to do. A loaded module does not prove
that autoload loaded it. Logging and writable-overlay preferences are marked as
unverified at runtime; no files are written to test them. The check does not
exercise concealment, spoofing or policy controls and is not run automatically.
The elapsed time includes the command queue and bridge overhead.

### Changes since a successful boot

With diagnostic logging enabled, the boot-completed hook keeps at most two
private, bounded module inventories. Status → Boot protection → Changes since
a successful boot reads the installed module IDs, version codes and lifecycle
markers on demand and shows only counts of additions, changes and removals.
This is not proof of a mount, a verification of module bytes, or attribution of
a boot problem. If there is no usable prior inventory the result is unavailable.
Disabling diagnostic logging stops new captures; it does not change modules.
