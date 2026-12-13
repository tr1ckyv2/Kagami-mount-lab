# Kagami Mount Lab

<p align="center">
  <img src="./banner.jpg" alt="Kagami Mount Lab" width="100%">
</p>

[Telegram CI channel](https://t.me/tr1ckyscrappylab) · Download new test builds as soon as they’re published.

## Systemless Hosts with Kasumi

In **v0.1.6**, the Hosts tab brings scheduled blocklists and per-domain exceptions to Kasumi, OverlayFS and Magic Mount.

## What makes this fork different?

Kagami Mount Lab is an experimental and enhanced fork of Kagami focused on improving module compatibility, mount management, runtime diagnostics, and controller reliability.

### Improvements over the original project

- Native Payload Awareness — Recognition of non-partition-based modules.
- Vector Module Awareness — Improved classification and runtime reporting for Vector.
- External Mount Observation — Observation and verification of externally managed mounts.
- Mount Namespace Diagnostics — Improved mount namespace reporting.
- Improved Backend Classification — Separation of native, partition-based and hybrid module payloads.
- Runtime Mount Verification — Evidence-based mount status reporting.
- Standalone Controller — Independent controller, configuration and runtime state management.
- YukiSU Integration — Improved compatibility and controller isolation.
- Enhanced Logging System — Structured DEBUG, INFO, WARN and ERROR logging.
- Automatic Log Rotation — Boot-aware log rotation and persistence.
- SELinux Context Improvements — Correct controller file labeling and runtime permissions.
- Improved WebUI — Enhanced module classification, backend information and mount status reporting.
- Improved Native API — Extended module metadata and runtime information.
- Build Improvements — C++ compilation, Clang-Tidy and formatting fixes.
- Extended Regression Testing — Additional native, runtime, API and WebUI tests.

Supported Mount Backends

- OverlayFS
- Magic Mount
- Kasumi

Project Goals

- Enhanced module compatibility.
- Reliable and transparent mount status reporting.
- Improved controller stability.
- Accurate runtime diagnostics.
- Compatibility with modern Android root environments.

Kagami Mount Lab remains an experimental project under active development.

## Systemless hosts

Open **Hosts → Protocol selection** to enable systemless blocking with Kasumi, OverlayFS or Magic Mount. If Kagami detects another hosts provider, the WebUI identifies the module to remove before enabling this feature.

Use **Hosts sources** to manage HTTPS blocklists. The default refresh interval is 24 hours while hosts is enabled. A failed download retains the last valid copy of that source. Downloaded lists and changes to the whitelist or blacklist take effect at the next boot. Whitelist entries take priority when the same exact domain appears in both lists.

The Hosts tab shows when each source last downloaded successfully. Its domain count describes the last prepared hosts file. The KernelSU card also reports bootloop protection and hosts preparation status.

## Switching from Kagami

Kagami Mount Lab uses the module ID `kagami_mount_lab`. If your root manager lists an
installation with ID `kagami` (including earlier Mount Lab builds), uninstall it and
reboot before installing this ZIP. A disabled module or pending installation also
blocks setup. Back up any old settings you want to keep before switching.

Install Mount Lab and reboot again. First installation generates a fresh configuration
in `/data/adb/kagami_mount_lab`. Setup removes known standalone settings, logs,
and stale controller links after the old module is gone. Unrecognized files in
`/data/adb/kagami` are retained. Subsequent Mount Lab updates preserve its configuration.

## Controller diagnostics and isolation

The standalone controller keeps its own configuration and state in
`/data/adb/kagami_mount_lab`, independently of YukiSU's embedded controller. It no longer
installs a controller alias into YukiSU's private `ksu/bin` directory.

`daemon.log` uses DEBUG, INFO, WARN and ERROR records. Debug/verbose mode enables
query and per-rule details; mutations, backend selections and failures remain
visible without it. The first writer of each boot rotates the previous file to
`daemon.log.old`. Same-boot restarts preserve the current file.

Installation and post-fs-data prepare controller metadata as `adb_data_file`
with private runtime permissions. System/vendor/product payload trees retain
their own labels. This avoids treating Kagami's control files as system payloads
when Android init performs restorecon, without widening SELinux permissions.

Kagami is a new Android metamodule skeleton. The project keeps the old web UI lineage, but the native side is being rewritten in C++ with an opt-in Kasumi mount pipeline.

## Shared module mirror

OverlayFS and explicitly selected Kasumi modules share one non-`/data` mirror:
`/dev/kagami_mirror` by default. Its tmpfs/ext4/EROFS choice and optional
loop image are controlled through `mirror_dir`, `mirror_img`, and
`mirror_img_size_mb`. Magic Mount keeps its existing independent work tmpfs;
when every module resolves to Magic Mount, Kagami does not mount the shared
mirror at all.

The current tree intentionally contains only the project skeleton:

- `webui/`: readable Material 3 Expressive WebUI sources with offline controls.
- `tools/webui/`: pinned dependencies and WebUI build tools.
- `src/`: C++ daemon, Kasumi control plane, and hybrid mount backends.
- `third_party/lkmloader/`: standalone LKM loader submodule.
- `module/`: KernelSU/APatch metamodule packaging files.
- `CMakeLists.txt`: native binary, WebUI, and package targets.

Build locally:

```sh
git submodule update --init
cmake -S . -B build
cmake --build build --target kagamid lkmloader
```

Build the WebUI and package (requires Node.js 22 and npm):

```sh
cmake --build build --target package
```

For a browser preview or WebUI-only build:

```sh
cd tools/webui
npm ci --include=dev --no-audit --no-fund
npm run bundle
```

The bundle in `build/webui/` contains `index.html`, `config.json`, and
`icon.svg`. Page scripts, styles, icons, and dependency notices are embedded
in the HTML; the other two files preserve native WebUI host settings and
shortcut support. Package targets rebuild this output and copy it into
`webroot/`. `webui/` stays readable and does not need network access at runtime.
To package without a WebUI, configure `-DKAGAMI_PACKAGE_WEBUI=OFF` or pass
`--no-webui` to `build.sh package`.

## Kasumi LKM assets

Kagami manages Kasumi as an optional LKM. Put independently built `.ko` assets
under `module/kasumi/` before packaging, or build one directly with
`KDIR=/path/to/ddk ./build.sh lkm --kmi android15-6.6`. The local build defaults to the main branch of [`Rouyashiki/Kasumi`](https://github.com/Rouyashiki/Kasumi). CI pins the source commit and packages its revision for each KMI. The
accepted filename formats, full KMI matrix, and licensing details are in
`module/kasumi/README.md`. If no
compatible asset is installed, boot continues with the OverlayFS/Magic Mount
fallback.

Kagami first tries the normal `finit_module` path. If the kernel rejects a
module because a required symbol is no longer exported, the bundled
`lkmloader` submodule resolves undefined ELF symbols from the built-in kernel
portion of `/proc/kallsyms`, writes the patched image to a sealed memfd, and
retries through `finit_module`. The helper is an independent MIT-licensed
executable and does not depend on `ksud`; `init_module` is retained only as a
compatibility fallback when the fd-based path is unavailable. An exact
kmsg-confirmed vermagic mismatch rebuilds `.modinfo` and is retried once.

Kasumi API 18 retains ordinary mount hiding through `enable_mount_hide` and
`kagamid kasumi mount-hide off|on|normal`. The aggressive mode and its WebUI
selector are removed. Existing `mount_hide_mode` fields are ignored when
loading and removed by the next `config merge-json`; new writes to that field
are rejected. Update the controller and the Kasumi LKM together.

SELinux Guard (`enable_selinux_fix`, default false) now controls bounded
timing compensation for proc `attr/current` writes in the Kasumi SPOOF scope.
The updated LKM pads inputs that skip context parsing only after the original
write returns `EINVAL`; it no longer filters built-in context markers or
fabricates SELinux query results. Its default budget is 1000 ns (1 microsecond), capped
at 2000 ns. `kagamid kasumi selinux-fix on|off` changes the runtime switch,
and `kagamid api hooks` reports proxy availability, budget, placement, and
spin count. Enabling requires feature bit 10; an unavailable guard can remain
disabled without blocking other settings. Install the updated Kasumi LKM
to use the timing compensation.

The C++ client includes the self-contained `include/kagami/kasumi_uapi.h`
directly, synchronized from Kasumi's `src/include/kasumi_uapi.h`.
`kagamid kasumi conflicts` reads the API 18 diagnostic queue;
`kagamid kasumi ack-conflicts SEQUENCE` acknowledges only through the displayed
snapshot. Sequences are decimal strings in JSON so WebUI does not lose 64-bit
precision. WebUI requires explicit confirmation and retains the warning if ACK
fails; later conflicts remain pending. Loading Kasumi itself can be refused
before any hook is installed, in which case the load error and kernel log carry
the diagnosis because a rejected LKM cannot retain its queue.

## Rule policy bypass

API 18 uses bit 0 of `kasumi_syscall_arg.type` as `KSM_RULE_BYPASS_POLICY`:
`type = 0` preserves the existing policy, and `type = 1` explicitly opts a rule
into global visibility or hiding. API 17 and existing controllers initialize
this field to zero. The structure size and ioctl encodings do not change.
This field is a flag mask, not a directory-entry file type.

The flag applies to `ADD_RULE`, `ADD_MERGE_RULE`, and `HIDE_RULE`; other bits
are rejected with `EINVAL`. Non-rule commands require zero. Materialized merge
children inherit the parent flag. Managed user hides use the same bit in
`kasumi_user_hide_arg.flags` on UPSERT, and QUERY returns the saved flags.
Other managed-hide requests still require zero input flags. RETRY preserves
the saved flag, including across storage rebinding.

Check `KSM_FEATURE_RULE_BYPASS` (feature bit 15, name `rule_bypass`) before
requesting bypass. Kagami rejects requests when this capability is unavailable
instead of silently treating them as ordinary rules.

Bypass rules apply even to processes excluded by policy, including privileged
and storage-service observers. They still obey Kasumi enablement, teardown,
and internal control/resolution recursion guards. Ordinary sibling rules keep
their existing policy. Bypass does not change mount hiding, maps spoofing, or
other unrelated features.

Manager and Kagami WebUI expose module and individual-rule switches, initially
off. The module flag applies to every Kasumi rule owned by that module; a
single path rule uses the existing longest-prefix selection. Effective bypass
is the module flag OR the selected path-rule flag. OverlayFS and Magic Mount
do not consume this setting. WebUI reads saved flags back before applying
module bypass and path-rule edits. Enabled, mountable modules already assigned
to Kasumi this boot are refreshed immediately; other modules retain the saved
settings for the next boot. Changing the mount backend still requires a reboot.
An apply failure is reported separately from a successful save. Saved user hides
are submitted immediately and retain their existing binding-status reporting.
Hide rule options are collapsed by default; expand a row or the add dialog's
rule options to change its global switch. A global badge stays visible on
collapsed saved rows.

CLI examples (use `ksud kagami` as the prefix in YukiSU):

```sh
kagamid module set-bypass example on
kagamid module add-rule example /system/etc/example kasumi --bypass
kagamid module apply example
kagamid hide add /data/local/tmp/example --bypass
kagamid hide list --details
```

Omitting `--bypass` writes zero; `set-bypass example off` disables the module
flag. Module rules persist a boolean `bypass`. Module-wide and user-hide
overrides are stored as `"on"` entries in `module_bypass.json` and
`hide_bypass.json`; absence means off. `hide list` retains the legacy string
array, while `--details` returns `{path, bypass}` objects. `LIST_RULES` reports
the numeric flags after ADD, MERGE, and HIDE records.

CLI module edits save settings; run `module apply <id>` after completing the
edits to refresh eligible Kasumi mappings. It returns `{"applied":true}` for a
successful refresh, `{"applied":false}` when the module must wait for boot,
and a nonzero exit status on failure. It never migrates a live OverlayFS or
Magic Mount module to Kasumi.

## Credits

- **[tr1ckyv2](https://github.com/tr1ckyv2)** — Kagami Mount Lab fork maintainer.
- **[Anatdx](https://git.anatdx.com/Anatdx/kagami)** — original Kagami development.
- **[KOWX712](https://github.com/KOWX712)** and **YukiZygisk** — original WebUI lineage.
- Thanks to the Kagami, Kasumi, YukiSU, KernelSU and other upstream contributors. Original licenses and attribution are retained.

## Configuration checkpoints and release integrity

In WebUI Settings, **Configuration checkpoint** saves a manual copy of
`config.json`. Review the current and saved values of changed top-level keys before restoring. A change token
checks both files under the existing configuration lock, so a stale review
cannot overwrite a newer saved configuration. The checkpoint retains unknown
fields and original JSON bytes. It does not include module rules or runtime
state. Restore does not apply settings live; reboot to use the saved settings.
Missing, invalid or non-private checkpoint files are rejected. The current
configuration must also be valid. Saving a new checkpoint replaces the previous
one; restoration leaves the checkpoint intact.

CLI: `kagamid config checkpoint`, `kagamid config checkpoint-diff`, and
`kagamid config restore-checkpoint REVISION` (use the revision from the review).

CI now validates the release ZIP's entry names, metadata, required files,
ARM64 userspace executable headers, and CRC integrity before artifact upload.
This is a structural integrity check, **not** proof of kernel ABI compatibility,
signature validity, or safe behavior on any particular device. No additional
kernel hooks, LKM loaders, or automatic kernel operations are introduced.

### Offline source health checks

Run `python3 scripts/source-health.py` from a source checkout to export a JSON
report of required files, module identity and release version consistency.
Missing submodule contents are reported as unmeasured, not as a successful
Android build. This command does not execute Android services or load kernel
modules. Run `python3 tests/source_health_test.py` for regression coverage.

### Offline module overlap reports

Point the inventory at a copy of a module source tree (one directory per
module). Reports are read-only and counts-only by default:

```sh
python3 scripts/module-inventory.py ./copied-modules > inventory.json
python3 scripts/module-inventory.py ./copied-modules --include-paths > inventory-local.json
```

**Status → Offline reports** opens inventory or source-health JSON locally in
WebUI. Detailed conflict paths are hidden until requested. **Copy redacted
JSON** exports a summary without module names or paths. A detailed report may
contain sensitive filenames; do not share it without reviewing it first.

The scanner skips symbolic links and compares regular files under
`system`, `vendor`, `product`, `system_ext` and `odm`. It treats
`system/<partition>/...` and the corresponding top-level partition
layout as equivalent. This is a conventional-layout estimate, not a live
mount or rule result. If a read fails or the entry limit is reached, the report
is marked incomplete and the command exits with status 2. With
`--fail-on-conflict`, complete reports with overlaps exit with status 1.

To compare before and after, open the earlier report first, then load the
newer report of the same type under **Second report**. Complete inventory
reports with all conflict details show new and resolved targets as well as
changes in the modules sharing a target. Redacted/truncated reports produce
count differences only. Incomplete scans show both totals but no inferred
changes. The comparison can be copied as a redacted JSON summary.

See the [feature comparison and benchmark](docs/diagnostics-comparison.md).

### RRO manifest preflight (offline)

Use a UTF-8 decoded Android manifest, not an APK or compiled binary manifest.
For an APK you control, the Android SDK's
[`apkanalyzer manifest print`](https://developer.android.com/tools/apkanalyzer)
can produce decoded XML. The preflight neither executes nor installs anything.

```sh
python3 scripts/rro-preflight.py ./AndroidManifest.xml > rro-report.json
python3 scripts/rro-preflight.py ./AndroidManifest.xml --observed ./overlay-list.txt --expect enabled > rro-report.json
```

The optional observation is a saved, unedited, read-only Android Overlay
Manager listing for the same device and Android user you are evaluating.
See [Android's overlay-list documentation](https://source.android.com/docs/core/runtime/rro-troubleshoot#step-1-list-the-rros).
If the exact package and target are not listed, there is no positive evidence
of the requested state in that snapshot; the report does not infer absence.
A matching enabled state is not proof that an individual resource changed.
A valid declaration is not a device compatibility, code-content, signature,
or overlay policy check. Use **Status → Offline reports** to preview the
report; package names are left out unless explicitly requested on the CLI,
and are not included in the WebUI summary. Kagami's package-building rules
and Android overlay installation/activation are unchanged.

### Optional IPv4 DNS routing

In **Hosts → IPv4 DNS routing**, choose a preset or custom IPv4 addresses.
The default is **Off**. Saving changes the next boot's profile; the status
card shows the current boot separately. Select **Off** and reboot to stop
routing. Android Private DNS is not turned off to enable this feature; if it
is on or its state cannot be confirmed, no new DNS rules are added.

The router only handles this phone's own plaintext IPv4 DNS traffic. It does
not configure IPv6, intercept tethered clients, or override app-encrypted
DNS. If Android settings are not ready at boot, the helper waits in the
background and shows a pending state. A status of installed rules does not
prove every app uses the selected resolver. Kagami does not start a DNS query
logger for this feature. When troubleshooting boot, a short setup log is
available under the current boot's `run/dns.<boot-id>/retry.log` in Kagami's
data directory.
