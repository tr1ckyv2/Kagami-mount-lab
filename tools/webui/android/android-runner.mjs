/* SPDX-License-Identifier: Apache-2.0 */
// Runs inside the Android WebView test page. It drives the same long-list,
// search and tab-switch sequence as tools/webui/perf.mjs, measures frame
// intervals with requestAnimationFrame and reports through the Android bridge.
// Host RSS/PSS and compositor data are collected separately with adb.

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : value;

function percentile(values, quantile) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)];
}

function frameSummary(values) {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return { frames: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null };
  return {
    frames: finite.length,
    p50Ms: round(percentile(finite, 0.5)),
    p95Ms: round(percentile(finite, 0.95)),
    p99Ms: round(percentile(finite, 0.99)),
    maxMs: round(Math.max(...finite)),
  };
}

function event(name, detail) {
  const bridge = globalThis.AndroidPerf;
  if (bridge?.event) bridge.event(name, detail ? JSON.stringify(detail) : "");
  else console.log("KAGAMI_ANDROID_EVENT", name, detail || "");
}

function logLine(line) {
  const bridge = globalThis.AndroidPerf;
  if (bridge?.logLine) bridge.logLine(line);
  else console.log(line);
}

async function waitFor(check, timeoutMs, label) {
  const started = performance.now();
  for (;;) {
    let value = null;
    try { value = check(); } catch (error) { value = null; }
    if (value) return value;
    if (performance.now() - started > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await defaultSleep(20);
  }
}

const raf = () => new Promise(resolve => requestAnimationFrame(resolve));
const settleFrames = async () => { await raf(); await raf(); };

function rowsReady(expected) {
  const rows = document.querySelectorAll("#module-results .module-row");
  const list = document.querySelector("#module-results .row-list");
  if (rows.length !== expected) return null;
  if (list && list.getAttribute("aria-busy") === "false") return rows;
  if (!list) return rows;
  return null;
}

function cullingSnapshot() {
  const isCulling = element => getComputedStyle(element).contentVisibility === "auto";
  const isSkipped = element => {
    if (!isCulling(element)) return false;
    const content = element.querySelector(".row-copy, .row-heading") || element.firstElementChild || element;
    if (typeof content.checkVisibility !== "function") return false;
    try { return !content.checkVisibility({ contentVisibilityAuto: true }); }
    catch { return false; }
  };
  const rows = [...document.querySelectorAll("#module-results .module-row")];
  return {
    moduleRows: rows.length,
    cullingModuleRows: rows.filter(isCulling).length,
    visibleModuleRows: rows.filter(element => !isSkipped(element)).length,
    skippedModuleRows: rows.filter(isSkipped).length,
  };
}

async function openModules(expected) {
  const menu = document.querySelector('[data-action="menu"]');
  if (menu) menu.click();
  const started = performance.now();
  const button = document.querySelector('.side-nav [data-tab="modules"]');
  if (!button) throw new Error("Modules navigation button was not found");
  button.click();
  await waitFor(() => rowsReady(expected), 60000, `${expected} module rows`);
  await settleFrames();
  return performance.now() - started;
}

async function scrollModules(probe) {
  const scroller = document.querySelector(".workspace");
  if (!scroller) throw new Error("Workspace scroller was not found");
  const startIndex = probe.count();
  const steps = 30;
  const passes = 2;
  let bottom = null;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 1; i <= steps; i++) {
      const max = scroller.scrollHeight - scroller.clientHeight;
      scroller.scrollTop = pass === 0 ? max * i / steps : max * (1 - i / steps);
      await raf();
    }
    if (pass === 0) bottom = cullingSnapshot();
  }
  const intervals = probe.slice(startIndex);
  return {
    steps: steps * passes,
    ...frameSummary(intervals),
    bottom,
    frameIntervalsMs: intervals.map(value => round(value)),
  };
}

