/* SPDX-License-Identifier: Apache-2.0 */
// Fake adb used by tests/android-measure.test.mjs. It simulates one Android
// device running the Kagami WebView harness so measure-android.mjs can run end
// to end without a device or emulator. State is kept in FAKE_ADB_STATE.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const packageName = "com.kagami.webui.perf";
const surfaceLayer = "SurfaceView[com.kagami.webui.perf/com.kagami.webui.perf.MainActivity](BLAST)#0";
const READY_DELAY_MS = 80;
const NORMAL_COMPLETE_DELAY_MS = 700;
const TRIM_TIMEOUT_MS = 600;
const MEMINFO_TARGET = 7;

const stateDir = process.env.FAKE_ADB_STATE;
if (!stateDir) throw new Error("FAKE_ADB_STATE is not set");
const stateFile = path.join(stateDir, "state.json");
const eventsFile = path.join(stateDir, "events.jsonl");

function loadState() {
  if (!existsSync(stateFile)) {
    return {
      serial: process.env.FAKE_ADB_SERIAL || "emulator-5554",
      trial: 0,
      started: false,
      mainPid: 0,
      psCalls: 0,
      mainMeminfoCalls: 0,
      modules: 600,
      pressureWaitMs: 3000,
      resultChunkCount: 0,
    };
  }
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return loadState();
  }
}

function saveState(state) {
  if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
}

function emitEvent(line, delayMs = 0) {
  if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
  appendFileSync(eventsFile, JSON.stringify({ dueAt: Date.now() + delayMs, line }) + "\n");
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = text => { process.stdout.write(text); };

const props = {
  "ro.product.manufacturer": "Google",
  "ro.product.model": "sdk_gphone64_x86_64",
  "ro.product.device": "emu64xa",
  "ro.build.version.release": "15",
  "ro.build.version.sdk": "35",
  "ro.build.fingerprint": "google/sdk_gphone64_x86_64/emu64xa:15/AP4A.250105.002/12345678:userdebug/test-keys",
  "ro.product.cpu.abi": "x86_64",
  "ro.kernel.version": "6.6.30-android15-8-g1234567",
  "ro.kernel.qemu": "1",
};

function tokenize(text) {
  const tokens = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) {
      if (started || current) { tokens.push(current); current = ""; started = false; }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote) throw new Error("unterminated quote in shell command");
  if (started || current) tokens.push(current);
  return tokens;
}

function applyGrep(text, options) {
  let pattern = "";
  for (const option of options) {
    if (option === "-E") continue;
    else pattern = option;
  }
  const matcher = new RegExp(pattern);
  const lines = text.split(/\r?\n/).filter(line => matcher.test(line));
  return lines.length ? lines.join("\n") + "\n" : "";
}

function applyHead(text, args) {
  let count = 10;
  const tokens = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "-n") { count = Number(args[index + 1]); index++; continue; }
    const match = args[index].match(/^-(\d+)$/);
    if (match) { count = Number(match[1]); continue; }
    tokens.push(args[index]);
  }
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(0, count).join("\n") + (lines.length ? "\n" : "");
}

function meminfoTable(pid, name, pssKiB, rssKiB) {
  return `** MEMINFO in pid ${pid} [${name}] **
                   Pss  Private  Private  SwapPss      Rss
                 Total    Dirty    Clean    Dirty    Total
                ------   ------   ------   ------   ------
  Native Heap      5000     4000        0        0    12000
  Dalvik Heap      3000     2000      200        0     6000
                ------   ------   ------   ------   ------
                 TOTAL    ${pssKiB}    ${pssKiB - 6000}     1000        0    ${rssKiB}
       TOTAL SWAP PSS:     0

 App Summary
                       Pss(KB)                        Rss(KB)
                        ------                         ------
           Java Heap:     3000                           6000
         Native Heap:     5000                          12000
               TOTAL:    ${pssKiB}       TOTAL SWAP PSS:      0
`;
}

function meminfoTotals(pid, name, pssKiB, rssKiB) {
  return `** MEMINFO in pid ${pid} [${name}] **
  Native Heap      5000     4000        0        0    12000
        TOTAL PSS:   ${pssKiB}            TOTAL RSS:   ${rssKiB}       TOTAL SWAP PSS:     0
`;
}

