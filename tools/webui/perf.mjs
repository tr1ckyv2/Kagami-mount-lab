/* SPDX-License-Identifier: Apache-2.0 */
// Local WebUI performance harness. It serves the source tree, runs the existing
// host fixture in headless Chromium and prints (or writes) JSON counters.
// It measures browser-side rendering metrics, JS heap usage and DOM counts.
// It does not measure Android GPU time, WebView frame rate or process RSS.
import { createServer } from "node:http";
import { readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { installHostFixture } from "./tests/browser.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = process.argv.slice(2);
function option(name, fallback = "") {
  const index = cli.indexOf(name);
  return index >= 0 && cli[index + 1] ? cli[index + 1] : fallback;
}
function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
const longModuleCount = positiveInt(process.env.KAGAMI_PERF_MODULES || option("--modules"), 600);
const trials = positiveInt(process.env.KAGAMI_PERF_TRIALS || option("--trials"), 3);
const outputFile = option("--output", process.env.KAGAMI_PERF_OUTPUT || "");
const checkBudgets = cli.includes("--check");
const budgetsFile = path.resolve(process.cwd(), option("--budgets", fileURLToPath(new URL("./perf-budgets.json", import.meta.url))));
const viewport = { width: 390, height: 844 };
const executablePath = process.env.KAGAMI_BROWSER_EXECUTABLE_PATH;

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const directory = path.join(root, "webui");
    const filename = path.resolve(directory, decodeURIComponent(url.pathname).replace(/^\/source\//, "") || "index.html");
    if (!filename.startsWith(directory + path.sep)) throw new Error();
    if (!(await stat(filename)).isFile()) throw new Error();
    response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream", "Cache-Control": "no-store" });
    response.end(await readFile(filename));
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const makeModules = count => Array.from({ length: count }, (_, i) => ({
  id: "sample_" + i, name: (i % 2 ? "Effect " : "Driver ") + i, version: "1.0", description: "Sample fixture module",
  mode: "auto", strategy: "overlay", rules: [], runtime: { state: i % 3 ? "mounted" : "unmounted", backend: "overlay", reason: null, error: null },
}));
const legacyModules = makeModules(160);
const longModules = makeModules(longModuleCount);

const CULLING_OFF_CSS = `#module-results .module-row, .mount-outcome, .rule-details:has(> :nth-child(25)) > .disclosure, .log-lines, #page-content > .section, #page-content > .notice {
  content-visibility: visible !important;
  contain-intrinsic-block-size: none !important;
}`;

function configureFixture() {
  window.__kagamiFixture.logs = Array.from({ length: 1000 }, (_, i) =>
    `[INFO] 2026-12-15 line ${i} ${i % 7 === 0 ? "Needle detail " : ""}fixture message payload for search`).join("\n");
}

function instrument() {
  const stats = window.__perf = {
    start: performance.now(), firstRender: null, parses: 0, parsedNodes: 0, lastParseNodes: 0,
    queries: 0, listeners: 0, listenerTypes: {}, calls: {}, allCalls: {},
  };
  const countNodes = node => {
    let count = 0;
    const walk = parent => {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        count++;
        if (child.firstChild) walk(child);
      }
    };
    walk(node);
    return count;
  };
  const innerHtml = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
  Object.defineProperty(Element.prototype, "innerHTML", {
    configurable: true, enumerable: innerHtml.enumerable, get: innerHtml.get,
    set(value) {
      innerHtml.set.call(this, value);
      if (this.tagName === "TEMPLATE") {
        const nodes = countNodes(this.content);
        stats.parses++;
        stats.parsedNodes += nodes;
        stats.lastParseNodes = nodes;
      }
    },
  });
  for (const proto of [Document.prototype, Element.prototype]) {
    for (const name of ["querySelector", "querySelectorAll"]) {
      const original = proto[name];
      proto[name] = function (...args) {
        stats.queries++;
        return original.apply(this, args);
      };
    }
  }
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (typeof listener !== "function") return add.call(this, type, listener, options);
    stats.listeners++;
    stats.listenerTypes[type] = (stats.listenerTypes[type] || 0) + 1;
    const wrapped = function (...args) {
      stats.calls[type] = (stats.calls[type] || 0) + 1;
      stats.allCalls[type] = (stats.allCalls[type] || 0) + 1;
      return listener.apply(this, args);
    };
    return add.call(this, type, wrapped, options);
  };
  const observer = new MutationObserver(() => {
    const main = document.getElementById("page-content");
    if (stats.firstRender === null && main && main.firstElementChild) stats.firstRender = performance.now();
  });
  observer.observe(document, { childList: true, subtree: true });
}

function resetStats() {
  Object.assign(window.__perf, { parses: 0, parsedNodes: 0, lastParseNodes: 0, queries: 0, calls: {} });
  return true;
}

function percentile(values, quantile) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)];
}
const median = values => percentile(values, 0.5);
const p95 = values => percentile(values, 0.95);
const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : value;
const changePercent = (before, after) => Number.isFinite(before) && Number.isFinite(after) && before !== 0
  ? round((after - before) / before * 100, 1) : null;