async function searchModules(expected) {
  const queries = ["d", "dr", "dri", "driv", "drive", "driver", "driver ", "driver 1", "driver 1", "driver ", "driver", "driv", "dri", "dr", "d", ""];
  const input = document.querySelector('[data-field="module-search"]');
  if (!input) throw new Error("Module search field was not found");
  const queryFrames = [];
  for (const value of queries) {
    const started = performance.now();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await raf();
    queryFrames.push(performance.now() - started);
  }
  const restoreStarted = performance.now();
  await waitFor(() => rowsReady(expected), 60000, `${expected} rows after clearing search`);
  const restoreMs = performance.now() - restoreStarted;
  return {
    queries: queries.length,
    totalMs: queryFrames.reduce((sum, value) => sum + value, 0),
    maxFrameMs: Math.max(...queryFrames),
    restoreMs,
    rowsAfterRestore: document.querySelectorAll("#module-results .module-row").length,
  };
}

async function switchTabs(probe, expected) {
  const order = ["status", "kasumi", "features", "hosts", "settings", "modules"];
  const samples = [];
  const startIndex = probe.count();
  for (let roundIndex = 0; roundIndex < 3; roundIndex++) {
    for (const tab of order) {
      const menu = document.querySelector('[data-action="menu"]');
      if (menu) menu.click();
      const button = document.querySelector(`.side-nav [data-tab="${tab}"]`);
      if (!button) throw new Error(`Navigation button not found for ${tab}`);
      const started = performance.now();
      button.click();
      document.getElementById("page-content").getBoundingClientRect();
      const syncMs = performance.now() - started;
      await raf();
      const frameMs = performance.now() - started;
      let returnReadyMs = null;
      if (tab === "modules") {
        const waitStarted = performance.now();
        await waitFor(() => rowsReady(expected), 60000, "Modules return rows");
        returnReadyMs = performance.now() - waitStarted;
      }
      samples.push({ tab, syncMs: round(syncMs), frameMs: round(frameMs), returnReadyMs: round(returnReadyMs) });
      await waitFor(() => !document.querySelector('[data-action="refresh"]')?.disabled, 15000, "refresh idle");
    }
  }
  const syncValues = samples.map(sample => sample.syncMs);
  const frameValues = samples.map(sample => sample.frameMs);
  const returnValues = samples.map(sample => sample.returnReadyMs).filter(Number.isFinite);
  const intervals = probe.slice(startIndex);
  return {
    samples,
    medianMs: round(percentile(syncValues, 0.5)),
    p95Ms: round(percentile(syncValues, 0.95)),
    frameMedianMs: round(percentile(frameValues, 0.5)),
    frameP95Ms: round(percentile(frameValues, 0.95)),
    returnReadyMedianMs: returnValues.length ? round(percentile(returnValues, 0.5)) : null,
    frameIntervalsMs: intervals.map(value => round(value)),
  };
}

