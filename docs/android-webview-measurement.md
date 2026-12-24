# Android WebView RSS and frame-jank measurement

The headless Chromium runs in
[`webui-performance-audit.md`](webui-performance-audit.md) measure browser
timing, JS heap and DOM counters. They are not Android WebView RSS or
on-device frame-jank results. This page describes the prepared device/emulator
setup and measuring steps for the same 600-module, 16-search, three-round
tab sequence inside Android WebView.

The harness and scripts are in `tools/webui/android/`. Real-device results
from a physical OnePlus CPH2653 (Android 17, WebView 161.0.8219.7) were
recorded on 2026-12-24 in `docs/webui-android-results.json`; see
[Current status](#current-status) for the numbers and their limits.

## What is measured

| Measurement | Source | Meaning |
| --- | --- | --- |
| List ready, scroll/search/tab timings, row restore | `android-runner.mjs` inside WebView using `performance.now()` | WebView-side work and rAF delivery for the same fixture as `perf.mjs` |
| Frame intervals and slow-frame share | `requestAnimationFrame` timestamps collected during the whole sequence, scroll, search and tab sections | WebView frame delivery; not GPU draw time |
| Long tasks | `PerformanceObserver` `longtask` entries when WebView supports them | Main-thread tasks over 50 ms |
| App RSS/PSS | `adb shell dumpsys meminfo <pid>` summed over the harness main process and newly started WebView renderer process(es) | Process memory in KiB, sampled before, during and after the sequence |
| HWUI frame stats | `adb shell dumpsys gfxinfo <package> [framestats]` after the sequence | Best-effort compositor evidence; WebView's Chromium compositor may not report every frame here |
| Presentation intervals | `dumpsys SurfaceFlinger --latency <layer>` for a matching app layer, when present | Best-effort actual presentation timestamps |
| Environment | `getprop`, `dumpsys webviewupdate`, display/battery/thermal/power output | Device build, WebView version, refresh rate, resolution, density and state |

RSS/PSS from `meminfo` is process memory, including app and WebView renderer
memory. It is not comparable to the Chromium JS heap numbers in
`webui-performance-results.json`. A slow frame is defined as an interval over
1.5 times the display refresh period (16.7 ms at 90 Hz, 25 ms at 60 Hz), and
the 50 ms count is also stored; raw intervals remain in the JSON so another
threshold can be computed later. `frameStats` also records the observed rAF
cadence (`observedRefreshHz`) and sets `refreshMismatch` when it differs from
the display-mode rate by more than 20%; the driver adds a warning in that case
because slow-frame percentages would overstate jank.

## Prerequisites

- Node.js 22 and a JDK with `javac`, `jar`, `keytool` and `java` on `PATH`.
- Android platform-tools (`adb`), SDK platform 35 and build-tools 35.0.0 for
  building the harness APK.
- A physical Android device or emulator with an Android WebView provider
  (for example `com.google.android.webview`). Record its WebView version.
- For an emulator, hardware acceleration is required for meaningful frame
  results. Without acceleration the emulator runs much slower than a phone;
  do not compare its absolute jank or RSS numbers to a real device.

On this Windows host the Android SDK was installed under the ignored
`build/android-sdk`: command line tools, platform-tools, platform 35,
build-tools 35.0.0 and emulator 37.3.10.0. `emulator -accel-check` reported
exit 6 (`Android Emulator hypervisor driver is not installed on this
machine`). The script does not enable Windows features or install kernel
drivers. Use one of these options with the required administrator rights:

1. Enable **Windows Hypervisor Platform** in Windows optional features and
   reboot (verify with `emulator -accel-check`).
2. Install the Android Emulator Hypervisor Driver package from the SDK
   manager (`extras;google;Android_Emulator_Hypervisor_Driver`) and run its
   installer from an elevated prompt, then verify with
   `emulator -accel-check`. Do not run this beside an active Hyper-V
   hypervisor if the installer asks you to disable it.
3. Use a physical Android device over USB debugging, which is the preferred
   source for real-device frame jank.

## Install the emulator and create an AVD (Windows)

`tools/webui/android/setup-emulator.ps1` downloads command line tools, accepts
SDK licenses, installs platform-tools, platform 35, build-tools 35.0.0 and the
emulator, then runs `emulator -accel-check`. Only when acceleration is
available (or `-IgnoreAccelCheck` is passed for a software-emulated functional
setup) does it download the API 35 Google APIs x86_64 system image and create
the AVD `kagami-webview-api35` under `build/android-avd`. It does not change
hypervisor features or install drivers.

```powershell
# Use the already downloaded SDK if present; otherwise the script downloads it.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\webui\android\setup-emulator.ps1 `
  -SdkRoot "$PWD\build\android-sdk"

$env:ANDROID_HOME = "$PWD\build\android-sdk"
$env:ANDROID_AVD_HOME = "$PWD\build\android-avd"
$env:JAVA_HOME = (Get-Command java).Source | Split-Path -Parent | Split-Path -Parent
& "$env:ANDROID_HOME\emulator\emulator.exe" -accel-check
```

Start the AVD in a separate terminal after acceleration passes:

```powershell
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd kagami-webview-api35 `
  -no-snapshot -no-boot-anim -no-audio -memory 4096 -cores 4
adb wait-for-device
adb shell 'while [ "$(getprop sys.boot_completed)" != "1" ]; do sleep 1; done'
adb devices -l
```

Use a fixed device profile while comparing runs. For example, to match the
390×844 CSS viewport used by headless Chromium at density 480 (3x):

```sh
adb shell wm size 1170x2532
adb shell wm density 480
# Restore after the run:
adb shell wm size reset
adb shell wm density reset
```

If the emulator runs with a software GPU or without KVM/WHPX/AEHD, label the
results as software-emulated only and do not present them as real-device GPU
frame timings.

## Prepare a physical device

1. Enable Developer options and USB debugging, connect USB, accept the RSA
   fingerprint prompt and check `adb devices -l` shows `device` (not
   `unauthorized` or `offline`).
2. Set the screen to stay awake, fixed brightness and a fixed refresh rate if
   the device exposes one. Disable window/transition/animator animations for
   comparable runs and restore them afterwards.
3. Charge the battery, note the battery temperature and disable battery saver
   or thermal throttling modes that would change between runs.
4. Record the WebView provider/version and build:

```sh
adb shell dumpsys webviewupdate
adb shell getprop ro.build.fingerprint
adb shell dumpsys display | grep -E "fps=|mRefreshRate|renderFrameRate" | head
```

The measure script records these values in the JSON `device` block.

## Build and install the harness

The harness is a small offline WebView Activity (`com.kagami.webui.perf`). It
serves the current `webui/` source, `tests/browser.fixture.mjs` and
`android-runner.mjs` over loopback from its packaged assets, injects the
deterministic 600-module fixture and drives one sequence. It has no outbound
network permission use beyond the Android `INTERNET` permission needed for the
loopback socket.

```sh
export PATH="/tmp/node-v22.14.0-win-x64:$PATH"        # this host's Node location
export ANDROID_HOME="$PWD/build/android-sdk"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
node tools/webui/android/build-harness.mjs
adb install -r tools/webui/android/build/kagami-webview-perf.apk
```

`build-harness.mjs` uses `aapt2`, `d8`, `zipalign`, `apksigner` and a local
debug keystore from build-tools; it needs no Gradle and no network after the
SDK is installed. The generated output is under the ignored `build/`
directories. The APK was built successfully on this host as a 485 KiB debug
APK with minSdk 26 and targetSdk 35. On Windows the builder adds assets to the
APK with `jar` so entry paths keep forward slashes; `aapt2 -A` wrote backslash
paths there, which the WebView asset server could not open.

Quick sanity checks without an Android device:

```sh
npm --prefix tools/webui run android:selftest
node tools/webui/android/measure-android.mjs --help
```

The npm command prepares fresh assets, runs the harness in headless Chromium
and checks that the simulated Android bridge sends a complete result through
the same chunk parser the device tool uses. Set `KAGAMI_BROWSER_EXECUTABLE_PATH`
to select a local Chromium executable. Real memory and frame measurements
still require an Android run.

The adb driver itself is covered by a fake-adb end-to-end test
(`npm run test:android-measure` in `tools/webui`), which checks logcat chunk
reassembly after a trial marker, meminfo parsing, WebView renderer discovery,
gfxinfo and SurfaceFlinger collection without a device.

## Run the measurement

With one online device (or pass `--serial <id>` for several):

```sh
node tools/webui/android/measure-android.mjs \
  --trials 3 --modes normal,pressure \
  --output docs/webui-android-results.json
```

What one trial does:

1. Force-stops the harness, resets its gfxinfo and takes a process snapshot.
   A unique marker written with `adb shell log` separates each trial from
   earlier records under the same tag. This preserves the device log buffers.
2. Launches `MainActivity` with `modules=600` and `pressureWaitMs=3000`.
   On start the harness reads the display's active mode, locks the Activity
   window to that mode (`preferredDisplayModeId`, `preferredRefreshRate`),
   logs a `DISPLAY mode=... refreshRate=... size=...` line to logcat and
   `events.log`, and on API 31+ calls `webView.setRequestedFrameRate` after
   the view is attached. The trial log parser turns that line into
   `displayRefreshRate`, which the driver uses as the frameStats refresh rate
   before falling back to startup metadata.
3. Samples `dumpsys meminfo` for the main process and newly appeared
   `sandboxed_process`/WebView renderer processes at about 300 ms intervals,
   rediscovering renderers during sampling (shared `webview_zygote` processes
   are excluded).
4. Waits for the harness `READY_FOR_PRESSURE` event after all 600 module rows
   are mounted and two frames settle.
5. In `pressure` mode sends `am send-trim-memory <pid> COMPLETE` and then
   `RUNNING_LOW`; the harness waits the 3 s pressure window, and the Activity
   logs `onTrimMemory` levels so delivery is visible. On Android 17 the
   `COMPLETE` level is rejected for a foreground process, so only levels that
   the device accepts are delivered. In `normal` mode no trim is sent.
6. Scrolls the list 30 steps down and up, types 16 search inputs and clears
   them, switches through Status → Kasumi → Features → Hosts → Settings →
   Modules three rounds, and restores all 600 rows.
7. Emits the JSON result in logcat chunks (`CHUNK i/n`) and an `EVENT
   complete` marker; the script reassembles it and refuses incomplete data.
   MainActivity also appends every event and the full result line to
   `/storage/emulated/0/Android/data/com.kagami.webui.perf/files/events.log`.
   The driver reads that file as a second channel because logd on some
   devices drops middle logcat lines; logcat stays as a fallback.
8. Saves raw `gfxinfo`, `framestats` and SurfaceFlinger latency files under
   `build/webui-android-raw/` (override with `--raw-dir`) and writes the
   combined JSON when `--output` is given.

Useful options: `--modules 600`, `--trials 3`, `--modes normal,pressure`,
`--pressure-wait-ms 3000`, `--sample-ms 300`, `--cooldown-ms 2000`,
`--timeout-ms 120000`, `--apk <file>` to install before measuring,
`--serial <id>` and `--package com.kagami.webui.perf`.

The output contains `device`, per-trial `harnessResult` (including raw frame
intervals), `memory` (peak/final RSS/PSS in KiB, `sampleCount` and `samples`), `frameStats`
(overall and section percentiles and slow-frame counts), `gfxinfo`,
`surfaceFlinger`, `trims`, `warnings` and a per-mode `summary` with min,
median and max. Trials with a harness error stay in the report and are excluded
from the summary. The command exits with code 1 for these failures and code 2
for configuration problems such as a missing device. RSS stays null when
meminfo has no labeled RSS value or RSS column. If the active refresh rate
is unknown, `device.display.refreshRateHz` stays null and the slow-frame
calculation uses the 60 Hz fallback.

## Read and compare the results

- Check `device.webview.version`, build fingerprint, display refresh rate,
  `wm size` and density. Only compare trials with the same values.
- Check `rowsAfterRestore === 600`, `culling.top.moduleRows === 600` and no
  `harnessResult.error`. A trial with missing rows or an error is invalid.
- Report RSS/PSS in MiB (KiB ÷ 1024) and state that values are sums over the
  app and WebView renderer processes. Compare peak and after-work values, not
  only the first sample.
- Report frame p50/p95/p99/max and the slow-frame share from `frameStats`. Check
  `surfaceFlinger.available` and `gfxinfo.available` before quoting those
  numbers; if the raw files are empty or the layer was not matched, say so.
  Check `frameStats.refreshMismatch` and warnings: if the observed rAF cadence
  is far below the display-mode rate, quote the raw intervals instead of
  `slowFramePercent`.
- In `pressure` mode require a `TRIM` log line and `trims` in the JSON; if the
  script warns that trim was not observed, do not call it a low-memory result.
- Keep the Android results separate from `docs/webui-performance-results.json`
  and the CI budget gate. Do not put emulator software-rendering numbers next
  to headless Chromium numbers as if they were the same hardware profile.
- Run at least three fresh-process trials per mode, discard no failed trial
  without recording why, and save the JSON plus raw directory for review.

## Current status

Real-device run on 2026-12-24 (after the adaptive list batching, icon-template
and containment changes, and the harness refresh-mode lock): OnePlus CPH2653
(OP5D55L1), Android 17, build `CP2A.260605.016`, WebView
`com.google.android.webview 161.0.8219.7`, 1080x2376 screen at override
density 480, battery 100% at 32.9 C, stay-awake on, animations at default
scales. The display's active mode was mode 6 at 90 Hz (1080x2376), and WebView
`requestAnimationFrame` ran at the matching 11.1 ms (90 Hz) cadence in all six
trials: `observedRefreshHz` was 90.09 and `refreshMismatch` was false. Three
fresh-process trials per mode (`normal`, `pressure`) all passed: 600 rows
mounted at the top, 600 rows restored after search, 600 rows after the tab
rounds, and no `harnessResult.error`. Raw files are in
`build/webui-android-raw/` (ignored); the JSON is
`docs/webui-android-results.json`.

| Metric (min / median / max) | normal | pressure |
| --- | --- | --- |
| List ready, ms | 320.2 / 320.9 / 341.3 | 304.9 / 313.1 / 313.2 |
| Search, 16 inputs, ms | 187.7 / 193.7 / 195.0 | 187.5 / 187.8 / 194.2 |
| Search restore, ms | 107.0 / 113.5 / 115.5 | 84.0 / 96.1 / 115.6 |
| Tab switch median, ms | 2.6 / 4.8 / 5.1 | 2.6 / 2.6 / 4.8 |
| Modules return ready, ms | 86.4 / 130.0 / 133.6 | 86.8 / 92.8 / 127.3 |
| Scroll frame p50 / p95, ms | 11.1 / 11.2 | 11.1 / 11.2 |
| Overall rAF p99, ms | 24.7 / 33.2 / 44.3 | 22.2 / 22.2 / 33.2 |
| Overall rAF frame max, ms | 132.8 / 143.9 / 143.9 | 121.7 / 121.8 / 143.9 |
| Slow frames (>16.7 ms), % | 1.96 / 6.49 / 6.62 | 2.21 / 2.46 / 6.27 |
| Frames over 50 ms per trial | 3 / 3 / 4 | 2 / 2 / 3 |
| Peak PSS, MiB | 344.9 / 349.7 / 368.6 | 347.1 / 356.4 / 368.0 |
| Final PSS, MiB | 338.7 / 345.2 / 351.1 | 333.3 / 342.9 / 346.1 |
| Peak RSS, MiB | 704.1 / 708.8 / 727.1 | 706.7 / 714.5 / 725.6 |
| Final RSS, MiB | 698.0 / 704.2 / 710.4 | 692.5 / 702.5 / 705.5 |
| gfxinfo frames (HWUI) | 130 / 137 / 138 | 130 / 132 / 132 |
| gfxinfo janky, % | 5.80 / 6.57 / 10.00 | 7.58 / 9.09 / 10.00 |

- Every trial used 8-9 `dumpsys meminfo` samples at about 300 ms and sums the
  harness main process plus its WebView renderer. Peak PSS/RSS occurs while
  the 600-row module list mounts; final samples are taken after the tab rounds.
- rAF p50 11.1 ms and p95 11.2 ms in scroll and search; no `longtask` entries
  were observed. The 2-4 frames over 50 ms per trial (max 121.7-143.9 ms) fall
  in the module-list-ready section. `slowFramePercent` is usable in this run:
  the 90 Hz display mode matches the 90.09 Hz observed cadence, the slow
  threshold is 16.7 ms, and 1.96-6.62% of recorded frames exceed it.
- Compared with the earlier run on the same device before these changes
  (commit `234c2f0`, display mode reported 120 Hz while rAF ran at 60 Hz),
  median list ready fell from 695.9 to 320.9 ms (normal) and 718.7 to 313.1 ms
  (pressure); search restore from 416.5 to 113.5 ms and 419.7 to 96.1 ms;
  Modules return ready from 412.2 to 130.0 ms and 416.1 to 92.8 ms. Median
  peak PSS fell from 388.1 to 349.7 MiB (normal) and from 522.8 to 356.4 MiB
  (pressure). The WebUI changes (adaptive row batches from 24 up to 128 rows
  per frame, cloned SVG icon templates, `contain: layout style` on culled
  rows) drive the list/restore gain; the 90 Hz cadence also shortens
  frame-bound search timing, so compare the two runs with that in mind.
- `gfxinfo` is best-effort HWUI evidence: 130-138 frames per trial, p50
  8-10 ms, p95 29-40 ms, p99 129-150 ms. `surfaceFlinger.available` is false
  (the layer list matched an activity record name, answered no latency rows),
  so no SurfaceFlinger presentation numbers are reported.
- In `pressure` trials `RUNNING_LOW` was delivered (TRIM 10 in all three).
  `COMPLETE` was rejected by ActivityManager on Android 17 with "Unable to set
  a background trim level on a foreground process", so these are low-memory
  trim results, not COMPLETE-trim results.
- Refresh-lock limit: during this run the device held display mode 6 (90 Hz),
  and `cmd display`/`settings` attempts to force 120 Hz from adb did not
  switch the panel, so the 120 Hz mode path (mode 4) was not re-tested with
  `setRequestedFrameRate`. Earlier, before that call was added, the harness
  saw mode 4 at 120 Hz while rAF stayed at 60 Hz; that mismatch now produces
  a `refreshMismatch` warning instead of a misleading 100% slow-frame share.
- The harness page logic also passed the headless Chromium sanity check with
  the 600-module fixture: 600 rows mounted, 585 rows skipped by
  `content-visibility` at the top, 16 search inputs, 600 rows restored and 18
  tab switches. The full browser suite passed 315/315 scenarios.

Earlier this host had no online device and `emulator -accel-check` exited 6
because no Android Emulator hypervisor driver was active; the physical device
removed that blocker. The emulator setup in `setup-emulator.ps1` remains
unused.