async function connectMetrics(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("HeapProfiler.enable");
  const read = async collectGarbage => {
    if (collectGarbage) await cdp.send("HeapProfiler.collectGarbage");
    const [dom, heap, perf] = await Promise.all([
      cdp.send("Memory.getDOMCounters"),
      cdp.send("Runtime.getHeapUsage"),
      cdp.send("Performance.getMetrics"),
    ]);
    const metrics = Object.fromEntries(perf.metrics.map(item => [item.name, item.value]));
    return {
      heapUsedBytes: heap.usedSize,
      heapTotalBytes: heap.totalSize,
      embedderHeapUsedBytes: heap.embedderHeapUsedSize,
      backingStorageBytes: heap.backingStorageSize,
      domNodes: dom.nodes,
      documents: dom.documents,
      jsEventListeners: dom.jsEventListeners,
      layoutDurationSec: metrics.LayoutDuration ?? null,
      recalcStyleDurationSec: metrics.RecalcStyleDuration ?? null,
      scriptDurationSec: metrics.ScriptDuration ?? null,
      taskDurationSec: metrics.TaskDuration ?? null,
    };
  };
  return { cdp, read };
}

const settleFrames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

const collectCulling = page => page.evaluate(() => {
  const isCulling = element => getComputedStyle(element).contentVisibility === "auto";
  const isSkipped = element => {
    if (!isCulling(element)) return false;
    const content = element.querySelector(".row-copy, .section-heading") || element.firstElementChild || element;
    return !content.checkVisibility({ contentVisibilityAuto: true });
  };
  const rows = [...document.querySelectorAll("#module-results .module-row")];
  const sections = [...document.querySelectorAll("#page-content > .section, #page-content > .notice")];
  const scroller = document.querySelector(".workspace");
  return {
    moduleRows: rows.length,
    cullingModuleRows: rows.filter(isCulling).length,
    visibleModuleRows: rows.filter(element => !isSkipped(element)).length,
    skippedModuleRows: rows.filter(isSkipped).length,
    sections: sections.length,
    cullingSections: sections.filter(isCulling).length,
    skippedSections: sections.filter(isSkipped).length,
    scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
    scrollHeight: scroller ? scroller.scrollHeight : null,
    clientHeight: scroller ? scroller.clientHeight : null,
  };
});

function openModules(page, count) {
  return page.evaluate(async expected => {
    document.querySelector('[data-action="menu"]')?.click();
    const started = performance.now();
    document.querySelector('.side-nav [data-tab="modules"]').click();
    await new Promise(resolve => {
      const check = () => {
        const rows = document.querySelectorAll("#module-results .module-row");
        const list = document.querySelector("#module-results .row-list");
        if (rows.length === expected && (!list || list.getAttribute("aria-busy") === "false")) resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - started;
  }, count);
}

async function settleModules(page, count) {
  await page.waitForFunction(expected => {
    const rows = document.querySelectorAll("#module-results .module-row");
    const list = document.querySelector("#module-results .row-list");
    return rows.length === expected && (!list || list.getAttribute("aria-busy") === "false");
  }, count);
  await settleFrames(page);
}

function scrollModuleList(page) {
  return page.evaluate(async () => {
    const cullingSnapshot = () => {
      const rows = [...document.querySelectorAll("#module-results .module-row")];
      const isCulling = element => getComputedStyle(element).contentVisibility === "auto";
      const isSkipped = element => {
        if (!isCulling(element)) return false;
        const content = element.querySelector(".row-copy") || element.firstElementChild || element;
        return !content.checkVisibility({ contentVisibilityAuto: true });
      };
      return {
        visibleModuleRows: rows.filter(element => !isSkipped(element)).length,
        skippedModuleRows: rows.filter(isSkipped).length,
      };
    };
    const scroller = document.querySelector(".workspace");
    const frames = [];
    const steps = 30, passes = 2;
    let last = performance.now();
    let bottom = null;
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 1; i <= steps; i++) {
        const max = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTop = pass === 0 ? max * i / steps : max * (1 - i / steps);
        await new Promise(resolve => requestAnimationFrame(time => {
          frames.push(time - last);
          last = time;
          resolve();
        }));
      }
      if (pass === 0) bottom = cullingSnapshot();
    }
    const sorted = [...frames].sort((a, b) => a - b);
    const q = quantile => sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)];
    return {
      frames: frames.length,
      avgMs: frames.reduce((sum, value) => sum + value, 0) / frames.length,
      p50Ms: q(0.5),
      p95Ms: q(0.95),
      maxMs: sorted.at(-1),
      finalScrollTop: Math.round(scroller.scrollTop),
      bottom,
    };
  });
}

