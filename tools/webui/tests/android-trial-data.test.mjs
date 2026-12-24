/* SPDX-License-Identifier: Apache-2.0 */
import test from "node:test";
import assert from "node:assert/strict";
import { createTrialLog, displayRefreshRate, parseHarnessResult, parseMemInfo, summarizeMemory } from "../android/trial-data.mjs";

test("only this Android trial contributes events, chunks and trims", () => {
  const { handleLine, state } = createTrialLog("TRIAL_new");
  for (const line of [
    "TRIAL_old", "TRIM 80", 'CHUNK 1/1 {"old":true}', "EVENT complete",
    "TRIAL_new\r", "EVENT READY_FOR_PRESSURE", "TRIM 10",
    'CHUNK 2/2 RESULT {"moduleCount":600}', "CHUNK 1/2 KAGAMI_ANDROID_", "EVENT complete",
  ]) handleLine(line);
  assert.equal(state.error, null);
  assert.deepEqual(state.events.map(event => event.name), ["READY_FOR_PRESSURE", "complete"]);
  assert.deepEqual(state.trims, [10]);
  assert.deepEqual(parseHarnessResult(state.resultText), { moduleCount: 600 });
  assert.deepEqual(parseHarnessResult('{"error":null}'), { error: null });
  assert.throws(() => parseHarnessResult('unexpected {"error":null}'));
});

test("android log reader rejects missing, inconsistent, duplicate and out-of-range chunks", () => {
  for (const chunks of [
    ["CHUNK 1/2 a"], ["CHUNK 1/2 a", "CHUNK 2/3 b"], ["CHUNK 1/2 a", "CHUNK 1/2 b"],
    ["CHUNK 0/1 a"], ["CHUNK 2/1 a"],
  ]) {
    const { handleLine, state } = createTrialLog("start");
    for (const line of ["start", ...chunks, "EVENT complete"]) handleLine(line);
    assert.ok(state.error);
    assert.equal(state.resultText, null);
  }
});

test("display refresh uses rendering rate before panel modes and understands fps= output", () => {
  assert.equal(displayRefreshRate("fps=120\nrenderFrameRate 89.9"), 89.9);
  assert.equal(displayRefreshRate("supportedModes [{fps=60}], renderFrameRate=120"), 120);
  assert.equal(displayRefreshRate("supportedModes [{fps=60}]\nmRefreshRate=120.0"), 120);
  assert.equal(displayRefreshRate("DisplayDeviceInfo{fps=90.0}"), 90);
  assert.equal(displayRefreshRate("supportedModes [{fps=60}, {fps=120}]"), null);
  assert.equal(displayRefreshRate("renderFrameRate=0"), null);
});

test("dumpsys meminfo prefers labeled totals and distinguishes RSS from legacy heap columns", () => {
  const oldTable = "   Pss Private Private SwapPss Heap Heap Heap\n   TOTAL 101 20 10 0 456 222 234\n";
  assert.deepEqual(parseMemInfo(oldTable), { pssKiB: 101, rssKiB: null });
  assert.deepEqual(parseMemInfo(oldTable.replace("SwapPss Heap", "SwapPss Rss")), { pssKiB: 101, rssKiB: 456 });
  assert.deepEqual(parseMemInfo(oldTable + " TOTAL PSS: 102 TOTAL RSS: 228"), { pssKiB: 102, rssKiB: 228 });
  assert.deepEqual(parseMemInfo("No process found"), { pssKiB: null, rssKiB: null });
});

test("Android memory summaries retain raw samples and independent last valid values", () => {
  const samples = [
    { totalRssKiB: 800, totalPssKiB: 580 },
    { totalRssKiB: 735, totalPssKiB: null },
  ];
  assert.deepEqual(summarizeMemory(samples), {
    sampleCount: 2, samples, first: samples[0], peakRssKiB: 800, finalRssKiB: 735, peakPssKiB: 580, finalPssKiB: 580,
  });
  assert.equal(summarizeMemory([]).peakRssKiB, null);
});
