/* SPDX-License-Identifier: Apache-2.0 */
// On-device Android WebView measurement driver. It runs the prepared harness
// APK over adb, samples app + WebView renderer RSS/PSS with dumpsys meminfo,
// collects harness-side requestAnimationFrame/long-task results, and captures
// gfxinfo plus SurfaceFlinger latency as best-effort compositor evidence.
// It never fabricates device results: without an online device it exits.
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createTrialLog, displayRefreshRate, parseHarnessResult, parseMemInfo, perfTag, summarizeMemory } from "./trial-data.mjs";

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const cli = process.argv.slice(2);
const option = (name, fallback = "") => {
  const index = cli.indexOf(name);
  return index >= 0 && cli[index + 1] ? cli[index + 1] : fallback;
};
const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : value;

if (cli.includes("--help") || cli.includes("-h")) {
  console.log(`Usage: node tools/webui/android/measure-android.mjs [options]

Requires one online Android device or emulator (adb devices) and the harness
APK installed (node tools/webui/android/build-harness.mjs && adb install -r ...).

Options:
  --serial <id>       Device serial when more than one device is connected.
  --modules <n>       Fixture module count (default 600).
  --trials <n>        Fresh-process trials per mode (default 3).
  --modes <list>      Comma-separated: normal,pressure (default both).
  --pressure-wait-ms  Time the harness waits for adb trim (default 3000).
  --sample-ms         Memory sampling interval target (default 300 ms).
  --cooldown-ms       Pause between trials (default 2000 ms).
  --timeout-ms        Per-trial wait limit (default 120000 ms).
  --apk <file>        Install this harness APK before running.
  --package <name>    Harness package (default com.kagami.webui.perf).
  --output <file>     Write the JSON result to this file.
  --raw-dir <dir>     Save raw gfxinfo/framestats/SurfaceFlinger output.
  --help              Show this text.

Modes:
  normal    No memory trim; measures the same sequence after a short settle.
  pressure  Sends COMPLETE and RUNNING_LOW trims while the harness waits after
            the module list is ready, then measures the sequence.

The script records frame intervals from requestAnimationFrame inside WebView.
dumpsys gfxinfo and SurfaceFlinger --latency are saved as best-effort extra
evidence; not every WebView compositor frame appears in app HWUI stats.`);
  process.exit(0);
}

const serialArg = option("--serial", process.env.ANDROID_SERIAL || "");
const packageName = option("--package", "com.kagami.webui.perf");
const modules = positiveInt(option("--modules", "600"), 600);
const trials = positiveInt(option("--trials", "3"), 3);
const pressureWaitMs = positiveInt(option("--pressure-wait-ms", "3000"), 3000);
const sampleMs = positiveInt(option("--sample-ms", "300"), 300);
const cooldownMs = positiveInt(option("--cooldown-ms", "2000"), 2000);
const timeoutMs = positiveInt(option("--timeout-ms", "120000"), 120000);
const outputFile = option("--output", "");
const apkFile = option("--apk", "");
const rawDir = path.resolve(option("--raw-dir", path.join(root, "build/webui-android-raw")));
const modes = option("--modes", "normal,pressure").split(",").map(value => value.trim()).filter(Boolean);
if (!modes.length || modes.some(mode => !["normal", "pressure"].includes(mode))) {
  console.error("ANDROID MEASURE ERROR: --modes accepts only normal and pressure.");
  process.exit(2);
}

class ConfigError extends Error {}

function resolveAdb() {
  const names = [process.env.ADB, path.join(process.env.ANDROID_HOME || "", "platform-tools", process.platform === "win32" ? "adb.exe" : "adb"),
    path.join(process.env.ANDROID_SDK_ROOT || "", "platform-tools", process.platform === "win32" ? "adb.exe" : "adb"),
    path.join(root, "build/android-sdk/platform-tools", process.platform === "win32" ? "adb.exe" : "adb"),
    "C:/platform-tools/adb.exe", "adb"].filter(Boolean);
  for (const name of names) {
    if (path.isAbsolute(name) && !existsSync(name)) continue;
    try {
      const result = spawnSyncCheck(name, ["version"]);
      if (result.status === 0) return name;
    } catch { /* try next */ }
  }
  throw new ConfigError("adb was not found. Install Android platform-tools, set ANDROID_HOME, or set ADB to the adb executable.");
}