function searchModules(page) {
  const queries = ["d", "dr", "dri", "driv", "drive", "driver", "driver ", "driver 1", "driver 1", "driver ", "driver", "driv", "dri", "dr", "d", ""];
  return page.evaluate(async ({ queries, expected }) => {
    const input = document.querySelector('[data-field="module-search"]');
    const queryFrames = [];
    for (const value of queries) {
      const started = performance.now();
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise(resolve => requestAnimationFrame(resolve));
      queryFrames.push(performance.now() - started);
    }
    const restoreStarted = performance.now();
    await new Promise(resolve => {
      const check = () => {
        const rows = document.querySelectorAll("#module-results .module-row");
        const list = document.querySelector("#module-results .row-list");
        if (rows.length === expected && (!list || list.getAttribute("aria-busy") === "false")) resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
    return {
      queries: queries.length,
      totalMs: queryFrames.reduce((sum, value) => sum + value, 0),
      maxFrameMs: Math.max(...queryFrames),
      restoreMs: performance.now() - restoreStarted,
      rowsAfterRestore: document.querySelectorAll("#module-results .module-row").length,
    };
  }, { queries, expected: longModuleCount });
}

function switchTabs(page, rounds) {
  const order = ["status", "kasumi", "features", "hosts", "settings", "modules"];
  const samples = [];
  return (async () => {
    for (let round = 0; round < rounds; round++) {
      for (const tab of order) {
        const timing = await page.evaluate(async ({ tab, count }) => {
          document.querySelector('[data-action="menu"]')?.click();
          const button = document.querySelector(`.side-nav [data-tab="${tab}"]`);
          const started = performance.now();
          button.click();
          document.getElementById("page-content").getBoundingClientRect();
          const syncMs = performance.now() - started;
          await new Promise(resolve => requestAnimationFrame(resolve));
          const frameMs = performance.now() - started;
          let returnReadyMs = null;
          if (tab === "modules") {
            const waitStarted = performance.now();
            await new Promise(resolve => {
              const check = () => {
                const rows = document.querySelectorAll("#module-results .module-row");
                const list = document.querySelector("#module-results .row-list");
                if (rows.length === count && (!list || list.getAttribute("aria-busy") === "false")) resolve();
                else requestAnimationFrame(check);
              };
              check();
            });
            returnReadyMs = performance.now() - waitStarted;
          }
          return { tab, syncMs, frameMs, returnReadyMs };
        }, { tab, count: longModuleCount });
        samples.push(timing);
        await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]')?.disabled);
      }
    }
    const syncValues = samples.map(sample => sample.syncMs);
    const frameValues = samples.map(sample => sample.frameMs);
    const returnValues = samples.map(sample => sample.returnReadyMs).filter(Number.isFinite);
    return {
      samples: samples.length,
      medianMs: median(syncValues),
      p95Ms: p95(syncValues),
      frameMedianMs: median(frameValues),
      frameP95Ms: p95(frameValues),
      returnReadyMedianMs: returnValues.length ? median(returnValues) : null,
    };
  })();
}

function slimTrial(trial) {
  return {
    moduleListReadyMs: round(trial.moduleListReadyMs),
    scrollFrameP50Ms: round(trial.scroll.p50Ms),
    scrollFrameP95Ms: round(trial.scroll.p95Ms),
    scrollFrameMaxMs: round(trial.scroll.maxMs),
    layoutAtTopMs: round(trial.layoutAtTopMs),
    styleAtTopMs: round(trial.styleAtTopMs),
    layoutThroughScrollMs: round(trial.layoutThroughScrollMs),
    styleThroughScrollMs: round(trial.styleThroughScrollMs),
    scrollLayoutMs: round(trial.scrollLayoutMs),
    scrollStyleMs: round(trial.scrollStyleMs),
    cullingVisibleAtBottom: trial.scroll.bottom?.visibleModuleRows ?? null,
    cullingSkippedAtBottom: trial.scroll.bottom?.skippedModuleRows ?? null,
    moduleSearchMs: round(trial.search.totalMs),
    moduleSearchMaxFrameMs: round(trial.search.maxFrameMs),
    moduleSearchRestoreMs: round(trial.search.restoreMs),
    rowsAfterRestore: trial.search.rowsAfterRestore,
    tabSwitchMedianMs: round(trial.tabSwitch.medianMs),
    tabSwitchP95Ms: round(trial.tabSwitch.p95Ms),
    tabSwitchFrameMedianMs: round(trial.tabSwitch.frameMedianMs),
    tabSwitchFrameP95Ms: round(trial.tabSwitch.frameP95Ms),
    moduleReturnReadyMs: round(trial.tabSwitch.returnReadyMedianMs),
    heapUsedBytesAtTop: trial.atTopMemory.heapUsedBytes,
    heapUsedBytesAfter: trial.afterMemory.heapUsedBytes,
    domNodesAtTop: trial.atTopMemory.domNodes,
    domNodesAfter: trial.afterMemory.domNodes,
    cullingModuleRows: trial.atTopCulling.cullingModuleRows,
    visibleModuleRows: trial.atTopCulling.visibleModuleRows,
    skippedModuleRows: trial.atTopCulling.skippedModuleRows,
    cullingSections: trial.atTopCulling.cullingSections,
    skippedSections: trial.atTopCulling.skippedSections,
  };
}

async function runCullingTrial(browser, cullingOff) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, colorScheme: "light", locale: "en-US", reducedMotion: "reduce",
  });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.addInitScript(installHostFixture, { modules: longModules });
  const { cdp, read } = await connectMetrics(context, page);
  try {
    await page.goto(`${origin}/source/?tab=status`, { waitUntil: "networkidle" });
    await page.locator("main#page-content [data-key='overview']").waitFor();
    if (cullingOff) await page.addStyleTag({ content: CULLING_OFF_CSS });
    const moduleListReadyMs = await openModules(page, longModuleCount);
    const atTopCulling = await collectCulling(page);
    const atTopMemory = await read(true);
    const beforeScrollPerf = await read(false);
    const scroll = await scrollModuleList(page);
    const afterScrollPerf = await read(false);
    const layoutAtTopMs = (atTopMemory.layoutDurationSec ?? 0) * 1000;
    const styleAtTopMs = (atTopMemory.recalcStyleDurationSec ?? 0) * 1000;
    const layoutThroughScrollMs = (afterScrollPerf.layoutDurationSec ?? 0) * 1000;
    const styleThroughScrollMs = (afterScrollPerf.recalcStyleDurationSec ?? 0) * 1000;
    const scrollLayoutMs = Math.max(0, (afterScrollPerf.layoutDurationSec ?? 0) - (beforeScrollPerf.layoutDurationSec ?? 0)) * 1000;
    const scrollStyleMs = Math.max(0, (afterScrollPerf.recalcStyleDurationSec ?? 0) - (beforeScrollPerf.recalcStyleDurationSec ?? 0)) * 1000;
    await page.evaluate(() => {
      const scroller = document.querySelector(".workspace");
      if (scroller) scroller.scrollTop = 0;
    });
    await settleFrames(page);
    const search = await searchModules(page);
    const afterSearchMemory = await read(true);
    const tabSwitch = await switchTabs(page, 3);
    await settleModules(page, longModuleCount);
    const afterMemory = await read(true);
    const afterCulling = await collectCulling(page);
    const unhandled = await page.evaluate(() => window.__kagamiFixture.unhandled);
    if (errors.length || unhandled.length) throw new Error(`Scenario errors: ${JSON.stringify({ errors, unhandled })}`);
    if (atTopCulling.moduleRows !== longModuleCount || search.rowsAfterRestore !== longModuleCount ||
        afterCulling.moduleRows !== longModuleCount) {
      throw new Error(`Module rows did not stay mounted: ${JSON.stringify({ atTopCulling, search, afterCulling })}`);
    }
    if (cullingOff && atTopCulling.cullingModuleRows !== 0) throw new Error("Culling override did not disable module row culling");
    if (!cullingOff && atTopCulling.cullingModuleRows !== longModuleCount) throw new Error("Module rows are missing content-visibility: auto");
    return {
      moduleListReadyMs, scroll, layoutAtTopMs, styleAtTopMs, layoutThroughScrollMs, styleThroughScrollMs,
      scrollLayoutMs, scrollStyleMs, search, tabSwitch,
      atTopCulling, atTopMemory, afterMemory, afterCulling,
      afterSearchMemory: { heapUsedBytes: afterSearchMemory.heapUsedBytes },
      errors, unhandled,
    };
  } finally {
    await context.close();
  }
}

