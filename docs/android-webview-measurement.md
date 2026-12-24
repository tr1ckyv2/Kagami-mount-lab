# Android WebView RSS and frame-jank measurement

The headless Chromium runs in
[`webui-performance-audit.md`](webui-performance-audit.md) measure browser
timing, JS heap and DOM counters. They are not Android WebView RSS or
on-device frame-jank results. This page describes the prepared device/emulator
setup and measuring steps for the same 600-module, 16-search, three-round
tab sequence inside Android WebView.

The harness and scripts are ready in `tools/webui/android/`. No Android RSS,
PSS, GPU or frame-jank numbers are recorded yet: this machine had no online
device when the harness was built, and its emulator reported no installed
hypervisor driver. Run the steps below on a physical device or an accelerated
emulator and save the real JSON output before claiming Android results.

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
1.5 times the display refresh period (25 ms at 60 Hz), and the 50 ms count is
also stored; raw intervals remain in the JSON so another threshold can be
computed later.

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
APK with minSdk 26 and targetSdk 35.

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
3. Samples `dumpsys meminfo` for the main process and newly appeared
   `sandboxed_process`/WebView renderer processes at about 300 ms intervals,
   rediscovering renderers during sampling (shared `webview_zygote` processes
   are excluded).
4. Waits for the harness `READY_FOR_PRESSURE` event after all 600 module rows
   are mounted and two frames settle.
5. In `pressure` mode sends `am send-trim-memory <pid> COMPLETE` and then
   `RUNNING_LOW`; the harness waits the 3 s pressure window, and the Activity
   logs `onTrimMemory` levels so delivery is visible. In `normal` mode no trim
   is sent.
6. Scrolls the list 30 steps down and up, types 16 search inputs and clears
   them, switches through Status → Kasumi → Features → Hosts → Settings →
   Modules three rounds, and restores all 600 rows.
7. Emits the JSON result in logcat chunks (`CHUNK i/n`) and an `EVENT
   complete` marker; the script reassembles it and refuses incomplete data.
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
- In `pressure` mode require a `TRIM` log line and `trims` in the JSON; if the
  script warns that trim was not observed, do not call it a low-memory result.
- Keep the Android results separate from `docs/webui-performance-results.json`
  and the CI budget gate. Do not put emulator software-rendering numbers next
  to headless Chromium numbers as if they were the same hardware profile.
- Run at least three fresh-process trials per mode, discard no failed trial
  without recording why, and save the JSON plus raw directory for review.

## Current status

- Harness page logic passed the headless Chromium sanity check with the
  600-module fixture: 600 rows mounted, 585 rows skipped by `content-visibility`
  at the top, 16 search inputs, 600 rows restored and 18 tab switches.
- The debug APK was built and inspected with `aapt2` on 2026-12-24.
- No device or accelerated emulator is available on this host yet. The SDK
  (platform-tools, platform 35, build-tools 35.0.0), emulator 37.3.10.0 and a
  built 485 KiB harness APK are present under the ignored `build/` folders.
  `emulator -accel-check` exits 6 because no Android Emulator hypervisor
  driver is active. System image download was stopped at 15% after this
  check; the system image, AVD and launch steps are prepared in
  `setup-emulator.ps1` and stop before the large download until an
  administrator enables Windows Hypervisor Platform or the Android Emulator
  Hypervisor Driver (possibly with a reboot), or until a physical device is
  connected. Therefore **no Android RSS/PSS or frame-jank values exist yet**
  and none are claimed.