function spawnSyncCheck(command, args) {
  return spawnSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 10000 });
}

async function main() {
  const adbBin = resolveAdb();
  const serialArgs = serialArg ? ["-s", serialArg] : [];
  const adb = async (args, options = {}) => {
    const timeout = options.timeout ?? 30000;
    const maxBuffer = options.maxBuffer ?? 24 * 1024 * 1024;
    try {
      const { stdout, stderr } = await execFileAsync(adbBin, [...serialArgs, ...args], { encoding: "utf8", timeout, maxBuffer, windowsHide: true });
      return { status: 0, stdout: stdout || "", stderr: stderr || "" };
    } catch (error) {
      return {
        status: typeof error.code === "number" ? error.code : 1,
        stdout: error.stdout || "",
        stderr: error.stderr || String(error.message || error),
        timedOut: error.killed === true || error.signal === "SIGTERM",
      };
    }
  };
  const run = async (args, options = {}) => {
    const result = await adb(args, options);
    if (result.status !== 0 && !options.allowFailure) {
      throw new Error(`adb ${args.join(" ")} failed (${result.status}): ${(result.stderr || result.stdout).trim()}`);
    }
    return result.stdout;
  };
  const shellText = async (command, options = {}) => (await run(["shell", command], options)).trim();
  const prop = async name => (await shellText(`getprop ${name}`, { allowFailure: true })) || "";

  // Device selection.
  const devicesRaw = await run(["devices", "-l"]);
  const devices = [];
  for (const line of devicesRaw.split(/\r?\n/)) {
    const match = line.trim().match(/^(\S+)\s+device\b/);
    if (match) devices.push(match[1]);
  }
  if (serialArg && !devices.includes(serialArg)) {
    throw new ConfigError(`Android device ${serialArg} is not online. Online devices: ${devices.join(", ") || "none"}.`);
  }
  if (!devices.length) {
    throw new ConfigError("No online Android device or emulator (adb devices is empty). Start an emulator/connect a device, verify USB debugging, then rerun. See docs/android-webview-measurement.md.");
  }
  if (!serialArg && devices.length > 1) {
    throw new ConfigError(`More than one Android device is online (${devices.join(", ")}). Select one with --serial.`);
  }
  const targetSerial = serialArg || devices[0];
  console.error(`Using Android device ${targetSerial}`);

  if (apkFile) {
    const installed = await adb(["install", "-r", path.resolve(root, apkFile)], { timeout: 180000 });
    if (installed.status !== 0 || !/Success/i.test(installed.stdout + installed.stderr)) {
      throw new ConfigError(`APK install failed: ${(installed.stdout + installed.stderr).trim()}`);
    }
    console.error(`Installed ${apkFile}`);
  }
  const packageList = await shellText(`pm list packages ${packageName}`, { allowFailure: true });
  if (!packageList.split(/\r?\n/).some(line => line.trim() === `package:${packageName}`)) {
    throw new ConfigError(`Package ${packageName} is not installed. Run: node tools/webui/android/build-harness.mjs && adb install -r tools/webui/android/build/kagami-webview-perf.apk`);
  }

  const metadata = await collectDeviceMetadata({ adb, run, shellText, prop, packageName });
  const refreshRateHz = metadata.display.refreshRateHz || 60;

  // Raw output directory.
  await mkdir(rawDir, { recursive: true });

  const allTrials = [];
  for (const mode of modes) {
    for (let trial = 1; trial <= trials; trial++) {
      console.error(`Running ${mode} trial ${trial}/${trials}...`);
      const result = await runTrial({ mode, trial, adb, run, shellText, packageName, refreshRateHz, rawDir, metadata });
      allTrials.push(result);
      const metric = (value, unit) => Number.isFinite(value) ? `${value} ${unit}` : "unavailable";
      console.error(`  list ready ${metric(result.harnessResult.moduleListReadyMs, "ms")}, peak RSS ${metric(result.memory.peakRssKiB, "KiB")}, peak PSS ${metric(result.memory.peakPssKiB, "KiB")}` +
        (result.harnessResult.error ? `, HARNESS ERROR: ${result.harnessResult.error}` : ""));
    }
  }

  const summary = {};
  for (const mode of modes) {
    const modeTrials = allTrials.filter(trial => trial.mode === mode && !trial.harnessResult.error);
    const metrics = {};
    for (const trial of modeTrials) {
      const fields = trialMetrics(trial);
      for (const [key, value] of Object.entries(fields)) {
        if (!Number.isFinite(value)) continue;
        (metrics[key] ??= []).push(value);
      }
    }
    summary[mode] = {};
    for (const [key, values] of Object.entries(metrics)) {
      const sorted = [...values].sort((a, b) => a - b);
      summary[mode][key] = {
        count: values.length,
        min: round(sorted[0]),
        median: round(sorted[Math.floor((sorted.length - 1) / 2)]),
        max: round(sorted[sorted.length - 1]),
      };
    }
  }

  const output = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    fixture: {
      modules,
      trials,
      modes,
      pressureWaitMs,
      sampleMs,
      appPackage: packageName,
      harness: "android-webview",
    },
    device: metadata,
    trials: allTrials,
    summary,
    notes: [
      "RSS/PSS values are sums of dumpsys meminfo output for the harness main process and newly started WebView renderer processes (matched by package or sandboxed_process/webview names, excluding webview_zygote and re-checked during sampling). They include app and WebView memory, not other apps.",
      "Frame intervals come from requestAnimationFrame inside the Android WebView page. Slow-frame threshold is 1.5 times the display refresh period; raw intervals are kept for recomputation.",
      "dumpsys gfxinfo and SurfaceFlinger --latency are best-effort compositor evidence. Not every WebView compositor frame is counted in app HWUI gfxinfo stats; check the raw files before drawing conclusions.",
      "An emulator without hardware acceleration or with a software GPU does not represent real-device frame jank. Compare runs only on the same device, WebView version, display refresh rate, resolution, thermal and battery state.",
      "Sampling dumpsys meminfo every few hundred milliseconds adds some device load. Keep the same sampling interval across compared runs.",
    ],
  };

  if (outputFile) {
    const target = path.resolve(root, outputFile);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(output, null, 2) + "\n", "utf8");
    console.error(`Wrote ${path.relative(root, target)}`);
  }
  console.log(JSON.stringify(output, null, 2));
  if (allTrials.some(trial => trial.harnessResult.error)) {
    console.error("Failed harness trials were retained in the report and excluded from the summary.");
    process.exitCode = 1;
  }
}