async function measureCulling(browser) {
  const before = [], after = [];
  for (let index = 0; index < trials; index++) {
    const order = index % 2 ? ["after", "before"] : ["before", "after"];
    for (const side of order) {
      const trial = await runCullingTrial(browser, side === "before");
      (side === "before" ? before : after).push(trial);
    }
  }
  const summarize = runs => {
    const first = slimTrial(runs[0]);
    const summary = { runs: runs.length };
    for (const key of Object.keys(first)) {
      const values = runs.map(run => slimTrial(run)[key]).filter(Number.isFinite);
      if (values.length === runs.length) summary[key] = round(median(values));
    }
    return summary;
  };
  const beforeSummary = summarize(before);
  const afterSummary = summarize(after);
  beforeSummary.visibleModuleRatio = round(beforeSummary.visibleModuleRows / longModuleCount, 3);
  afterSummary.visibleModuleRatio = round(afterSummary.visibleModuleRows / longModuleCount, 3);
  afterSummary.cullingModuleRatio = round(afterSummary.cullingModuleRows / longModuleCount, 3);
  afterSummary.skippedModuleRatio = round(afterSummary.skippedModuleRows / longModuleCount, 3);
  const deltaKeys = [
    "moduleListReadyMs", "scrollFrameP50Ms", "scrollFrameP95Ms", "scrollFrameMaxMs",
    "layoutAtTopMs", "styleAtTopMs", "layoutThroughScrollMs", "styleThroughScrollMs",
    "scrollLayoutMs", "scrollStyleMs", "moduleSearchMs", "moduleSearchMaxFrameMs", "moduleSearchRestoreMs",
    "tabSwitchMedianMs", "tabSwitchP95Ms", "tabSwitchFrameMedianMs", "tabSwitchFrameP95Ms", "moduleReturnReadyMs",
    "heapUsedBytesAtTop", "heapUsedBytesAfter", "domNodesAtTop", "domNodesAfter",
    "cullingVisibleAtBottom", "cullingSkippedAtBottom", "visibleModuleRows", "skippedModuleRows",
    "cullingModuleRows", "cullingSections", "skippedSections",
  ];
  const delta = {};
  for (const key of deltaKeys) delta[key] = changePercent(beforeSummary[key], afterSummary[key]);
  return {
    trials,
    longModuleCount,
    beforeLabel: "culling off (content-visibility overridden to visible)",
    afterLabel: "culling on (current styles)",
    before: beforeSummary,
    after: afterSummary,
    delta,
    samples: { before: before.map(slimTrial), after: after.map(slimTrial) },
  };
}

