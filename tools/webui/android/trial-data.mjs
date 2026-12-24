/* SPDX-License-Identifier: Apache-2.0 */

// The Android bridge splits a tagged result into 2,500-character log lines.
// Read only records after this trial's marker, without clearing system logs.
export const perfTag = "KAGAMI_ANDROID_PERF";

export function createTrialLog(marker) {
  const state = { events: [], resultText: null, trims: [], lines: [], error: null, displayRefreshRate: null };
  const chunks = new Map();
  let started = false;
  let total;
  function handleLine(rawLine) {
    const line = rawLine.replace(/\r$/, "");
    if (!started) {
      started = line.trim() === marker;
      return;
    }
    if (!line || line.startsWith("---------") || state.error) return;
    state.lines.push(line);
    if (state.lines.length > 300) state.lines.shift();
    const chunk = line.match(/^CHUNK (\d+)\/(\d+) (.*)$/);
    if (chunk) {
      const index = Number(chunk[1]);
      const count = Number(chunk[2]);
      total ??= count;
      if (!Number.isSafeInteger(count) || count !== total || index < 1 || index > count || chunks.has(index)) {
        state.error = "Invalid or duplicate harness chunk " + chunk[1] + "/" + chunk[2];
        return;
      }
      chunks.set(index, chunk[3]);
      if (chunks.size === total) {
        state.resultText = Array.from({ length: total }, (_, i) => chunks.get(i + 1)).join("");
      }
      return;
    }
    // events.log receives the whole result line without logcat chunk splitting.
    if (line.startsWith("KAGAMI_ANDROID_RESULT ")) {
      state.resultText = line;
      return;
    }
    const display = line.match(/^DISPLAY mode=\d+ refreshRate=([\d.]+)/);
    if (display) state.displayRefreshRate = Number(display[1]);
    const trim = line.match(/^TRIM (\d+)/);
    if (trim) state.trims.push(Number(trim[1]));
    const event = line.match(/^EVENT (\S+)(?: (.*))?$/);
    if (event) {
      state.events.push({ name: event[1], detail: event[2] || "", at: Date.now() });
      if (event[1] === "complete" && !state.resultText) state.error = "Incomplete harness result";
    }
  }
  return { state, handleLine };
}

export function parseHarnessResult(text) {
  // android-runner.mjs adds the prefix before MainActivity splits the line.
  const result = JSON.parse(text.replace(/^KAGAMI_ANDROID_RESULT /, ""));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Expected a harness result object");
  return result;
}

export function displayRefreshRate(text) {
  // A display dump may also enumerate inactive 60/90/120 Hz modes.
  const lines = text.split(/\r?\n/);
  const active = lines.map(line => line.split(/\bsupportedModes\b/i, 1)[0]);
  for (const [source, pattern] of [
    [lines, /\brenderFrameRate\s*[:=]?\s*(\d+(?:\.\d+)?)/i],
    [lines, /\bmRefreshRate\s*=\s*(\d+(?:\.\d+)?)/i],
    [active, /\bfps\s*=\s*(\d+(?:\.\d+)?)/i],
    [active, /\b(\d+(?:\.\d+)?)\s*fps\b/i],
  ]) {
    for (const line of source) {
      const value = Number(line.match(pattern)?.[1]);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return null;
}

export function parseMemInfo(text) {
  const pss = text.match(/TOTAL PSS:\s*(\d+)/i);
  const rss = text.match(/TOTAL RSS:\s*(\d+)/i);
  const total = text.match(/^[ \t]*TOTAL[ \t]+(\d+[^\r\n]*)/mi)?.[1].trim().split(/\s+/);
  // Older Android tables put Heap Size where newer releases show RSS.
  // Only fall back to a positional RSS value if the header identifies it.
  const columns = text.match(/^[ \t]*(Pss[ \t]+Private[^\r\n]*)/mi)?.[1].trim().split(/\s+/);
  const rssColumn = columns?.findIndex(column => /^rss$/i.test(column));
  const rssValue = rss?.[1] ?? total?.[rssColumn];
  return {
    pssKiB: pss ? Number(pss[1]) : total ? Number(total[0]) : null,
    rssKiB: /^\d+$/.test(rssValue) ? Number(rssValue) : null,
  };
}

export function summarizeMemory(samples) {
  let peakRssKiB = null, peakPssKiB = null, finalRssKiB = null, finalPssKiB = null;
  for (const { totalRssKiB, totalPssKiB } of samples) {
    if (Number.isFinite(totalRssKiB)) {
      finalRssKiB = totalRssKiB;
      peakRssKiB = Math.max(peakRssKiB ?? 0, totalRssKiB);
    }
    if (Number.isFinite(totalPssKiB)) {
      finalPssKiB = totalPssKiB;
      peakPssKiB = Math.max(peakPssKiB ?? 0, totalPssKiB);
    }
  }
  return { sampleCount: samples.length, first: samples[0] ?? null, peakRssKiB, peakPssKiB, finalRssKiB, finalPssKiB, samples };
}