async function collectDeviceMetadata({ adb, run, shellText, prop, packageName }) {
  const props = {};
  for (const name of ["ro.product.manufacturer", "ro.product.model", "ro.product.device", "ro.build.version.release",
    "ro.build.version.sdk", "ro.build.fingerprint", "ro.product.cpu.abi", "ro.kernel.version", "ro.kernel.qemu"]) {
    props[name] = await prop(name);
  }
  const webviewRaw = await shellText("dumpsys webviewupdate", { allowFailure: true });
  const webviewParsed = parseWebViewPackage(webviewRaw);
  const webviewVersion = webviewParsed.version;
  if (!webviewVersion) {
    for (const pkg of ["com.google.android.webview", "com.android.webview"]) {
      const line = await shellText(`dumpsys package ${pkg} | grep versionName= | head -1`, { allowFailure: true });
      if (line) { webviewVersion = `${pkg} ${line.split("=").slice(1).join("=").trim()}`; break; }
    }
  }
  const packageInfo = await shellText(`dumpsys package ${packageName} | grep -E "versionName=|userId=" | head -4`, { allowFailure: true });
  const appVersion = (packageInfo.match(/versionName=([^\s]+)/) || [])[1] || null;
  const sizeRaw = await shellText("wm size", { allowFailure: true });
  const densityRaw = await shellText("wm density", { allowFailure: true });
  const displayRaw = await shellText('dumpsys display | grep -E "fps=|mRefreshRate|renderFrameRate" | head -20', { allowFailure: true });
  const refreshRateHz = displayRefreshRate(displayRaw);
  const batteryRaw = await shellText("dumpsys battery", { allowFailure: true });
  const battery = {};
  for (const key of ["level", "status", "temperature", "voltage"]) {
    const match = batteryRaw.match(new RegExp(`^\\s*${key}:\\s*(-?\\d+)`, "mi"));
    if (match) battery[key] = Number(match[1]);
  }
  const powerRaw = await shellText('dumpsys power | grep -E "mWakefulness=|mHoldingDisplaySuspendBlocker=" | head -5', { allowFailure: true });
  const thermalRaw = await shellText("dumpsys thermalservice | head -20", { allowFailure: true });
  const adbVersion = (await adb(["version"])).stdout.split(/\r?\n/)[0] || "";
  return {
    serial: (await adb(["get-serialno"], { allowFailure: true })).stdout.trim() || null,
    adbVersion,
    build: props,
    webview: { version: webviewVersion, currentPackageLine: webviewParsed.currentPackageLine, rawHead: webviewRaw.split(/\r?\n/).slice(0, 30) },
    app: { package: packageName, versionName: appVersion },
    display: {
      size: sizeRaw.split(/\r?\n/).filter(Boolean),
      density: densityRaw.split(/\r?\n/).filter(Boolean),
      refreshRateHz,
      raw: displayRaw.split(/\r?\n/).filter(Boolean).slice(0, 20),
    },
    battery,
    power: powerRaw.split(/\r?\n/).filter(Boolean),
    thermal: thermalRaw.split(/\r?\n/).filter(Boolean).slice(0, 20),
  };
}