async function lowMemorySnapshot(page, read) {
  const memory = await read(false);
  const performanceMemory = await page.evaluate(() => performance.memory ? {
    jsHeapSizeLimitBytes: performance.memory.jsHeapSizeLimit,
    usedJSHeapSize: performance.memory.usedJSHeapSize,
    totalJSHeapSize: performance.memory.totalJSHeapSize,
  } : null);
  const culling = await collectCulling(page);
  return {
    heapUsedBytes: memory.heapUsedBytes,
    heapTotalBytes: memory.heapTotalBytes,
    embedderHeapUsedBytes: memory.embedderHeapUsedBytes,
    domNodes: memory.domNodes,
    jsEventListeners: memory.jsEventListeners,
    reportedUsedHeapBytes: performanceMemory?.usedJSHeapSize ?? null,
    reportedHeapLimitBytes: performanceMemory?.jsHeapSizeLimitBytes ?? null,
    moduleRows: culling.moduleRows,
    cullingModuleRows: culling.cullingModuleRows,
    visibleModuleRows: culling.visibleModuleRows,
    skippedModuleRows: culling.skippedModuleRows,
  };
}

const LOW_MEMORY_PROFILES = [
  {
    name: "standard",
    label: "64 MiB old space (reported limit includes semi-space reservation)",
    jsFlags: "--max-old-space-size=64",
    launchArgs: ["--js-flags=--max-old-space-size=64", "--enable-precise-memory-info"],
  },
  {
    name: "narrow",
    label: "32 MiB old space + 4 MiB semi-space (44 MiB reported limit)",
    jsFlags: "--max-old-space-size=32 --max-semi-space-size=4",
    launchArgs: ["--js-flags=--max-old-space-size=32 --max-semi-space-size=4", "--enable-precise-memory-info"],
  },
];

