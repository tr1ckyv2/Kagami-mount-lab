/* SPDX-License-Identifier: Apache-2.0 */
// End-to-end checks for tools/webui/android/measure-android.mjs against a fake
// adb device. These tests cover logcat CHUNK splitting, meminfo parsing,
// WebView renderer process discovery, gfxinfo and SurfaceFlinger collection,
// but they are not real Android WebView measurements.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const measureScript = path.join(here, "../android/measure-android.mjs");
const hookUrl = pathToFileURL(path.join(here, "android-fake-adb-hook.mjs")).href;
const surfaceLayer = "SurfaceView[com.kagami.webui.perf/com.kagami.webui.perf.MainActivity](BLAST)#0";

function runMeasure(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [measureScript, ...args], {
      cwd: root,
      env: {
        ...process.env,
        ADB: process.execPath,
        NODE_OPTIONS: `--import ${hookUrl}`,
        ANDROID_SERIAL: "",
        ...env,
      },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`measure-android.mjs timed out\nstderr: ${stderr}`));
    }, 90000);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

async function makeTemp() {
  const temp = await mkdtemp(path.join(os.tmpdir(), "kagami-android-measure-"));
  const stateDir = path.join(temp, "state");
  await mkdir(stateDir, { recursive: true });
  return {
    temp,
    stateDir,
    rawDir: path.join(temp, "raw"),
    outputPath: path.join(temp, "result.json"),
  };
}

function measureArgs(fixture, extra = []) {
  return [
    "--modes", "normal,pressure",
    "--trials", "1",
    "--modules", "600",
    "--pressure-wait-ms", "50",
    "--sample-ms", "25",
    "--cooldown-ms", "10",
    "--timeout-ms", "60000",
    "--output", fixture.outputPath,
    "--raw-dir", fixture.rawDir,
    ...extra,
  ];
}