function psRows(state) {
  const rows = [
    { user: "root", pid: 1, name: "init" },
    { user: "system", pid: 512, name: "surfaceflinger" },
  ];
  if (state.started) {
    // webview_zygote is a shared zygote process and must not be summed.
    rows.push({ user: "root", pid: 900, name: "webview_zygote" });
    rows.push({ user: "u0_a123", pid: state.mainPid, name: packageName });
    if (state.psCalls === 2) {
      rows.push({ user: "u0_a123", pid: state.mainPid + 1, name: `${packageName}:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0` });
    } else if (state.psCalls >= 3) {
      rows.push({ user: "u0_a123", pid: state.mainPid + 2, name: `${packageName}:sandboxed_process1:org.chromium.content.app.SandboxedProcessService0:0` });
    }
  }
  return rows;
}

function formatPs(rows, legacy) {
  if (legacy) {
    const lines = ["USER PID PPID VSIZE RSS WCHAN PC NAME"];
    for (const row of rows) lines.push(`${row.user} ${row.pid} 1 123456 45678 0 0 ${row.name}`);
    return lines.join("\n") + "\n";
  }
  const lines = ["USER PID NAME"];
  for (const row of rows) lines.push(`${row.user} ${row.pid} ${row.name}`);
  return lines.join("\n") + "\n";
}

function formatGfxinfo() {
  return `Applications Graphics Acceleration Info:
Uptime: 123456 Realtime: 123456

** Graphics info for pid 4100 [${packageName}] **

Stats since: 123456789ns
Total frames rendered: 1234
Janky frames: 123 (9.97%)
Janky frames (legacy): 100 (8.10%)
50th percentile: 5ms
90th percentile: 7ms
95th percentile: 9ms
99th percentile: 15ms
Number Missed Vsync: 2
Number High input latency: 0
Number Slow UI thread: 1
`;
}

function formatFrameStats() {
  return `Flags,FrameCompleted,FrameDeadline,FrameStartTime,FrameSyncStart,
0,123456789,123450000,123440000,123430000
0,140123456,140120000,140100000,140090000
`;
}

function formatLatency() {
  const deltasMs = [16.666, 16.666, 33.333, 16.666, 50.0];
  const times = [1_000_000_000];
  for (const delta of deltasMs) times.push(times[times.length - 1] + Math.round(delta * 1e6));
  const lines = ["16666666"];
  lines.push("0 0 0");
  for (const time of times) lines.push(`${time - 500000} ${time} ${time - 200000}`);
  lines.push("9223372036854775807 9223372036854775807 0");
  return lines.join("\n") + "\n";
}

function buildHarnessResult(state) {
  const pattern = [16.5, 16.6, 33.3, 50.2, 16.5, 12.0];
  const series = length => Array.from({ length }, (_, index) => pattern[index % pattern.length]);
  const scrollIntervals = series(60);
  const searchIntervals = series(60);
  const tabIntervals = series(60);
  const samples = Array.from({ length: 18 }, (_, index) => ({
    tab: ["status", "kasumi", "features", "hosts", "settings", "modules"][index % 6],
    syncMs: 4.2 + (index % 5) * 0.3,
    frameMs: 16.7 + (index % 3) * 0.1,
    returnReadyMs: index % 6 === 5 ? 120.4 : null,
  }));
  return {
    schema: 1,
    harness: "android-webview",
    startedAt: "2026-12-24T00:00:00.000Z",
    moduleCount: state.modules,
    pressureWaitMs: state.pressureWaitMs,
    userAgent: "Mozilla/5.0 (Linux; Android 15; sdk_gphone64_x86_64 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36",
    viewport: { innerWidth: 412.7, innerHeight: 800.3, devicePixelRatio: 2.625, screenWidth: 1080, screenHeight: 2400 },
    culling: {
      top: { moduleRows: 600, cullingModuleRows: 600, visibleModuleRows: 15, skippedModuleRows: 585 },
      after: { moduleRows: 600, cullingModuleRows: 600, visibleModuleRows: 14, skippedModuleRows: 586 },
    },
    moduleListReadyMs: 812.34,
    scroll: {
      steps: 60,
      frames: 60,
      p50Ms: 16.67,
      p95Ms: 33.33,
      p99Ms: 50.2,
      maxMs: 50.2,
      bottom: { moduleRows: 600, cullingModuleRows: 600, visibleModuleRows: 14, skippedModuleRows: 586 },
      frameIntervalsMs: scrollIntervals,
    },
    search: { queries: 16, totalMs: 245.6, maxFrameMs: 33.4, restoreMs: 180.2, rowsAfterRestore: 600 },
    tabSwitch: {
      samples,
      medianMs: 4.5,
      p95Ms: 5.4,
      frameMedianMs: 16.7,
      frameP95Ms: 16.9,
      returnReadyMedianMs: 120.4,
      frameIntervalsMs: tabIntervals,
    },
    frameIntervalsMs: {
      overall: series(360),
      modulesReady: series(60),
      scroll: scrollIntervals,
      search: searchIntervals,
      tabSwitch: tabIntervals,
    },
    longTasksMs: [12.5, 44.2, 18.3],
    jsHeap: { usedBytes: 12345678, totalBytes: 23456789, limitBytes: 345678901 },
    durationMs: 12345.6,
    finishedAt: "2026-12-24T00:00:12.345Z",
    error: null,
  };
}

