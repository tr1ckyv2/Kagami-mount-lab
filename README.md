# Kagami Mount Lab

<p align="center">
  <img src="./banner.jpg" alt="Kagami Mount Lab" width="100%">
</p>

Kagami Mount Lab is an Android metamodule for per-module mounting with **Kasumi**, **OverlayFS**, and **Magic Mount**. It adds systemless Hosts, an offline WebUI, and boot and mount diagnostics to the original Kagami project.

[GitHub Releases](https://github.com/tr1ckyv2/Kagami-mount-lab/releases) · [Telegram CI builds](https://t.me/tr1ckyscrappylab) · [Discussion group](https://t.me/tr1ckyscrappyworks) · [Build status](https://github.com/tr1ckyv2/Kagami-mount-lab/actions)

## Downloads and installation

- **Stable builds:** Download the module ZIP from GitHub Releases. The [KernelSU update feed](./update.json) lists the stable release offered to compatible managers.
- **Test builds:** Download the module ZIP from the Telegram CI channel or a successful `main` run on GitHub Actions. CI uploads do not automatically become KernelSU updates. The CI package targets **ARM64**.

Install the ZIP through your metamodule-capable manager, reboot, and open Kagami's WebUI. If your manager still lists the original module ID `kagami`, including a disabled or pending installation, back up your settings, uninstall the old module, and reboot **before** installing Kagami Mount Lab. The current module ID is `kagami_mount_lab`; normal updates under this ID preserve its configuration.

## What’s new in v0.1.9 — Crystal Glass

- **Crystal Glass WebUI:** Night Sky brings translucent cards and a floating navigation dock. Pick a local photo or download a wallpaper from the gallery; the selected image stays available offline. The background stays fixed during edge scrolling, and Performance Mode disables backdrop blur without changing the layout.
- **Faster navigation and nine languages:** Fewer redundant redraws during tab switches, scrolling, and dialog dismissal. The offline WebUI loads and caches only the selected language.
- **Android QA workspaces (experimental):** Register and launch an existing APK in a separate Android user from Settings or the CLI. Android isolates app data without touching the owner’s private storage. Kasumi can publish a built-in, read-only sample file on the next boot. [Setup and limitations](./docs/android-qa-workspaces.md).
- **Opt-in diagnostics:** Logging is off by default. Enable it to export Kagami and Kasumi status plus WebUI interaction and slow-frame timings as a TXT file in Downloads. Bootloop protection works independently of diagnostic logging.
- **Hosts and recovery:** The automatic-update dialog opens without an extra status request, and compatible managers read independent Hosts status data in parallel. Uninstall cleans up Kagami DNS rules and preserves manual configuration checkpoints.
- **Stable releases and CI builds:** About checks stable and CI updates separately. Stable links open GitHub Releases, while CI links open the Telegram channel through Android.

[Full release notes](./release-notes/v0.1.9.md)

## Hosts and DNS

Open **Hosts → Protocol selection** to choose a backend. If a conflicting Hosts provider is detected, the WebUI identifies the module to remove before enabling Kagami's Hosts feature.

- **Hosts sources:** The defaults include AdAway, r-a-y AdGuard DNS, StevenBlack, HaGeZi Multi PRO, and **HaGeZi TIF Mini**. Custom source lists are preserved. The refresh interval defaults to 24 hours while Hosts is enabled. Unchanged feeds can be reused without downloading again; failed updates keep the last valid copy.
- **Check domain:** Looks up an exact match in this boot's prepared Hosts file without sending a DNS query. The result does not establish what an individual app sees.
- **Live hosts:** Loads or unloads a list already prepared with Kasumi for this boot. Backend changes and applying newly prepared lists still require a reboot. OverlayFS does not offer the same live toggle. An exact allowlist entry takes precedence over a blocklist entry.
- **IPv4 DNS routing:** Off by default. Presets or custom IPv4 addresses apply after reboot. It only covers this device's plaintext IPv4 DNS, not IPv6, hotspot clients, or app-managed encrypted DNS. Android Private DNS is left unchanged; if it is on or cannot be read reliably, Kagami does not install new routing rules.

## Diagnostics and recovery

- **Status → Mount details:** Distinguishes conventional mount-table entries from Kasumi path mappings. A count of zero conventional mounts can be normal when Kasumi is handling the paths. See [reading mount diagnostics](./docs/mount-diagnostics.md).
- **Settings → Diagnose → Get full log:** Saves a timestamped TXT under Downloads with boot, kernel module, mount, Hosts, and DNS status, plus grouped daemon events. It excludes raw system logs, application names, and DNS queries. The screen shows the last export result and filename.
- **Status → Offline reports:** Opens source-health, module inventory, and RRO preflight JSON locally. Compare two inventories to find new or resolved file-target overlaps. A partial scan cannot establish definitive target changes. RRO preflight does not install or activate an Android overlay.
- **Settings → Configuration checkpoint:** Saves and compares a copy of `config.json`. Restoring a checkpoint does not change live mounts; reboot to use the restored settings. Module rules and runtime state are not part of the checkpoint.

The controller stores configuration and logs in `/data/adb/kagami_mount_lab`, separate from YukiSU's embedded controller. The previous boot's daemon log is retained as `daemon.log.old`.

Uninstalling and rebooting removes cached lists, staged APKs and runtime data. A manual `config.json.checkpoint` survives removal. After reinstalling, use **Review and restore** to apply it. Exported files and manager-owned WebView storage are separate. Cleanup stops if a nested mount or a failed legacy DNS restore makes deletion unsafe.

## Kasumi compatibility

The 0.1.9 controller expects **Kasumi API 19**. Use a current module package and a Kasumi asset compatible with your device's kernel module interface (KMI). See [supported KMI targets and packaged asset details](./module/kasumi/README.md). Kasumi is optional; OverlayFS and Magic Mount are available where supported.

If a feature is shown as unavailable for this boot, its saved switch does not mean the feature is active. Use the Status and Kasumi screens to check what the running backend actually reports.

### Shared module mirror

OverlayFS and applicable Kasumi modules use a shared mirror, normally `/dev/kagami_mirror`. Magic Mount uses its own work filesystem. If every module uses Magic Mount, the shared mirror is not mounted.

## Android QA workspaces

[Create isolated Android test users and stage public Kasumi fixture presets](docs/android-qa-workspaces.md).

## Build from source

Native packaging requires **CMake 3.22+**, **Ninja**, and **Android NDK r30 (`30.0.16248370`)**. The WebUI bundle also needs **Node.js 22** and npm. Use the build script to configure CMake with the Android toolchain; a plain host CMake configuration is not supported.

```sh
git submodule update --init --recursive
export ANDROID_NDK="/path/to/Android/Sdk/ndk/30.0.16248370"
./build.sh package
```

The ZIP is written to `build/arm64-v8a/out/`. Use `./build.sh package --no-webui` to omit the WebUI, or `./build.sh webui` to build just the offline bundle into `build/webui/`.

The CI package checks validate ZIP structure, required files, metadata, and ARM64 executable headers. They do not establish kernel compatibility or successful operation on every device.

### Developer reports

```sh
python3 scripts/source-health.py
python3 scripts/module-inventory.py ./copied-modules > inventory.json
python3 scripts/rro-preflight.py ./AndroidManifest.xml > rro-report.json
```

The inventory scanner checks copied module trees for predicted target overlaps, not live mounts. RRO preflight expects a decoded XML manifest, not an APK. See the [offline diagnostics comparison and benchmark](./docs/diagnostics-comparison.md).

## Credits

- [tr1ckyv2](https://github.com/tr1ckyv2), Kagami Mount Lab maintainer
- [Anatdx](https://git.anatdx.com/Anatdx/kagami) and [Kagami upstream](https://github.com/Rouyashiki/Kagami), original development
- [KOWX712](https://github.com/KOWX712) and YukiZygisk, original WebUI work
- Kasumi, YukiSU, KernelSU, and their contributors

[License](./LICENSE)

## Theme credit

The Night Sky Glass interface was inspired by [LyraVoid/FinaSU](https://github.com/LyraVoid/FinaSU).