function parseWebViewPackage(raw) {
  const line = (raw || "").split(/\r?\n/).find(value => /Current WebView package/i.test(value));
  if (!line) return { version: null, currentPackageLine: null };
  // The line is "Current WebView package (name, version): (pkg, version)".
  // Take the last parenthesized pair, not the "(name, version)" label.
  const pairs = [...line.matchAll(/\(([^()]+)\)/g)].map(match => match[1]);
  for (const pair of pairs.reverse()) {
    const comma = pair.indexOf(",");
    if (comma < 0) continue;
    const pkg = pair.slice(0, comma).trim();
    const version = pair.slice(comma + 1).trim();
    if (pkg && version) return { version: `${pkg} ${version}`, currentPackageLine: line.trim() };
  }
  return { version: null, currentPackageLine: line.trim() };
}

function startLogcat(adbBin, serialArgs, marker) {
  const child = spawn(adbBin, [...serialArgs, "logcat", "-v", "raw", "-s", perfTag + ":I"], { windowsHide: true });
  const { state, handleLine } = createTrialLog(marker);
  let buffer = "";
  child.on("error", error => { state.error = error.message; });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", data => {
    buffer += data;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  });
  child.stderr.on("data", data => {
    const text = String(data).trim();
    if (text) state.lines.push(`stderr: ${text}`);
  });
  return {
    state,
    stop() { try { child.kill(); } catch { /* already gone */ } },
  };
}