async function emitHarnessResult() {
  const state = loadState();
  const value = "KAGAMI_ANDROID_RESULT " + JSON.stringify(buildHarnessResult(state));
  const chunkSize = 2500;
  const total = Math.max(1, Math.ceil(value.length / chunkSize));
  state.resultChunkCount = total;
  saveState(state);
  for (let index = 0; index < total; index++) {
    const line = `CHUNK ${index + 1}/${total} ${value.slice(index * chunkSize, (index + 1) * chunkSize)}`;
    if (index === 0 && line.length > 40) {
      // Send the first log line in two writes to exercise line buffering.
      const cut = Math.floor(line.length / 2);
      out(line.slice(0, cut));
      await delay(15);
      out(line.slice(cut) + "\n");
    } else {
      out(line + "\n");
    }
    if (index === 0 && total > 1) {
      await delay(10);
      out('EVENT RESUME_AFTER_PRESSURE {"waitedMs":3000}\n');
    }
    await delay(5);
  }
  await delay(10);
  out('EVENT complete {"error":false,"durationMs":1234.5}\n');
}

async function runLogcat() {
  out("--------- beginning of main\n");
  let emitted = 0;
  let active = false;
  let readyAt = 0;
  let trimCount = 0;
  let lastTrimAt = 0;
  let emittedResult = false;
  for (;;) {
    await delay(10);
    if (existsSync(eventsFile)) {
      const lines = readFileSync(eventsFile, "utf8").split("\n").filter(Boolean);
      while (emitted < lines.length) {
        let record;
        try { record = JSON.parse(lines[emitted]); } catch { break; }
        if (record.dueAt > Date.now()) break;
        emitted += 1;
        out(record.line + "\n");
        // Old trial lines stay in the log; only records after this trial's
        // marker count, matching measure-android.mjs marker filtering.
        if (record.line.startsWith("TRIAL_")) {
          active = true;
          readyAt = 0;
          trimCount = 0;
          lastTrimAt = 0;
          emittedResult = false;
          continue;
        }
        if (!active) continue;
        if (record.line.startsWith("EVENT READY_FOR_PRESSURE")) readyAt = Date.now();
        if (record.line.startsWith("TRIM ")) { trimCount += 1; lastTrimAt = Date.now(); }
      }
    }
    if (emittedResult || !active || !readyAt) continue;
    const now = Date.now();
    const decisionReady = trimCount >= 2 ? now - lastTrimAt >= 80
      : trimCount === 1 ? now - lastTrimAt >= TRIM_TIMEOUT_MS
        : now - readyAt >= NORMAL_COMPLETE_DELAY_MS;
    if (!decisionReady) continue;
    const state = loadState();
    if (state.mainMeminfoCalls < MEMINFO_TARGET) continue;
    emittedResult = true;
    await emitHarnessResult();
  }
}