async function runLowMemoryTrial(profile) {
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: profile.launchArgs });
  try {
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 1, colorScheme: "light", locale: "en-US", reducedMotion: "reduce",
    });
    context.setDefaultTimeout(20000);
    await context.addInitScript(installHostFixture, { modules: longModules });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const { cdp, read } = await connectMetrics(context, page);
    try {
      await page.goto(`${origin}/source/?tab=status`, { waitUntil: "networkidle" });
      await page.locator("main#page-content [data-key='overview']").waitFor();
      const moduleListReadyMs = await openModules(page, longModuleCount);
      const beforePressure = await lowMemorySnapshot(page, read);
      await cdp.send("Memory.simulatePressureNotification", { level: "critical" });
      await page.waitForTimeout(150);
      await settleFrames(page);
      const afterPressure = await lowMemorySnapshot(page, read);
      await page.evaluate(() => {
        if (!performance.memory) return;
        window.__perfHeapPeak = performance.memory.usedJSHeapSize;
        window.__perfHeapTimer = setInterval(() => {
          window.__perfHeapPeak = Math.max(window.__perfHeapPeak, performance.memory.usedJSHeapSize);
        }, 50);
      });
      const scroll = await scrollModuleList(page);
      await page.evaluate(() => {
        const scroller = document.querySelector(".workspace");
        if (scroller) scroller.scrollTop = 0;
      });
      await settleFrames(page);
      const search = await searchModules(page);
      const tabSwitch = await switchTabs(page, 2);
      await settleModules(page, longModuleCount);
      const afterWork = await lowMemorySnapshot(page, read);
      const afterCulling = await collectCulling(page);
      const peak = await page.evaluate(() => {
        clearInterval(window.__perfHeapTimer);
        if (!performance.memory) return { peakSampledHeapUsedBytes: null, reportedHeapLimitBytes: null };
        window.__perfHeapPeak = Math.max(window.__perfHeapPeak, performance.memory.usedJSHeapSize);
        return { peakSampledHeapUsedBytes: window.__perfHeapPeak, reportedHeapLimitBytes: performance.memory.jsHeapSizeLimit };
      });
      const unhandled = await page.evaluate(() => window.__kagamiFixture.unhandled);
      if (errors.length || unhandled.length) throw new Error(`Low-memory scenario errors: ${JSON.stringify({ errors, unhandled })}`);
      if (beforePressure.moduleRows !== longModuleCount || search.rowsAfterRestore !== longModuleCount ||
          afterCulling.moduleRows !== longModuleCount) {
        throw new Error(`Low-memory module rows were not retained: ${JSON.stringify({ beforePressure, search, afterCulling })}`);
      }
      const reportedHeapLimitBytes = peak.reportedHeapLimitBytes ?? beforePressure.reportedHeapLimitBytes ?? null;
      const peakSampledHeapUsedBytes = peak.peakSampledHeapUsedBytes;
      return {
        completed: true,
        browserVersion: browser.version(),
        reportedHeapLimitBytes,
        peakHeapRatio: Number.isFinite(reportedHeapLimitBytes) && reportedHeapLimitBytes > 0 && Number.isFinite(peakSampledHeapUsedBytes)
          ? round(peakSampledHeapUsedBytes / reportedHeapLimitBytes, 3) : null,
        moduleListReadyMs: round(moduleListReadyMs),
        beforePressure,
        afterPressure,
        workAfterPressure: {
          scroll: {
            frames: scroll.frames,
            p50Ms: round(scroll.p50Ms),
            p95Ms: round(scroll.p95Ms),
            maxMs: round(scroll.maxMs),
            bottom: scroll.bottom,
          },
          search: {
            queries: search.queries,
            totalMs: round(search.totalMs),
            maxFrameMs: round(search.maxFrameMs),
            restoreMs: round(search.restoreMs),
            rowsAfterRestore: search.rowsAfterRestore,
          },
          tabSwitch: {
            samples: tabSwitch.samples,
            medianMs: round(tabSwitch.medianMs),
            p95Ms: round(tabSwitch.p95Ms),
            frameMedianMs: round(tabSwitch.frameMedianMs),
            frameP95Ms: round(tabSwitch.frameP95Ms),
            returnReadyMedianMs: round(tabSwitch.returnReadyMedianMs),
          },
          afterWork,
          cullingAfterWork: {
            moduleRows: afterCulling.moduleRows,
            cullingModuleRows: afterCulling.cullingModuleRows,
            visibleModuleRows: afterCulling.visibleModuleRows,
            skippedModuleRows: afterCulling.skippedModuleRows,
          },
          peakSampledHeapUsedBytes,
          pressureNotification: "critical",
        },
      };
    } finally {
      await context.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

function slimLowTrial(trial) {
  if (!trial.completed) return { completed: false, error: trial.error };
  return {
    completed: true,
    reportedHeapLimitBytes: trial.reportedHeapLimitBytes,
    peakSampledHeapUsedBytes: trial.workAfterPressure.peakSampledHeapUsedBytes,
    peakHeapRatio: trial.peakHeapRatio,
    moduleListReadyMs: trial.moduleListReadyMs,
    heapBeforePressureBytes: trial.beforePressure.heapUsedBytes,
    heapAfterPressureBytes: trial.afterPressure.heapUsedBytes,
    heapAfterWorkBytes: trial.workAfterPressure.afterWork.heapUsedBytes,
    domNodesBeforePressure: trial.beforePressure.domNodes,
    domNodesAfterPressure: trial.afterPressure.domNodes,
    domNodesAfterWork: trial.workAfterPressure.afterWork.domNodes,
    visibleRowsBeforePressure: trial.beforePressure.visibleModuleRows,
    skippedRowsBeforePressure: trial.beforePressure.skippedModuleRows,
    skippedRowsAfterPressure: trial.afterPressure.skippedModuleRows,
    scrollP95Ms: trial.workAfterPressure.scroll.p95Ms,
    searchMs: trial.workAfterPressure.search.totalMs,
    searchRestoreMs: trial.workAfterPressure.search.restoreMs,
    tabSwitchMedianMs: trial.workAfterPressure.tabSwitch.medianMs,
    tabSwitchP95Ms: trial.workAfterPressure.tabSwitch.p95Ms,
    tabSwitchFrameP95Ms: trial.workAfterPressure.tabSwitch.frameP95Ms,
    moduleReturnReadyMs: trial.workAfterPressure.tabSwitch.returnReadyMedianMs,
    rowsAfterRestore: trial.workAfterPressure.search.rowsAfterRestore,
  };
}

function summarizeLowProfile(profile, runs) {
  const completed = runs.filter(run => run.completed);
  const stats = {};
  if (completed.length) {
    const fields = {
      moduleListReadyMs: run => run.moduleListReadyMs,
      reportedHeapLimitBytes: run => run.reportedHeapLimitBytes,
      peakSampledHeapUsedBytes: run => run.workAfterPressure.peakSampledHeapUsedBytes,
      heapBeforePressureBytes: run => run.beforePressure.heapUsedBytes,
      heapAfterPressureBytes: run => run.afterPressure.heapUsedBytes,
      heapAfterWorkBytes: run => run.workAfterPressure.afterWork.heapUsedBytes,
      domNodesBeforePressure: run => run.beforePressure.domNodes,
      domNodesAfterPressure: run => run.afterPressure.domNodes,
      domNodesAfterWork: run => run.workAfterPressure.afterWork.domNodes,
      visibleRowsBeforePressure: run => run.beforePressure.visibleModuleRows,
      skippedRowsBeforePressure: run => run.beforePressure.skippedModuleRows,
      skippedRowsAfterPressure: run => run.afterPressure.skippedModuleRows,
      scrollP95Ms: run => run.workAfterPressure.scroll.p95Ms,
      searchMs: run => run.workAfterPressure.search.totalMs,
      searchRestoreMs: run => run.workAfterPressure.search.restoreMs,
      tabSwitchMedianMs: run => run.workAfterPressure.tabSwitch.medianMs,
      tabSwitchP95Ms: run => run.workAfterPressure.tabSwitch.p95Ms,
      tabSwitchFrameP95Ms: run => run.workAfterPressure.tabSwitch.frameP95Ms,
      moduleReturnReadyMs: run => run.workAfterPressure.tabSwitch.returnReadyMedianMs,
      rowsAfterRestore: run => run.workAfterPressure.search.rowsAfterRestore,
    };
    for (const [key, pick] of Object.entries(fields)) {
      const values = completed.map(pick).filter(Number.isFinite);
      if (values.length) stats[key] = round(median(values));
    }
    const ratios = completed.map(run => run.peakHeapRatio).filter(Number.isFinite);
    if (ratios.length) stats.peakHeapRatioMax = round(Math.max(...ratios), 3);
  }
  return {
    name: profile.name,
    label: profile.label,
    jsFlags: profile.jsFlags,
    launchArgs: profile.launchArgs,
    requestedTrials: runs.length,
    completedTrials: completed.length,
    completed: runs.length > 0 && completed.length === runs.length,
    reportedHeapLimitBytes: stats.reportedHeapLimitBytes ?? null,
    stats,
    failures: runs.filter(run => !run.completed).map(run => run.error),
    samples: runs.map(slimLowTrial),
  };
}

async function measureLowMemory() {
  const profiles = {};
  for (const profile of LOW_MEMORY_PROFILES) {
    const runs = [];
    for (let index = 0; index < trials; index++) {
      try {
        runs.push(await runLowMemoryTrial(profile));
      } catch (error) {
        runs.push({ completed: false, error: String(error?.message || error).slice(0, 400) });
      }
    }
    profiles[profile.name] = summarizeLowProfile(profile, runs);
  }
  return {
    trials,
    pressureNotification: "critical",
    profiles,
    notes: [
      "Each low-memory trial runs in a fresh browser process; stats are medians across completed trials and samples keep every run.",
      "The standard --max-old-space-size=64 flag sets old-generation space, not the total reported heap limit: jsHeapSizeLimit includes the young-generation/semi-space reservation (measured here as old space + 3 x semi-space, with default semi-space 32 MiB).",
      "The narrow profile uses --max-old-space-size=32 --max-semi-space-size=4; the reported jsHeapSizeLimit is 44 MiB on current Chromium.",
    ],
  };
}

async function runLegacyFlow(browser) {
  const result = { pageLoadMs: null, pageLoads: [], tabSwitchMs: null, tabSwitchFrameMs: null, tabSwitch: {}, refresh: {}, toggleSetting: {}, moduleSearch: {}, logSearch: {}, listeners: {}, calls: {}, queries: {} };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: "light", locale: "en-US", reducedMotion: "reduce" });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  await context.addInitScript(installHostFixture, { modules: legacyModules });
  await context.addInitScript(configureFixture);
  await context.addInitScript(instrument);
  try {
    const start = Date.now();
    await page.goto(`${origin}/source/?tab=status`, { waitUntil: "networkidle" });
    await page.locator("main#page-content [data-key='overview']").waitFor();
    const loadSamples = [await page.evaluate(() => window.__perf.firstRender)];
    result.pageLoadWallMs = Date.now() - start;
    result.loadParses = await page.evaluate(() => ({ parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries }));
    for (let i = 0; i < 4; i++) {
      await page.reload({ waitUntil: "networkidle" });
      await page.locator("main#page-content [data-key='overview']").waitFor();
      loadSamples.push(await page.evaluate(() => window.__perf.firstRender));
    }
    result.pageLoads = loadSamples.map(value => Math.round(value));
    result.pageLoadMs = median(loadSamples);

    // Tab switches: collect render time and template parsing during five rounds.
    await page.evaluate(resetStats);
    const switchTimes = [], frameTimes = [];
    for (let round = 0; round < 5; round++) {
      for (const tab of ["modules", "kasumi", "features", "hosts", "settings", "status"]) {
        const [syncMs, frameMs] = await page.evaluate(async tab => {
          document.querySelector('[data-action="menu"]')?.click();
          const button = document.querySelector(`.side-nav [data-tab="${tab}"]`);
          const started = performance.now();
          button.click();
          document.getElementById("page-content").getBoundingClientRect();
          const sync = performance.now() - started;
          await new Promise(resolve => requestAnimationFrame(resolve));
          return [sync, performance.now() - started];
        }, tab);
        switchTimes.push(syncMs);
        frameTimes.push(frameMs);
        await page.waitForFunction(() => !document.querySelector("[data-action='refresh']").disabled);
      }
    }
    result.tabSwitchMs = median(switchTimes);
    result.tabSwitchFrameMs = median(frameTimes);
    result.tabSwitchP95Ms = p95(switchTimes);
    result.tabSwitchFrameP95Ms = p95(frameTimes);
    result.tabSwitchSamples = switchTimes.length;
    result.tabSwitch = await page.evaluate(() => ({ parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries, calls: window.__perf.calls }));

    // A single page refresh on Settings (two store renders: loading + result).
    await page.locator('[data-action="menu"]').click();
    await page.locator(".side-nav [data-tab='settings']").click();
    await page.waitForFunction(() => !document.querySelector("[data-action='refresh']").disabled);
    await page.evaluate(resetStats);
    await page.evaluate(async () => {
      document.querySelector("[data-action='refresh']").click();
      while (document.querySelector("[data-action='refresh']")?.disabled) await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
    });
    result.refresh = await page.evaluate(() => ({ parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries, calls: window.__perf.calls }));

    // A local appearance setting, using the same control as a user.
    await page.evaluate(resetStats);
    await page.locator("md-switch[data-ui-blur]").click();
    await page.locator('html[data-blur="off"]').waitFor();
    await page.locator("md-switch[data-ui-blur]").click();
    await page.locator('html[data-blur="on"]').waitFor();
    result.toggleSetting = await page.evaluate(() => ({ parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries, calls: window.__perf.calls }));

    // Use a snapshot large enough to exercise prefix candidate reuse.
    await page.locator('[data-action="menu"]').click();
    await page.locator(".side-nav [data-tab='modules']").click();
    await page.waitForFunction(count => document.querySelectorAll(".module-row").length === count, legacyModules.length);
    await page.evaluate(resetStats);
    result.moduleSearch = await page.evaluate(async () => {
      const input = document.querySelector("[data-field='module-search']");
      const queries = ["d", "dr", "dri", "driv", "drive", "driver", "driver ", "driver 1", "driver 1", "driver ", "driver", "driv", "dri", "dr", "d", ""];
      for (const value of queries) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries, calls: window.__perf.calls, rows: document.querySelectorAll(".module-row").length };
    });

    // Log search on 1000 lines.
    await page.locator('[data-action="menu"]').click();
    await page.locator(".side-nav [data-tab='status']").click();
    await page.locator('details[data-key="status-diagnostics"] > summary').click();
    await page.locator("[data-view='logs']").click();
    await page.waitForFunction(() => document.querySelector("#log-results pre")?.textContent.split("\n").length === 1000);
    await page.evaluate(resetStats);
    result.logSearch = await page.evaluate(async () => {
      const input = document.querySelector("[data-field='log-search']");
      const queries = ["n", "ne", "nee", "need", "needl", "needle", "needle ", "needle d", "needle", "need", "ne", "n", ""];
      for (const value of queries) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { parses: window.__perf.parses, parsedNodes: window.__perf.parsedNodes, queries: window.__perf.queries, calls: window.__perf.calls, lines: document.querySelector("#log-results pre")?.textContent.split("\n").length };
    });

    result.listeners = await page.evaluate(() => window.__perf.listenerTypes);
    result.listenerCount = await page.evaluate(() => window.__perf.listeners);
    result.queries.total = await page.evaluate(() => window.__perf.queries);
    result.calls.total = await page.evaluate(() => window.__perf.allCalls);
    result.node = process.version;
    result.host = `${os.type()} ${os.release()} ${os.arch()}`;
    return result;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