async function waitFor(check, timeoutMs, label, diagnostics) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) {
      const tail = diagnostics ? diagnostics() : "";
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}${tail ? `\nDiagnostics: ${tail}` : ""}`);
    }
    await sleep(50);
  }
}

function parsePsOutput(text, fallbackNamesAtEnd = false) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^USER\s+PID/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3 || !/^\d+$/.test(parts[1])) continue;
    const name = fallbackNamesAtEnd ? parts[parts.length - 1] : parts.slice(2).join(" ");
    rows.push({ user: parts[0], pid: Number(parts[1]), name });
  }
  return rows;
}

async function psSnapshot(run) {
  const modern = await run(["shell", "ps", "-A", "-o", "USER,PID,NAME"], { allowFailure: true });
  let rows = parsePsOutput(modern, false);
  if (!rows.length) {
    const legacy = await run(["shell", "ps", "-A"], { allowFailure: true });
    rows = parsePsOutput(legacy, true);
  }
  return rows;
}

async function readProcessMemory({ run, pid }) {
  const result = await run(["shell", "dumpsys", "meminfo", String(pid)], { allowFailure: true });
  if (!result || !/MEMINFO in pid/i.test(result)) return null;
  const parsed = parseMemInfo(result);
  if (parsed.pssKiB === null && parsed.rssKiB === null) return null;
  return { pid, ...parsed };
}

async function sampleMemory({ run, pids }) {
  const processes = [];
  for (const pid of pids) {
    const memory = await readProcessMemory({ run, pid });
    if (memory) processes.push(memory);
  }
  const sum = key => {
    const values = processes.map(item => item[key]).filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  };
  return {
    at: Date.now(),
    pids: processes.map(item => item.pid),
    processes,
    totalPssKiB: sum("pssKiB"),
    totalRssKiB: sum("rssKiB"),
  };
}

function isRendererProcessName(name, packageName) {
  if (!name || name === packageName) return false;
  // webview_zygote is the shared zygote, not a renderer process of this app.
  if (/zygote/i.test(name)) return false;
  return name.startsWith(packageName) || /sandboxed_process|webview/i.test(name);
}

function parseGfxinfo(text) {
  const summary = {};
  const total = text.match(/Total frames rendered:\s*(\d+)/i);
  if (total) summary.totalFrames = Number(total[1]);
  const janky = text.match(/Janky frames:\s*(\d+)\s*\(([\d.]+)%\)/i);
  if (janky) { summary.jankyFrames = Number(janky[1]); summary.jankyPercent = Number(janky[2]); }
  for (const percentile of [50, 90, 95, 99]) {
    const match = text.match(new RegExp(`^\\s*${percentile}(?:st|nd|rd|th) percentile:\\s*([\\d.]+)ms`, "mi"));
    if (match) summary[`p${percentile}Ms`] = Number(match[1]);
  }
  return {
    available: Number.isFinite(summary.totalFrames),
    ...summary,
    rawHead: text.split(/\r?\n/).filter(Boolean).slice(0, 30),
  };
}

function frameValues(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = quantile => sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)];
  return { frames: sorted.length, p50Ms: round(at(0.5)), p95Ms: round(at(0.95)), p99Ms: round(at(0.99)), maxMs: round(sorted[sorted.length - 1]) };
}

async function collectSurfaceFlinger({ shellText, packageName }) {
  const listRaw = await shellText("dumpsys SurfaceFlinger --list", { allowFailure: true });
  const layers = listRaw.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const candidates = layers.filter(name => name.toLowerCase().includes("kagami") || name.includes(packageName) || /webview/i.test(name));
  if (!candidates.length) return { available: false, layer: null, candidates: [] };
  const layer = candidates.find(name => /surfaceview/i.test(name)) || candidates[0];
  const quoted = layer.replace(/'/g, `'\\''`);
  const raw = await shellText(`dumpsys SurfaceFlinger --latency '${quoted}'`, { allowFailure: true });
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return { available: false, layer, candidates, rawHead: [] };
  const refreshPeriodNs = Number(lines[0]);
  const actualTimes = [];
  for (const line of lines.slice(1)) {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length < 3 || !parts.every(Number.isFinite)) continue;
    const actualPresent = parts[1];
    if (actualPresent > 0 && actualPresent < 9e18) actualTimes.push(actualPresent);
  }
  actualTimes.sort((a, b) => a - b);
  const intervals = [];
  for (let index = 1; index < actualTimes.length; index++) {
    const deltaMs = (actualTimes[index] - actualTimes[index - 1]) / 1e6;
    if (deltaMs > 0 && deltaMs < 2000) intervals.push(deltaMs);
  }
  const summary = frameValues(intervals);
  return {
    available: Boolean(summary),
    layer,
    candidates,
    refreshPeriodNs: Number.isFinite(refreshPeriodNs) ? refreshPeriodNs : null,
    samples: intervals.length,
    ...(summary || {}),
    rawHead: lines.slice(0, 10),
  };
}