function createFrameProbe() {
  return {
    intervals: [],
    active: false,
    last: null,
    rafId: 0,
    start() {
      if (this.active) return;
      this.active = true;
      this.last = null;
      const tick = time => {
        if (!this.active) return;
        if (this.last !== null) this.intervals.push(time - this.last);
        this.last = time;
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    },
    stop() {
      this.active = false;
      cancelAnimationFrame(this.rafId);
      this.last = null;
    },
    count() { return this.intervals.length; },
    slice(startIndex) { return this.intervals.slice(startIndex); },
  };
}

export async function runAndroidPerf(options = {}) {
  const params = new URLSearchParams(location.search);
  const moduleCount = Number(options.modules || params.get("modules") || 600);
  const pressureWaitMs = Math.max(0, Number(options.pressureWaitMs ?? params.get("pressureWaitMs") ?? 3000));
  const startedAt = new Date().toISOString();
  const result = {
    schema: 1,
    harness: "android-webview",
    startedAt,
    moduleCount,
    pressureWaitMs,
    userAgent: navigator.userAgent,
    viewport: {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
      screenWidth: screen.width,
      screenHeight: screen.height,
    },
    culling: {},
    scroll: null,
    search: null,
    tabSwitch: null,
    frameIntervalsMs: {},
    frameStats: {},
    longTasksMs: [],
    jsHeap: null,
    durationMs: null,
    error: null,
  };
  const probe = createFrameProbe();
  let observer = null;
  try {
    globalThis.__kagamiAndroidPerfResult = null;
    event("BOOT", { moduleCount, pressureWaitMs });
    await waitFor(() => document.querySelector('[data-action="menu"]') && document.getElementById("page-content"), 60000, "app shell");
    try {
      if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes("longtask")) {
        observer = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) result.longTasksMs.push(round(entry.duration));
        });
        observer.observe({ type: "longtask", buffered: false });
      }
    } catch { observer = null; }
    probe.start();
    const moduleStart = probe.count();
    result.moduleListReadyMs = round(await openModules(moduleCount));
    result.culling.top = cullingSnapshot();
    const moduleIntervals = probe.slice(moduleStart);

    event("READY_FOR_PRESSURE", { moduleListReadyMs: result.moduleListReadyMs, moduleRows: result.culling.top.moduleRows });
    await defaultSleep(pressureWaitMs);
    event("RESUME_AFTER_PRESSURE", { waitedMs: pressureWaitMs });

    const scrollStart = probe.count();
    result.scroll = await scrollModules(probe);
    const scrollIntervals = probe.slice(scrollStart);

    await (async () => {
      const scroller = document.querySelector(".workspace");
      if (scroller) scroller.scrollTop = 0;
    })();
    await settleFrames();

    const searchStart = probe.count();
    result.search = await searchModules(moduleCount);
    const searchIntervals = probe.slice(searchStart);

    const tabStart = probe.count();
    result.tabSwitch = await switchTabs(probe, moduleCount);
    const tabIntervals = probe.slice(tabStart);

    await waitFor(() => rowsReady(moduleCount), 60000, "final module rows");
    await settleFrames();
    result.culling.after = cullingSnapshot();

    probe.stop();
    const overall = probe.intervals;
    result.frameIntervalsMs = {
      overall: overall.map(value => round(value)),
      modulesReady: moduleIntervals.map(value => round(value)),
      scroll: scrollIntervals.map(value => round(value)),
      search: searchIntervals.map(value => round(value)),
      tabSwitch: tabIntervals.map(value => round(value)),
    };
    result.frameStats = {
      overall: frameSummary(overall),
      modulesReady: frameSummary(moduleIntervals),
      scroll: frameSummary(scrollIntervals),
      search: frameSummary(searchIntervals),
      tabSwitch: frameSummary(tabIntervals),
    };
    try {
      if (performance.memory) {
        result.jsHeap = {
          usedBytes: performance.memory.usedJSHeapSize,
          totalBytes: performance.memory.totalJSHeapSize,
          limitBytes: performance.memory.jsHeapSizeLimit,
        };
      }
    } catch { result.jsHeap = null; }
    if (result.culling.top.moduleRows !== moduleCount || result.search.rowsAfterRestore !== moduleCount ||
        result.culling.after.moduleRows !== moduleCount) {
      throw new Error(`Module rows did not stay mounted: ${JSON.stringify({
        top: result.culling.top, after: result.culling.after, restored: result.search.rowsAfterRestore,
      })}`);
    }
  } catch (error) {
    result.error = String(error?.stack || error);
  } finally {
    probe.stop();
    if (observer) { try { observer.disconnect(); } catch {} }
    result.durationMs = round(performance.now());
    result.finishedAt = new Date().toISOString();
    globalThis.__kagamiAndroidPerfResult = result;
    logLine("KAGAMI_ANDROID_RESULT " + JSON.stringify(result));
    event("complete", { error: result.error ? true : false, durationMs: result.durationMs });
  }
  return result;
}