let result;
try {
  const legacy = await runLegacyFlow(browser);
  const culling = await measureCulling(browser);
  const lowMemory = await measureLowMemory();
  result = {
    ...legacy,
    fixture: { legacyModules: legacyModules.length, longModules: longModuleCount, logLines: 1000, trials, viewport },
    browserVersion: browser.version(),
    culling,
    lowMemory,
    notes: [
      "Culling before/after compares the current styles against an injected content-visibility: visible override.",
      "Memory values are Chromium JS heap and DOM counters; they are not Android process RSS or GPU memory.",
      "Timings are headless Chromium measurements, not on-device WebView FPS.",
    ],
  };
} finally {
  await browser.close();
  server.close();
}
if (outputFile) await writeFile(path.resolve(process.cwd(), outputFile), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
if (checkBudgets) {
  const budgets = JSON.parse(await readFile(budgetsFile, "utf8"));
  const readDotted = key => key.split(".").reduce((value, part) => value == null ? undefined : value[part], result);
  const failures = [];
  let count = 0;
  for (const [key, maximum] of Object.entries(budgets.maxima || {})) {
    count++;
    const value = readDotted(key);
    if (!Number.isFinite(value)) failures.push(`${key}: expected a finite number <= ${maximum}, got ${JSON.stringify(value)}`);
    else if (value > maximum) failures.push(`${key}: ${value} > ${maximum}`);
  }
  for (const [key, minimum] of Object.entries(budgets.minima || {})) {
    count++;
    const value = readDotted(key);
    if (!Number.isFinite(value)) failures.push(`${key}: expected a finite number >= ${minimum}, got ${JSON.stringify(value)}`);
    else if (value < minimum) failures.push(`${key}: ${value} < ${minimum}`);
  }
  for (const [key, expected] of Object.entries(budgets.equals || {})) {
    count++;
    const value = readDotted(key);
    if (!Object.is(value, expected)) failures.push(`${key}: ${JSON.stringify(value)} !== ${JSON.stringify(expected)}`);
  }
  for (const failure of failures) console.error(`PERF BUDGET FAIL: ${failure}`);
  if (failures.length) {
    console.error(`PERF BUDGETS FAILED: ${failures.length} of ${count} checks failed.`);
    process.exitCode = 1;
  } else {
    console.error(`PERF BUDGETS OK: ${count} checks passed.`);
  }
}