function computeFrameStats(frameIntervalsMs, refreshRateHz) {
  const refresh = refreshRateHz > 0 ? refreshRateHz : 60;
  const slowThresholdMs = 1500 / refresh;
  const overallIntervals = (frameIntervalsMs?.overall || []).filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  const medianInterval = overallIntervals.length >= 3 ? overallIntervals[Math.floor(overallIntervals.length / 2)] : null;
  const observedRefreshHz = medianInterval ? round(1000 / medianInterval) : null;
  const refreshMismatch = observedRefreshHz !== null && Math.abs(observedRefreshHz - refresh) / refresh > 0.2;
  const sections = {};
  for (const [key, values] of Object.entries(frameIntervalsMs || {})) {
    const finite = (values || []).filter(value => Number.isFinite(value) && value > 0);
    const summary = frameValues(finite);
    if (!summary) { sections[key] = { frames: 0 }; continue; }
    const slowFrames = finite.filter(value => value > slowThresholdMs).length;
    sections[key] = {
      ...summary,
      slowThresholdMs,
      slowFrames,
      slowPercent: round(slowFrames / finite.length * 100, 2),
      over50MsFrames: finite.filter(value => value > 50).length,
    };
  }
  return { refreshRateHz: refresh, observedRefreshHz, refreshMismatch, slowThresholdMs, sections };
}

