/* SPDX-License-Identifier: Apache-2.0 */
// Local micro-benchmark for the WebUI render path. It serves the source tree,
// runs the existing host fixture in headless Chromium and prints JSON counters.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { installHostFixture } from "./tests/browser.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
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

const modules = Array.from({ length: 160 }, (_, i) => ({
  id: "sample_" + i, name: (i % 2 ? "Effect " : "Driver ") + i, version: "1.0", description: "Sample fixture module",
  mode: "auto", strategy: "overlay", rules: [], runtime: { state: i % 3 ? "mounted" : "unmounted", backend: "overlay", reason: null, error: null },
}));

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

const executablePath = process.env.KAGAMI_BROWSER_EXECUTABLE_PATH;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const result = { pageLoadMs: null, pageLoads: [], tabSwitchMs: null, tabSwitchFrameMs: null, tabSwitch: {}, refresh: {}, toggleSetting: {}, moduleSearch: {}, logSearch: {}, listeners: {}, calls: {}, queries: {} };
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: "light", locale: "en-US", reducedMotion: "reduce" });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  await context.addInitScript(installHostFixture, { modules });
  await context.addInitScript(configureFixture);
  await context.addInitScript(instrument);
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
  await page.waitForFunction(count => document.querySelectorAll(".module-row").length === count, modules.length);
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
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(result, null, 2));