test("measure-android.mjs end-to-end with a fake adb device", async () => {
  const fixture = await makeTemp();
  try {
    const result = await runMeasure(measureArgs(fixture), { FAKE_ADB_STATE: fixture.stateDir });
    assert.equal(result.status, 0, `measure failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /Using Android device emulator-5554/);

    const output = JSON.parse(result.stdout);
    const fromFile = JSON.parse(await readFile(fixture.outputPath, "utf8"));
    assert.deepEqual(fromFile, output);

    // Device metadata, including the WebView package line with a "(name, version):" prefix.
    assert.equal(output.schema, 1);
    assert.equal(output.fixture.modules, 600);
    assert.deepEqual(output.fixture.modes, ["normal", "pressure"]);
    assert.equal(output.device.serial, "emulator-5554");
    assert.match(output.device.adbVersion, /1\.0\.41/);
    assert.equal(output.device.build["ro.product.model"], "sdk_gphone64_x86_64");
    assert.equal(output.device.build["ro.build.version.sdk"], "35");
    assert.equal(output.device.webview.version, "com.google.android.webview 131.0.6778.135");
    assert.equal(output.device.webview.currentPackageLine, "Current WebView package (name, version): (com.google.android.webview, 131.0.6778.135)");
    assert.equal(output.device.display.refreshRateHz, 90);
    assert.deepEqual(output.device.display.size, ["Physical size: 1080x2400"]);
    assert.equal(output.device.battery.level, 87);
    assert.equal(output.device.battery.temperature, 298);
    assert.equal(output.device.app.versionName, "1.0");
    assert.ok(output.device.power.some(line => line.includes("mWakefulness=Awake")));

    assert.equal(output.trials.length, 2);
    const normal = output.trials.find(trial => trial.mode === "normal");
    const pressure = output.trials.find(trial => trial.mode === "pressure");
    assert.ok(normal && pressure, "both modes should produce one trial");

    for (const [trial, mainPid] of [[normal, 4100], [pressure, 4200]]) {
      assert.equal(trial.mainPid, mainPid);
      // Renderer A starts after READY, renderer B replaces it mid-trial; the
      // shared webview_zygote must never be counted as an app renderer.
      assert.deepEqual([...trial.rendererPids].sort((a, b) => a - b), [mainPid + 1, mainPid + 2]);
      assert.equal(trial.rendererPids.includes(900), false);

      // Multi-chunk logcat result was reassembled and JSON parsed.
      assert.equal(trial.harnessResult.moduleCount, 600);
      assert.equal(trial.harnessResult.error, null);
      assert.equal(trial.harnessResult.moduleListReadyMs, 812.34);
      assert.equal(trial.harnessResult.search.rowsAfterRestore, 600);
      assert.equal(trial.harnessResult.tabSwitch.samples.length, 18);
      assert.equal(trial.harnessResult.scroll.bottom.skippedModuleRows, 586);

      // Frame stats use the 90 Hz refresh rate from dumpsys display.
      assert.equal(trial.frameStats.refreshRateHz, 90);
      assert.ok(Math.abs(trial.frameStats.slowThresholdMs - 1500 / 90) < 1e-9);
      const overall = trial.frameStats.sections.overall;
      assert.equal(overall.frames, 360);
      assert.equal(overall.p50Ms, 16.5);
      assert.equal(overall.p95Ms, 50.2);
      assert.equal(overall.p99Ms, 50.2);
      assert.equal(overall.maxMs, 50.2);
      assert.equal(overall.slowFrames, 120);
      assert.equal(overall.slowPercent, 33.33);
      assert.equal(overall.over50MsFrames, 60);

      // Memory: main 21000/42000, renderer B 17000/28000; renderer A is gone
      // by the final sample and webview_zygote (5000/8000) is excluded.
      assert.equal(trial.memory.peakPssKiB, 38000);
      assert.equal(trial.memory.peakRssKiB, 70000);
      assert.equal(trial.memory.finalPssKiB, 38000);
      assert.equal(trial.memory.finalRssKiB, 70000);
      assert.ok(trial.memory.samples.length >= 7, `expected at least 7 memory samples, got ${trial.memory.samples.length}`);
      assert.equal(trial.memory.sampleCount, trial.memory.samples.length);
      for (const sample of trial.memory.samples) {
        const pss = sample.processes.reduce((sum, process) => sum + process.pssKiB, 0);
        const rss = sample.processes.reduce((sum, process) => sum + process.rssKiB, 0);
        assert.equal(sample.totalPssKiB, pss);
        assert.equal(sample.totalRssKiB, rss);
        assert.equal(sample.processes.some(process => process.pid === 900), false, "webview_zygote must not be sampled");
      }
      assert.ok(trial.memory.samples.some(sample => sample.processes.some(process =>
        process.pid === mainPid && process.pssKiB === 21000 && process.rssKiB === 42000)));
      assert.ok(trial.memory.samples.some(sample => sample.processes.some(process =>
        process.pid === mainPid + 2 && process.pssKiB === 17000 && process.rssKiB === 28000)));
      const finalSample = trial.memory.samples[trial.memory.samples.length - 1];
      assert.deepEqual([...finalSample.pids].sort((a, b) => a - b), [mainPid, mainPid + 2]);

      // gfxinfo summary and raw framestats files.
      assert.equal(trial.gfxinfo.available, true);
      assert.equal(trial.gfxinfo.totalFrames, 1234);
      assert.equal(trial.gfxinfo.jankyFrames, 123);
      assert.equal(trial.gfxinfo.jankyPercent, 9.97);
      assert.equal(trial.gfxinfo.p50Ms, 5);
      assert.equal(trial.gfxinfo.p90Ms, 7);
      assert.equal(trial.gfxinfo.p95Ms, 9);
      assert.equal(trial.gfxinfo.p99Ms, 15);
      assert.match(await readFile(path.join(fixture.rawDir, trial.rawFiles.gfxinfo), "utf8"), /Total frames rendered: 1234/);
      assert.match(await readFile(path.join(fixture.rawDir, trial.rawFiles.framestats), "utf8"), /^Flags,FrameCompleted/m);

      // SurfaceFlinger layer selection, quoted --latency lookup and timestamp parsing.
      assert.equal(trial.surfaceFlinger.available, true);
      assert.equal(trial.surfaceFlinger.layer, surfaceLayer);
      assert.equal(trial.surfaceFlinger.refreshPeriodNs, 16666666);
      assert.equal(trial.surfaceFlinger.samples, 5);
      assert.equal(trial.surfaceFlinger.p50Ms, 16.67);
      assert.equal(trial.surfaceFlinger.p95Ms, 50);
      assert.equal(trial.surfaceFlinger.maxMs, 50);
      const rawSurface = JSON.parse(await readFile(path.join(fixture.rawDir, trial.rawFiles.surfaceFlinger), "utf8"));
      assert.equal(rawSurface.layer, surfaceLayer);

      assert.equal(trial.warnings.some(warning => /No TRIM/.test(warning)), false);
      assert.ok(trial.warnings.some(warning => /Observed rAF cadence/.test(warning)),
        "the fake 60 Hz frame cadence is reported against its 90 Hz display mode");
    }

    // Pressure trims reached the harness; normal mode sent none.
    assert.deepEqual(normal.trims, []);
    assert.deepEqual(normal.trimResults, []);
    assert.deepEqual(pressure.trims, [80, 10]);
    assert.deepEqual(pressure.trimResults.map(entry => entry.level), ["COMPLETE", "RUNNING_LOW"]);
    assert.ok(pressure.trimResults.every(entry => entry.status === 0));

    // Summary aggregates per-trial metrics.
    assert.equal(output.summary.normal.overallFrameP95Ms.median, 50.2);
    assert.equal(output.summary.pressure.overallFrameP95Ms.median, 50.2);
    assert.equal(output.summary.normal.peakPssKiB.median, 38000);
    assert.equal(output.summary.pressure.peakRssKiB.median, 70000);
    assert.equal(output.summary.normal.gfxinfoTotalFrames.median, 1234);
    assert.equal(output.summary.pressure.surfaceFlingerP95Ms.median, 50);

    // Confirm the fake really split the result across multiple logcat chunks.
    const fakeState = JSON.parse(await readFile(path.join(fixture.stateDir, "state.json"), "utf8"));
    assert.ok(fakeState.resultChunkCount >= 2, `expected multi-chunk logcat result, got ${fakeState.resultChunkCount}`);
  } finally {
    await rm(fixture.temp, { recursive: true, force: true });
  }
});

test("measure-android.mjs falls back to legacy ps output for renderer discovery", async () => {
  const fixture = await makeTemp();
  try {
    const result = await runMeasure([
      "--modes", "normal",
      "--trials", "1",
      "--modules", "600",
      "--pressure-wait-ms", "50",
      "--sample-ms", "25",
      "--cooldown-ms", "10",
      "--timeout-ms", "60000",
      "--raw-dir", fixture.rawDir,
    ], { FAKE_ADB_STATE: fixture.stateDir, FAKE_ADB_LEGACY_PS: "1" });
    assert.equal(result.status, 0, `measure failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    const output = JSON.parse(result.stdout);
    const trial = output.trials[0];
    assert.equal(trial.mainPid, 4100);
    assert.deepEqual([...trial.rendererPids].sort((a, b) => a - b), [4101, 4102]);
    assert.equal(trial.rendererPids.includes(900), false);
    assert.equal(trial.memory.peakPssKiB, 38000);
    assert.equal(trial.memory.peakRssKiB, 70000);
    assert.equal(trial.gfxinfo.totalFrames, 1234);
  } finally {
    await rm(fixture.temp, { recursive: true, force: true });
  }
});

test("measure-android.mjs exits with code 2 when no device is online", async () => {
  const fixture = await makeTemp();
  try {
    const result = await runMeasure([
      "--modes", "normal",
      "--trials", "1",
      "--modules", "600",
      "--sample-ms", "25",
      "--cooldown-ms", "10",
      "--timeout-ms", "5000",
      "--raw-dir", fixture.rawDir,
    ], { FAKE_ADB_STATE: fixture.stateDir, FAKE_ADB_OFFLINE: "1" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /No online Android device or emulator/);
  } finally {
    await rm(fixture.temp, { recursive: true, force: true });
  }
});