async function runTrial({ mode, trial, adb, run, shellText, packageName, refreshRateHz, rawDir, metadata }) {
  const adbBin = resolveAdb();
  const serialArgs = serialArg ? ["-s", serialArg] : [];
  await run(["shell", "am", "force-stop", packageName], { allowFailure: true });
  await run(["shell", "dumpsys", "gfxinfo", packageName, "reset"], { allowFailure: true });
  await sleep(250);

  const beforePs = await psSnapshot(run);
  const marker = "TRIAL_" + randomUUID();
  // OnePlus logd can drop middle logcat lines; MainActivity also appends all
  // events and the full result to events.log, which is read as a second channel.
  const eventsPath = `/storage/emulated/0/Android/data/${packageName}/files/events.log`;
  await run(["shell", "rm", "-f", eventsPath], { allowFailure: true });
  await run(["shell", "log", "-p", "i", "-t", perfTag, marker]);
  const logcat = startLogcat(adbBin, serialArgs, marker);
  const fileLog = createTrialLog("__events_file__");
  fileLog.handleLine("__events_file__");
  let fileLinesProcessed = 0;
  const syncEventsFile = async () => {
    const text = await run(["shell", "cat", eventsPath], { allowFailure: true });
    if (!text) return;
    const lines = text.replace(/\r/g, "").split("\n");
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    if (lines.length < fileLinesProcessed) fileLinesProcessed = 0;
    for (; fileLinesProcessed < lines.length; fileLinesProcessed++) {
      if (lines[fileLinesProcessed]) fileLog.handleLine(lines[fileLinesProcessed]);
    }
  };
  const combinedEvents = () => fileLog.state.events.length ? fileLog.state.events : logcat.state.events;
  const waitForEvent = (name, timeout) => waitFor(() => {
    if (fileLog.state.error) throw new Error(fileLog.state.error);
    if (!fileLog.state.lines.length && logcat.state.error) throw new Error(logcat.state.error);
    // A page that fails before the pressure window still emits a report.
    return combinedEvents().find(event => event.name === name || event.name === "complete");
  }, timeout, "harness " + name, () => [...fileLog.state.lines.slice(-15), ...logcat.state.lines.slice(-15)].join(" | "));
  const beforePids = new Set(beforePs.map(process => process.pid));
  const samples = [];
  let mainPid = null;
  const pids = new Set();
  let sampling = true;
  let samplerPromise = null;
  let discovery = Promise.resolve();
  const discoverProcesses = () => {
    discovery = discovery.then(async () => {
      if (!mainPid) return;
      const rows = await psSnapshot(run);
      for (const process of rows) {
        if (process.pid === mainPid || pids.has(process.pid)) continue;
        if (beforePids.has(process.pid) && !process.name.startsWith(packageName)) continue;
        if (isRendererProcessName(process.name, packageName)) pids.add(process.pid);
      }
    }, () => {});
    return discovery;
  };
  const warnings = [];
  const trimResults = [];
  try {
    const start = await adb(["shell", "am", "start", "-n", `${packageName}/.MainActivity`,
      "--ei", "modules", String(modules), "--ei", "pressureWaitMs", String(pressureWaitMs)], { allowFailure: true, timeout: 30000 });
    const startText = `${start.stdout}\n${start.stderr}`;
    if (/Error:|Exception/i.test(startText)) throw new Error(`Activity start failed: ${startText.trim()}`);

    const pidDeadline = Date.now() + 15000;
    while (!mainPid && Date.now() < pidDeadline) {
      const out = await run(["shell", "pidof", packageName], { allowFailure: true });
      const first = out.trim().split(/\s+/)[0];
      if (/^\d+$/.test(first)) mainPid = Number(first);
      else await sleep(100);
    }
    if (!mainPid) throw new Error("Harness process did not start; pidof returned nothing.");
    pids.add(mainPid);
    await sleep(150);
    await discoverProcesses();

    samplerPromise = (async () => {
      let sampleIndex = 0;
      while (sampling) {
        sampleIndex += 1;
        // Renderers can restart or start late; rediscover them during sampling.
        if (sampleIndex % 3 === 0) await discoverProcesses();
        const started = Date.now();
        try {
          const sample = await sampleMemory({ run, pids: [...pids] });
          if (sample.totalPssKiB !== null || sample.totalRssKiB !== null) samples.push(sample);
        } catch { /* process may exit between polls */ }
        await sleep(Math.max(0, sampleMs - (Date.now() - started)));
      }
    })();

    const filePoll = (async () => {
      while (sampling) {
        await syncEventsFile();
        await sleep(100);
      }
    })();

    const ready = await waitForEvent("READY_FOR_PRESSURE", timeoutMs);
    await discoverProcesses();

    if (mode === "pressure" && ready.name === "READY_FOR_PRESSURE") {
      for (const level of ["COMPLETE", "RUNNING_LOW"]) {
        const trimmed = await adb(["shell", "am", "send-trim-memory", String(mainPid), level], { allowFailure: true });
        trimResults.push({ level, status: trimmed.status, output: (trimmed.stdout + trimmed.stderr).trim() });
        await sleep(120);
      }
    }

    await waitForEvent("complete", timeoutMs + pressureWaitMs);
    await syncEventsFile();
    filePoll.catch(() => {});
    const fileResultLine = fileLog.state.lines.find(line => line.startsWith("KAGAMI_ANDROID_RESULT "));
    const resultText = fileResultLine || logcat.state.resultText;
    if (!resultText) throw new Error("Harness result was not received in events.log or logcat");
    const harnessResult = parseHarnessResult(resultText);
    // Drain any in-flight sample so it cannot overwrite the final reading.
    sampling = false;
    await samplerPromise;
    samplerPromise = null;
    const finalSample = await sampleMemory({ run, pids: [...pids] });
    if (finalSample.totalPssKiB !== null || finalSample.totalRssKiB !== null) samples.push(finalSample);

    const gfxSummaryRaw = await shellText(`dumpsys gfxinfo ${packageName}`, { allowFailure: true });
    const gfxFrameStatsRaw = await shellText(`dumpsys gfxinfo ${packageName} framestats`, { allowFailure: true });
    const surfaceFlinger = await collectSurfaceFlinger({ shellText, packageName });
    const rawBase = `${mode}-${trial}`;
    await writeFile(path.join(rawDir, `${rawBase}-gfxinfo.txt`), gfxSummaryRaw + "\n", "utf8");
    await writeFile(path.join(rawDir, `${rawBase}-framestats.txt`), gfxFrameStatsRaw + "\n", "utf8");
    await writeFile(path.join(rawDir, `${rawBase}-surfaceflinger.json`), JSON.stringify(surfaceFlinger, null, 2) + "\n", "utf8");

    const trims = fileLog.state.trims.length ? fileLog.state.trims : logcat.state.trims;
    if (mode === "pressure" && !trims.length) {
      warnings.push("No TRIM log line was observed after am send-trim-memory; pressure delivery was not confirmed.");
    }
    if (harnessResult.error) warnings.push(`Harness reported an error: ${harnessResult.error}`);
    const frameStats = computeFrameStats(harnessResult.frameIntervalsMs,
      fileLog.state.displayRefreshRate || logcat.state.displayRefreshRate || refreshRateHz);
    if (frameStats.refreshMismatch) {
      warnings.push(`Observed rAF cadence is about ${frameStats.observedRefreshHz} Hz while the display mode reports ${frameStats.refreshRateHz} Hz; slow-frame percentages use the display rate and may overstate jank.`);
    }

    return {
      mode,
      trial,
      harnessResult,
      memory: summarizeMemory(samples),
      frameStats,
      gfxinfo: parseGfxinfo(gfxSummaryRaw),
      rawFiles: { gfxinfo: `${rawBase}-gfxinfo.txt`, framestats: `${rawBase}-framestats.txt`, surfaceFlinger: `${rawBase}-surfaceflinger.json` },
      surfaceFlinger,
      trims,
      trimResults,
      warnings,
      mainPid,
      rendererPids: [...pids].filter(pid => pid !== mainPid),
    };
  } catch (error) {
    throw new Error(`${mode} trial ${trial} failed: ${error.message}\nLogcat tail: ${logcat.state.lines.slice(-25).join(" | ")}`);
  } finally {
    sampling = false;
    if (samplerPromise) await samplerPromise.catch(() => {});
    logcat.stop();
    await sleep(100);
    await run(["shell", "am", "force-stop", packageName], { allowFailure: true });
    await sleep(cooldownMs);
  }
}