function shellCommand(tokens, state) {
  const command = tokens[0];
  if (command === "getprop") {
    return { status: 0, stdout: `${props[tokens[1]] ?? ""}\n`, stderr: "" };
  }
  if (command === "log") {
    const marker = tokens[tokens.length - 1];
    emitEvent(marker);
    return { status: 0, stdout: "", stderr: "" };
  }
  if (command === "pm" && tokens[1] === "list") {
    return { status: 0, stdout: `package:${packageName}\n`, stderr: "" };
  }
  if (command === "pidof") {
    if (tokens[1] === packageName && state.started) return { status: 0, stdout: `${state.mainPid}\n`, stderr: "" };
    return { status: 1, stdout: "", stderr: "" };
  }
  if (command === "wm") {
    if (tokens[1] === "size") return { status: 0, stdout: "Physical size: 1080x2400\n", stderr: "" };
    if (tokens[1] === "density") return { status: 0, stdout: "Physical density: 420\n", stderr: "" };
    return { status: 1, stdout: "", stderr: "wm: unsupported" };
  }
  if (command === "ps") {
    if (process.env.FAKE_ADB_LEGACY_PS === "1" && tokens.includes("-o")) {
      return { status: 1, stdout: "", stderr: "ps: unknown option -o\n" };
    }
    if (state.started) {
      state.psCalls += 1;
      saveState(state);
    }
    const legacy = !tokens.includes("-o");
    return { status: 0, stdout: formatPs(psRows(state), legacy), stderr: "" };
  }
  if (command === "am") {
    if (tokens[1] === "force-stop") {
      state.started = false;
      state.psCalls = 0;
      state.mainMeminfoCalls = 0;
      saveState(state);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (tokens[1] === "start") {
      state.trial += 1;
      state.mainPid = 4000 + state.trial * 100;
      state.psCalls = 0;
      state.mainMeminfoCalls = 0;
      state.started = true;
      const modulesIndex = tokens.indexOf("modules");
      if (modulesIndex >= 0) state.modules = Number(tokens[modulesIndex + 1]) || state.modules;
      const waitIndex = tokens.indexOf("pressureWaitMs");
      if (waitIndex >= 0) state.pressureWaitMs = Number(tokens[waitIndex + 1]) || state.pressureWaitMs;
      saveState(state);
      emitEvent(`EVENT BOOT {"moduleCount":${state.modules},"pressureWaitMs":${state.pressureWaitMs}}`);
      emitEvent(`EVENT READY_FOR_PRESSURE {"moduleListReadyMs":812.34,"moduleRows":600}`, READY_DELAY_MS);
      return { status: 0, stdout: `Starting: Intent { cmp=${packageName}/.MainActivity (has extras) }\n`, stderr: "" };
    }
    if (tokens[1] === "send-trim-memory") {
      const pid = Number(tokens[2]);
      if (!state.started || pid !== state.mainPid) {
        return { status: 1, stdout: "", stderr: `Error: pid ${tokens[2]} is not the harness process\n` };
      }
      const level = tokens[3] === "COMPLETE" ? 80 : tokens[3] === "RUNNING_LOW" ? 10 : Number(tokens[3]);
      emitEvent(`TRIM ${level}`);
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: `am: unsupported command ${tokens.slice(1).join(" ")}` };
  }
  if (command === "dumpsys") {
    const service = tokens[1];
    if (service === "meminfo") {
      const pid = Number(tokens[2]);
      if (state.started && pid === state.mainPid) {
        state.mainMeminfoCalls += 1;
        saveState(state);
        return { status: 0, stdout: meminfoTable(pid, packageName, 21000, 42000), stderr: "" };
      }
      if (state.started && pid === state.mainPid + 1) {
        if (state.psCalls >= 3) return { status: 0, stdout: `No process found for: ${pid}\n`, stderr: "" };
        return { status: 0, stdout: meminfoTotals(pid, `${packageName}:sandboxed_process0`, 9000, 14000), stderr: "" };
      }
      if (state.started && pid === state.mainPid + 2) {
        if (state.psCalls < 3) return { status: 0, stdout: `No process found for: ${pid}\n`, stderr: "" };
        return { status: 0, stdout: meminfoTotals(pid, `${packageName}:sandboxed_process1`, 17000, 28000), stderr: "" };
      }
      if (state.started && pid === 900) {
        return { status: 0, stdout: meminfoTable(pid, "webview_zygote", 5000, 8000), stderr: "" };
      }
      return { status: 0, stdout: `No process found for: ${pid}\n`, stderr: "" };
    }
    if (service === "webviewupdate") {
      return {
        status: 0,
        stdout: `Current WebView package (name, version): (com.google.android.webview, 131.0.6778.135)
Minimum WebView version code: 123456789
Number of relros: 0
`,
        stderr: "",
      };
    }
    if (service === "package") {
      if (tokens[2] === packageName) {
        return {
          status: 0,
          stdout: `Packages:
  Package [${packageName}] (abc123):
    userId=10123
    pkg=Package{def456 ${packageName}}
    versionCode=1 minSdk=26 targetSdk=35
    versionName=1.0
`,
          stderr: "",
        };
      }
      if (tokens[2] === "com.google.android.webview") {
        return { status: 0, stdout: "Packages:\n    versionName=131.0.6778.135\n", stderr: "" };
      }
      return { status: 0, stdout: `Unable to find package: ${tokens[2]}\n`, stderr: "" };
    }
    if (service === "display") {
      return {
        status: 0,
        stdout: `Display Devices:
  DisplayDeviceInfo "Built-in Screen":
    supportedModes=[{id=1, width=1080, height=2400, fps=90.0}]
    mRefreshRate=90.0
    renderFrameRate=90.0
`,
        stderr: "",
      };
    }
    if (service === "battery") {
      return {
        status: 0,
        stdout: `Current Battery Service state:
  AC powered: false
  USB powered: true
  status: 2
  health: 2
  present: true
  level: 87
  temperature: 298
  voltage: 4150
`,
        stderr: "",
      };
    }
    if (service === "power") {
      return {
        status: 0,
        stdout: `POWER MANAGER (dumpsys power)
  mWakefulness=Awake
  mHoldingDisplaySuspendBlocker=true
`,
        stderr: "",
      };
    }
    if (service === "thermalservice") {
      return {
        status: 0,
        stdout: `Thermal Status: 0
Thermal Service:
  IsStatusOverride: false
  Temperature: 29.8 C
`,
        stderr: "",
      };
    }
    if (service === "gfxinfo") {
      const mode = tokens[3];
      if (mode === "reset") return { status: 0, stdout: "Reset gfxinfo stats\n", stderr: "" };
      if (mode === "framestats") return { status: 0, stdout: formatFrameStats(), stderr: "" };
      if (tokens[2] === packageName) return { status: 0, stdout: formatGfxinfo(), stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    }
    if (service === "SurfaceFlinger") {
      if (tokens[2] === "--list") {
        return {
          status: 0,
          stdout: `com.kagami.webui.perf/com.kagami.webui.perf.MainActivity#0
NavigationBar0#0
${surfaceLayer}
StatusBar#0
`,
          stderr: "",
        };
      }
      if (tokens[2] === "--latency") {
        if (tokens[3] !== surfaceLayer) {
          return { status: 0, stdout: "0\n", stderr: "" };
        }
        return { status: 0, stdout: formatLatency(), stderr: "" };
      }
      return { status: 1, stdout: "", stderr: "SurfaceFlinger: unsupported arguments" };
    }
    return { status: 1, stdout: "", stderr: `dumpsys: unhandled service ${service}` };
  }
  return { status: 1, stdout: "", stderr: `fake-adb: unhandled shell command: ${tokens.join(" ")}` };
}

function runShell(commandText, state) {
  const tokens = tokenize(commandText);
  const parts = [];
  let current = [];
  for (const token of tokens) {
    if (token === "|") { parts.push(current); current = []; } else current.push(token);
  }
  parts.push(current);
  const first = shellCommand(parts[0], state);
  let text = first.stdout;
  for (let index = 1; index < parts.length; index++) {
    const part = parts[index];
    if (part[0] === "grep") text = applyGrep(text, part.slice(1));
    else if (part[0] === "head") text = applyHead(text, part.slice(1));
    else throw new Error(`fake-adb: unhandled pipe ${part.join(" ")}`);
  }
  return { status: first.status, stdout: text, stderr: first.stderr };
}

export async function main(argv) {
  const args = [...argv];
  let serial = "";
  if (args[0] === "-s") {
    serial = args[1] || "";
    args.splice(0, 2);
  }
  const state = loadState();
  if (serial && serial !== state.serial) {
    process.stderr.write(`error: device '${serial}' not found\n`);
    return 1;
  }
  const command = args[0];
  if (command === "version") {
    out("Android Debug Bridge version 1.0.41\nVersion 35.0.0-13193331\n");
    return 0;
  }
  if (command === "get-serialno") {
    out(`${state.serial}\n`);
    return 0;
  }
  if (command === "devices") {
    if (process.env.FAKE_ADB_OFFLINE === "1") {
      out("List of devices attached\n\n");
      return 0;
    }
    out(`List of devices attached\n${state.serial}          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1\n`);
    return 0;
  }
  if (command === "install") {
    const apk = args[args.length - 1];
    if (!args.includes("-r") || !existsSync(apk)) {
      process.stderr.write(`Performing Streamed Install\nadb: failed to stat ${apk}: No such file or directory\n`);
      return 1;
    }
    out("Performing Streamed Install\nSuccess\n");
    return 0;
  }
  if (command === "logcat") {
    if (args.includes("-c")) {
      if (existsSync(eventsFile)) writeFileSync(eventsFile, "");
      out("");
      return 0;
    }
    await runLogcat();
    return 0;
  }
  if (command === "shell") {
    const commandText = args.slice(1).join(" ");
    const result = runShell(commandText, state);
    if (result.stdout) out(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    return result.status;
  }
  process.stderr.write(`fake-adb: unknown adb command: ${args.join(" ")}\n`);
  return 1;
}