function trialMetrics(trial) {
  const result = trial.harnessResult || {};
  const frames = trial.frameStats?.sections || {};
  const overall = frames.overall || {};
  return {
    moduleListReadyMs: result.moduleListReadyMs,
    scrollFrameP50Ms: result.scroll?.p50Ms,
    scrollFrameP95Ms: result.scroll?.p95Ms,
    scrollFrameMaxMs: result.scroll?.maxMs,
    scrollSkippedRows: result.scroll?.bottom?.skippedModuleRows,
    moduleSearchMs: result.search?.totalMs,
    moduleSearchMaxFrameMs: result.search?.maxFrameMs,
    moduleSearchRestoreMs: result.search?.restoreMs,
    rowsAfterRestore: result.search?.rowsAfterRestore,
    tabSwitchMedianMs: result.tabSwitch?.medianMs,
    tabSwitchP95Ms: result.tabSwitch?.p95Ms,
    tabSwitchFrameMedianMs: result.tabSwitch?.frameMedianMs,
    tabSwitchFrameP95Ms: result.tabSwitch?.frameP95Ms,
    moduleReturnReadyMs: result.tabSwitch?.returnReadyMedianMs,
    overallFrameP50Ms: overall.p50Ms,
    overallFrameP95Ms: overall.p95Ms,
    overallFrameP99Ms: overall.p99Ms,
    overallFrameMaxMs: overall.maxMs,
    slowFramePercent: overall.slowPercent,
    over50MsFrames: overall.over50MsFrames,
    longTaskCount: Array.isArray(result.longTasksMs) ? result.longTasksMs.length : undefined,
    peakRssKiB: trial.memory?.peakRssKiB,
    peakPssKiB: trial.memory?.peakPssKiB,
    finalRssKiB: trial.memory?.finalRssKiB,
    finalPssKiB: trial.memory?.finalPssKiB,
    gfxinfoTotalFrames: trial.gfxinfo?.totalFrames,
    gfxinfoJankyPercent: trial.gfxinfo?.jankyPercent,
    gfxinfoP95Ms: trial.gfxinfo?.p95Ms,
    surfaceFlingerP95Ms: trial.surfaceFlinger?.p95Ms,
    surfaceFlingerMaxMs: trial.surfaceFlinger?.maxMs,
  };
}


main().catch(error => {
  if (error instanceof ConfigError) {
    console.error(`ANDROID MEASURE ERROR: ${error.message}`);
    process.exitCode = 2;
  } else {
    console.error(`ANDROID MEASURE ERROR: ${error.message}`);
    process.exitCode = 1;
  }
});
