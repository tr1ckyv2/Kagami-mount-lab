/* SPDX-License-Identifier: Apache-2.0 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installHostFixture } from "./browser.fixture.mjs";
import { getMessages } from "../../../webui/messages.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const output = path.join(root, "build/webui-tests");
const requested = process.argv.slice(2);
const projects = requested.length ? requested : ["source", "bundle"];
for (const project of projects) assert.ok(["source", "bundle"].includes(project), `Unknown project ${project}`);
const workers = Number(process.env.KAGAMI_BROWSER_WORKERS ?? 1);
assert.ok(Number.isInteger(workers) && workers >= 1 && workers <= 6, "KAGAMI_BROWSER_WORKERS must be 1 to 6");
const filter = process.env.KAGAMI_BROWSER_TEST_FILTER && new RegExp(process.env.KAGAMI_BROWSER_TEST_FILTER);
const active = new Set();
const caseOrder = new Map();
await mkdir(output, { recursive: true });

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const [, project, ...segments] = decodeURIComponent(url.pathname).split("/");
    assert.ok(["source", "bundle"].includes(project));
    const directory = path.join(root, project === "source" ? "webui" : "build/webui");
    const filename = path.resolve(directory, segments.join("/") || "index.html");
    assert.ok(filename.startsWith(directory + path.sep));
    assert.ok((await stat(filename)).isFile());
    response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream", "Cache-Control": "no-store" });
    response.end(await readFile(filename));
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
const results = [];

async function loadPlaywright() {
  if (process.env.KAGAMI_PLAYWRIGHT_MODULE) {
    let filename = path.resolve(process.env.KAGAMI_PLAYWRIGHT_MODULE);
    if ((await stat(filename)).isDirectory()) filename = path.join(filename, "index.mjs");
    return import(pathToFileURL(filename).href);
  }
  return import("playwright-core");
}

const selector = (action) => `[data-action="${action}"]`;
const runtimeModules = ["overlay", "magic", "kasumi"].flatMap((backend) => ["mounted", "unmounted", "partial"].map((state) => ({
  id: `${backend}_${state}`, name: `${backend} ${state}`, mode: "none", strategy: "none", rules: [],
  runtime: { state, backend, reason: null, error: null },
})));
runtimeModules.push(
  { id: "disabled", name: "Disabled module", mode: "kasumi", strategy: "kasumi", inactive: true, rules: [], runtime: { state: "unmounted", backend: "none", reason: "disabled", error: null } },
  { id: "missing_snapshot", name: "No snapshot", mode: "magic", strategy: "magic", rules: [], runtime: { state: "unknown", backend: null, reason: "missing_snapshot", error: null } },
  { id: "read_error", name: "Runtime read error", mode: "overlay", strategy: "overlay", rules: [], runtime: { state: "mounted", backend: "overlay", reason: null, error: { code: "READ_FAILED", message: "Cannot read mountinfo" } } },
  // kasumi version lists beta_audio as active: legacy metadata still cannot
  // establish either a backend or a current mounted/unmounted state.
  { id: "beta_audio", name: "Legacy controller module", mode: "kasumi", strategy: "kasumi", rules: [] },
);
async function ensureMenu(page) {
  const button = page.locator('#page-heading [data-action="menu"]');
  await button.waitFor({ state: "attached" });
  if (!(await button.isVisible())) return;
  if ((await button.getAttribute("aria-expanded")) === "true") return;
  await button.click();
  await page.locator("#side-nav").waitFor({ state: "visible" });
}
async function navigate(page, tab) {
  await ensureMenu(page);
  await page.locator(`.side-nav [data-tab="${tab}"]:visible`).click();
  await page.waitForFunction((tab) => new URL(location.href).searchParams.get("tab") === tab, tab);
}
async function reveal(page, key) {
  const details = page.locator(`details[data-key="${key}"]`);
  await details.waitFor();
  if (!(await details.evaluate(el => el.open))) await details.locator(":scope > summary").click();
}
async function openView(page, view) {
  if (view === "about") {
    await ensureMenu(page);
    await page.locator('#side-actions [data-action="open-view"][data-view="about"]').click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "about");
    return;
  }
  const group = ({
    logs: "status-diagnostics", "offline-report": "status-diagnostics",
    workspaces: "settings-advanced", storage: "settings-advanced", partitions: "settings-advanced",
    lkm: "kasumi-links", hide: "kasumi-links", rules: "kasumi-links", diagnostics: "kasumi-links",
  })[view];
  if (group && await page.locator(`details[data-key="${group}"]`).count()) await reveal(page, group);
  await page.locator(`${selector("open-view")}[data-view="${view}"]`).click();
  await page.waitForFunction((view) => new URL(location.href).searchParams.get("view") === view, view);
}
async function back(page) {
  await page.locator(selector("back")).click();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has("view"));
}
async function assertStableInput(page, field, text) {
  const input = page.locator(`[data-field="${field}"]`);
  await input.fill("");
  await input.focus();
  await input.pressSequentially(text, { delay: 30 });
  assert.equal(await input.inputValue(), text);
  assert.equal(await input.evaluate((element) => document.activeElement === element), true, `${field} lost keyboard focus`);
}
async function waitForCommand(page, needle) {
  await page.waitForFunction((needle) => window.__kagamiFixture.commands.some((command) => command.includes(needle)), needle);
}
async function assertNoOverflow(page) {
  const size = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  assert.ok(size.document <= size.width + 1 && size.body <= size.width + 1, `Horizontal overflow: ${JSON.stringify(size)}`);
}
async function selectPreference(page, key, value) {
  await page.locator(`${selector("preference")}[data-key="${key}"]`).click();
  await page.locator(`#editor input[name="value"][value="${value}"]`).check();
  await page.locator(selector("dialog-save")).click();
  await page.locator("#editor").waitFor({ state: "hidden" });
}

async function runCase(project, name, fn, options = {}) {
  if (filter && !filter.test(name)) return;
  // Each scenario owns its context, fixture and screenshot paths. Backpressure
  // keeps at most this many pages open, even with both projects selected.
  const key = `${project}-${name}`;
  assert.ok(!caseOrder.has(key), `Duplicate browser scenario: ${key}`);
  caseOrder.set(key, caseOrder.size);
  const task = executeCase(project, name, fn, options).finally(() => active.delete(task));
  active.add(task);
  if (active.size >= workers) await Promise.race(active);
}

async function executeCase(project, name, fn, options) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: "light", locale: options.locale || "en-US", reducedMotion: "reduce", ...(options.touch ? { hasTouch: true, isMobile: true } : {}) });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  if (options.clock) await page.clock.install();
  const errors = [];
  const external = [];
  const failedAssets = [];
  let fileUrl;
  if (options.offlineFile) {
    const directory = path.join(output, "standalone");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "index.html"), await readFile(path.join(root, "build/webui/index.html")));
    assert.deepEqual(await readdir(directory), ["index.html"], "Offline fixture must contain only the HTML artifact");
    const url = pathToFileURL(path.join(directory, "index.html"));
    url.search = "mock=1&tab=status";
    fileUrl = url.href;
    await context.setOffline(true);
  }
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => { if (response.status() >= 400) failedAssets.push(`${response.status()} ${response.url()}`); });
  await context.route("**/*", (route) => {
    if (fileUrl && route.request().url().split("?")[0] === fileUrl.split("?")[0]) return route.continue();
    // WebUI X intercepts these virtual host resources; never send them online.
    if (/^https:\/\/mui\.kernelsu\.org\/internal\/(colors|insets)\.css$/.test(route.request().url())) {
      if (!options.hostStyles) return route.abort();
      const css = route.request().url().endsWith("colors.css")
        ? ":root { --primary: #7654ab; --onPrimary: #ffffff; --surface: #faf6ff; }"
        : ":root { --window-inset-top: 24px; --window-inset-bottom: 20px; }";
      return route.fulfill({ status: 200, contentType: "text/css", body: css });
    }
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  if (options.fixture !== false) await context.addInitScript(installHostFixture, options.fixture || {});
  const start = Date.now();
  try {
    await page.goto(fileUrl || `${origin}/${project}/${options.query || "?tab=status"}`);
    await page.locator("main#page-content").waitFor();
    // Wait for the first paint and the initial reads, without imposing a
    // 500 ms network-idle delay on an offline page. Some fixtures hold a read.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => window.__kagamiFixture?.pending.length ||
      document.querySelector('#page-heading [data-action="refresh"]')?.disabled === false);
    await fn(page);
    if (options.fixture !== false) assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.unhandled), [], "The host fixture did not handle a CLI request");
    assert.deepEqual(errors, [], "Uncaught browser errors");
    assert.deepEqual(external, [], "The WebUI must load without external requests");
    assert.deepEqual(failedAssets, [], "Missing local assets");
    await unlink(path.join(output, `${project}-${name}-failed.png`)).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await page.screenshot({ path: path.join(output, `${project}-${name}.png`), fullPage: true });
    results.push({ project, name, status: "passed", durationMs: Date.now() - start });
    console.log(`PASS ${project}: ${name}`);
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${project}-${name}-failed.png`), fullPage: true }).catch(() => {});
    const diagnostics = await page.evaluate(() => ({ text: document.body.innerText.slice(0, 6000), commands: window.__kagamiFixture?.commands.slice(-40) || [] })).catch(() => ({}));
    results.push({ project, name, status: "failed", error: error.stack || String(error), browserErrors: errors, external, failedAssets, ...diagnostics, durationMs: Date.now() - start });
    console.error(`FAIL ${project}: ${name}\n${error.stack || error}`);
  } finally {
    await context.close();
  }
}

try {
  const { chromium } = await loadPlaywright();
  console.log(`Browser scenarios: ${workers} concurrent context(s)`);
  browser = await chromium.launch({ headless: true, ...(process.env.KAGAMI_BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.KAGAMI_BROWSER_EXECUTABLE_PATH } : {}) });
  for (const project of projects) {
    await runCase(project, "status-sparse-refresh-keeps-stable-cards-out-of-parser", async page => {
      await page.locator('[data-key="storage"] progress[value="13"]').waitFor({ state: "attached" });
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      await page.evaluate(() => {
        const fixture = window.__kagamiFixture;
        fixture.recovery.boot_attempts = 2;
        fixture.storage.percent = 44;
        document.querySelector('[data-key="status-technical"]').open = true;
        const original = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        window.__stableMetrics = document.querySelector('[data-key="metrics"]');
        window.__metricMutations = 0;
        new MutationObserver(records => { window.__metricMutations += records.length; }).observe(window.__stableMetrics, { subtree: true, attributes: true, childList: true, characterData: true });
        window.__storageProgress = document.querySelector('[data-key="storage"] progress');
        window.__statusTemplateNodes = 0;
        window.__statusParsedMetrics = 0;
        Object.defineProperty(Element.prototype, "innerHTML", {
          ...original,
          set(markup) {
            original.set.call(this, markup);
            if (this.tagName !== "TEMPLATE") return;
            window.__statusTemplateNodes += this.content.querySelectorAll("*").length;
            if (this.content.querySelector('[data-key="metrics"]')) window.__statusParsedMetrics++;
          },
        });
      });
      await page.locator(selector("refresh")).click();
      await page.locator('[data-key="storage"] progress[value="44"]').waitFor({ state: "attached" });
      assert.match(await page.locator('[data-key="boot-protection"]').textContent(), /2 \/ 3/);
      const evidence = await page.evaluate(() => ({
        nodes: window.__statusTemplateNodes,
        parsedMetrics: window.__statusParsedMetrics,
        metricMutations: window.__metricMutations,
        same: window.__stableMetrics === document.querySelector('[data-key="metrics"]'),
        detailsOpen: document.querySelector('[data-key="status-technical"]').open,
        sameProgress: window.__storageProgress === document.querySelector('[data-key="storage"] progress'),
      }));
      console.log("STATUS REFRESH", project, JSON.stringify(evidence));
      assert.equal(evidence.nodes, 0, "Lit updates telemetry without reparsing a template");
      assert.equal(evidence.same, true);
      assert.equal(evidence.detailsOpen, true);
      assert.equal(evidence.sameProgress, true);
      assert.equal(evidence.parsedMetrics, 0, "An unchanged metrics card should not be parsed");
      assert.equal(evidence.metricMutations, 0, "An unchanged metrics card should not be touched");
    });
    await runCase(project, "status-working-summary-at-top", async page => {
      const summary = page.locator('[data-key="status-summary"]');
      await summary.waitFor();
      assert.equal(await page.locator('#page-content section[data-key], #page-content .runtime-overview').first().getAttribute('data-key'), 'status-summary');
      const rows = summary.locator('.info-list > div');
      assert.equal(await rows.count(), 4);
      assert.deepEqual(await rows.evaluateAll(items => items.map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent])), [
        ["Kasumi Next", "Connected"],
        ["Kernel module", "Loaded"],
        ["Bootloop protection", "Monitoring"],
        ["Mounts", "12"],
      ]);
      await assertNoOverflow(page);
    });
    await runCase(project, "status-working-summary-paused-mounts", async page => {
      const summary = page.locator('[data-key="status-summary"]');
      await summary.waitFor();
      const rows = summary.locator('.info-list > div');
      assert.deepEqual(await rows.evaluateAll(items => items.map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent])), [
        ["Kasumi Next", "Connected"],
        ["Kernel module", "Built in"],
        ["Bootloop protection", "Mounting paused"],
        ["Mounts", "7"],
      ]);
      await assertNoOverflow(page);
    }, { fixture: { builtin: true, mountingDisabled: true, mountStats: { total_mounts: 4, kasumi_mapped_paths: 3 } } });
    await runCase(project, "status-summary-aligns-with-overview", async page => {
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const geometry = await page.evaluate(() => {
          const box = key => {
            const rect = document.querySelector(`[data-key="${key}"]`).getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          };
          return { width: innerWidth, doc: document.documentElement.scrollWidth, summary: box('status-summary'), overview: box('overview') };
        });
        assert.ok(geometry.doc <= geometry.width + 1, `Horizontal overflow at ${width}px`);
        assert.ok(Math.abs(geometry.summary.left - geometry.overview.left) < 1 && Math.abs(geometry.summary.right - geometry.overview.right) < 1,
          `Summary must align with the overview card at ${width}px`);
        assert.ok(geometry.overview.top - geometry.summary.bottom >= 12, `Summary must not touch the overview card at ${width}px`);
      }
    });
    await runCase(project, "status-summary-aligns-with-overview-rtl", async page => {
      await page.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl");
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const geometry = await page.evaluate(() => {
          const box = key => {
            const rect = document.querySelector(`[data-key="${key}"]`).getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          };
          return { width: innerWidth, doc: document.documentElement.scrollWidth, summary: box('status-summary'), overview: box('overview') };
        });
        assert.ok(geometry.doc <= geometry.width + 1, `Horizontal overflow at ${width}px`);
        assert.ok(Math.abs(geometry.summary.left - geometry.overview.left) < 1 && Math.abs(geometry.summary.right - geometry.overview.right) < 1,
          `Summary must align with the overview card at ${width}px in RTL`);
        assert.ok(geometry.overview.top - geometry.summary.bottom >= 12, `Summary must not touch the overview card at ${width}px in RTL`);
      }
    }, { fixture: { language: "ar" } });
    await runCase(project, "tab-navigation-inserts-rows-without-cloning", async page => {
      await page.locator('[data-key="overview"]').waitFor();
      await page.evaluate(() => {
        const clone = Node.prototype.cloneNode;
        window.__kagamiDomMoves = { clones: 0 };
        Node.prototype.cloneNode = function (...args) {
          if (this.nodeType === 1 && this.hasAttribute("data-key") && !this.isConnected) {
            window.__kagamiDomMoves.clones++;
          }
          return clone.apply(this, args);
        };
      });
      await navigate(page, "modules");
      await page.locator('#module-results [data-action="module-detail"]').first().waitFor();
      const result = await page.evaluate(() => ({ ...window.__kagamiDomMoves, rows: document.querySelectorAll('#module-results .module-row').length }));
      console.log("DOM INSERT", project, JSON.stringify(result));
      assert.equal(result.clones, 0);
      assert.ok(result.rows >= 1);
    });
    await runCase(project, "upstream-navigation-and-heading-preserve-existing-buttons", async page => {
      await ensureMenu(page);
      const nav = page.locator('#side-links [data-tab="modules"]');
      await nav.waitFor();
      await page.evaluate(() => {
        window.__upstreamTab = document.querySelector('#side-links [data-tab="modules"]');
        window.__upstreamRefresh = document.querySelector('#page-heading [data-action="refresh"]');
      });
      await nav.click();
      await nav.getAttribute("aria-current").then(value => assert.equal(value, "page"));
      const row = page.locator('#module-results [data-action="module-detail"]').first();
      await row.click();
      await page.locator('#page-heading [data-action="back"]').waitFor();
      const result = await page.evaluate(() => ({
        sameNav: window.__upstreamTab === document.querySelector('#side-links [data-tab="modules"]'),
        sameRefresh: window.__upstreamRefresh === document.querySelector('#page-heading [data-action="refresh"]'),
        selected: document.querySelectorAll('.side-nav [aria-current="page"]').length,
        localIcon: document.querySelector('#side-links [data-tab="modules"] use').getAttribute('href'),
      }));
      assert.equal(result.sameNav, true);
      assert.equal(result.sameRefresh, true);
      assert.equal(result.selected, 1);
      assert.match(result.localIcon, /^(?:\.\/assets\/icons\.svg#|#kg-icon-)/);
      await page.locator('#page-heading [data-action="back"]').click();
      await page.locator('#page-heading [data-action="back"]').waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => window.__upstreamRefresh === document.querySelector('#page-heading [data-action="refresh"]')), true);
    });
    await runCase(project, "lit-page-frame-owns-all-six-tab-viewports", async page => {
      const current = page.locator("#page-content");
      await current.locator('[data-key="overview"]').waitFor();
      await page.evaluate(() => {
        window.savedWorkspace = document.querySelector(".workspace");
        window.savedRefresh = document.querySelector('#page-heading [data-action="refresh"]');
        window.usedViewports = new Set([document.getElementById("page-content")]);
      });
      for (const tab of ["modules", "kasumi", "features", "hosts", "settings", "status"]) {
        await navigate(page, tab);
        await page.waitForFunction(tab => document.getElementById("page-content")?.dataset.pageTab === tab, tab);
        const evidence = await page.evaluate(() => {
          const next = document.getElementById("page-content");
          const duplicate = window.usedViewports.has(next);
          window.usedViewports.add(next);
          return {
            duplicate,
            count: document.querySelectorAll("main#page-content").length,
            workspace: document.querySelector(".workspace") === window.savedWorkspace,
            refresh: document.querySelector('#page-heading [data-action="refresh"]') === window.savedRefresh,
            labels: next.getAttribute("aria-labelledby") === "page-title" && !!document.getElementById("page-title")?.textContent,
            focus: document.activeElement === next,
          };
        });
        assert.deepEqual(evidence, { duplicate: false, count: 1, workspace: true, refresh: true, labels: true, focus: true });
      }
      await page.waitForFunction(() => !document.querySelector('#page-heading [data-action="refresh"]').disabled);
      await page.locator('#page-heading [data-action="refresh"]').click();
      assert.equal(await page.evaluate(() => window.usedViewports.has(document.getElementById("page-content"))), true);
    });
    await runCase(project, "glass-card-surfaces", async (page) => {
      async function checkSurface(selector, referenceSelector) {
        const card = page.locator(selector);
        await card.waitFor();
        const report = () => card.evaluate((element, referenceSelector) => {
          const style = getComputedStyle(element);
          const reference = getComputedStyle(document.querySelector(referenceSelector));
          return [style.backgroundColor, reference.backgroundColor, style.backdropFilter];
        }, referenceSelector);
        const mode = (blur, contrast) => page.evaluate(([blur, contrast]) =>
          Object.assign(document.documentElement.dataset, { blur, contrast }), [blur, contrast]);
        await mode("on", "standard");
        const [glass, reference, filter] = await report();
        assert.equal(glass, reference);
        assert.match(glass, /^rgba/);
        assert.match(filter, /blur/);
        await mode("off", "standard");
        assert.equal((await report())[2], "none");
        await mode("on", "high");
        const [solid, solidReference, highContrastFilter] = await report();
        assert.equal(solid, solidReference);
        assert.ok(solid.startsWith("rgb("), "High contrast should use a solid surface");
        assert.equal(highContrastFilter, "none");
        await mode("on", "standard");
      }
      await reveal(page, "status-technical");
      await checkSurface('[data-key="status-technical"]', '[data-key="boot-protection"] .info-list');
      assert.equal(await page.locator('[data-key="storage"] .storage-panel').evaluate(el => getComputedStyle(el).backdropFilter), "none", "nested surfaces must not add a second blur pass");
      await navigate(page, "modules");
      await page.locator(`${selector("module-detail")}[data-id="beta_audio"]`).click();
      const strategy = page.locator('[data-key="module-mode"] > .row-list');
      const option = page.locator('[data-key="module-mode"] > .setting-row');
      const first = await strategy.boundingBox(), second = await option.boundingBox();
      assert.ok(first && second && second.y - (first.y + first.height) >= 10);
      await checkSurface('[data-key="module-mode"] > .setting-row', '[data-key="module-mode"] > .row-list');
      await checkSurface('[data-key="module-rules"] .empty-state', '[data-key="module-mode"] > .row-list');
    }, { touch: true });

    await runCase(project, "dusk-basin-palette", async (page) => {
      const sample = (theme, custom = false) => page.evaluate(([theme, custom]) => {
        const root = document.documentElement;
        Object.assign(root.dataset, { theme, blur: "on", contrast: "standard" });
        if (custom) root.dataset.wallpaper = "true";
        else delete root.dataset.wallpaper;
        const card = document.querySelector('[data-key="boot-protection"] .info-list');
        const canvas = document.getElementById("wallpaper");
        return [getComputedStyle(card).backgroundColor, getComputedStyle(canvas, "::after").backgroundImage];
      }, [theme, custom]);
      await page.locator('[data-key="boot-protection"] .info-list').waitFor();
      const [lightGlass, lightScrim] = await sample("light");
      const [darkGlass, darkScrim] = await sample("dark");
      assert.match(lightGlass, /^rgba\(/);
      assert.match(darkGlass, /^rgba\(/);
      assert.notEqual(lightGlass, darkGlass);
      assert.match(lightScrim, /^linear-gradient\(/);
      assert.match(darkScrim, /^linear-gradient\(/);
      assert.notEqual(lightScrim, darkScrim);
      const [, customScrim] = await sample("dark", true);
      assert.equal(customScrim, "none");
      await sample("dark");
    }, { touch: true });

    await runCase(project, "status-card-spacing-and-hosts-backup-icon", async (page) => {
      const protection = page.locator('[data-key="boot-protection"]');
      const summary = await protection.locator(".info-list").boundingBox();
      const history = await protection.locator(".row-list").boundingBox();
      assert.ok(summary && history && history.y - (summary.y + summary.height) >= 12,
        "The boot history card must not touch the bootloop summary");
      await navigate(page, "hosts");
      const icon = page.locator(`${selector("hosts-import-preview")} .row-symbol svg`);
      await icon.waitFor();
      const href = await icon.locator("use").getAttribute("href");
      assert.match(href, /#(?:kg-icon-)?file-search$/);
      await page.waitForFunction((action) => {
        const symbol = document.querySelector(`[data-action="${action}"] .row-symbol svg`);
        return symbol && symbol.getBBox().width > 0;
      }, "hosts-import-preview");
    }, { touch: true });

    await runCase(project, "features-sections-remain-readable-over-bright-wallpaper", async page => {
      await navigate(page, "features");
      await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.wallpaper = "true";
        root.style.setProperty("--wallpaper-image", "linear-gradient(120deg, white, #ffc39d)");
        root.dataset.blur = "on";
      });
      await page.setViewportSize({ width: 320, height: 740 });
      const panel = page.locator('[data-key="feature-diagnostics"]');
      const advanced = page.locator('[data-key="feature-advanced"]');
      const style = (node, key) => node.evaluate((element, property) => getComputedStyle(element)[property], key);
      const alpha = node => node.evaluate(element => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = getComputedStyle(element).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] / 255;
      });
      for (const surface of [panel, advanced]) {
        const opacity = await alpha(surface);
        const sharedColor = await surface.evaluate(el => {
          const sample = document.createElement("span");
          sample.style.background = "var(--glass)";
          el.append(sample);
          const color = getComputedStyle(sample).backgroundColor;
          sample.remove();
          return color;
        });
        assert.ok(opacity > 0 && opacity < 1, "feature surfaces should retain visible translucency");
        assert.equal(await style(surface, "backgroundColor"), sharedColor, "Features and Status should use the same glass tint");
        assert.match(await style(surface, "backdropFilter"), /blur/);
        assert.match(await style(surface, "boxShadow"), /inset/);
      }
      await reveal(page, "feature-advanced");
      const inner = advanced.locator('[data-legacy-surface="feature-controls"] > .section').first();
      assert.equal(await style(inner, "backdropFilter"), "none");
      assert.equal(await style(panel, "borderRadius"), "26px");
      const toolbar = panel.locator(".toolbar");
      assert.equal(await style(toolbar, "backgroundColor"), "rgba(0, 0, 0, 0)");
      assert.equal(await style(toolbar, "backdropFilter"), "none");
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth));
      const nav = page.locator(".side-nav");
      assert.notEqual(await style(nav, "backgroundColor"), "rgba(0, 0, 0, 0)");
      await page.evaluate(() => { document.documentElement.dataset.blur = "off"; });
      assert.equal(await style(panel, "backdropFilter"), "none", "performance mode must not force blur");
      await page.evaluate(() => {
        document.documentElement.dataset.blur = "on";
        document.documentElement.dataset.contrast = "high";
      });
      assert.equal(await style(panel, "borderRadius"), "26px");
      assert.equal(await alpha(panel), 1);
      assert.equal(await alpha(advanced), 1);
      assert.equal(await style(panel, "backdropFilter"), "none");
      assert.equal(await style(advanced, "backdropFilter"), "none");
      assert.equal(await style(panel.locator("h2"), "backgroundColor"), "rgba(0, 0, 0, 0)");
    }, { touch: true });

    await runCase(project, "drag-from-anywhere-opens-and-dismisses-the-side-menu-without-tab-swipes", async page => {
      const cdp = await page.context().newCDPSession(page);
      const tab = () => page.evaluate(() => new URL(location.href).searchParams.get("tab"));
      const menuOpen = () => page.evaluate(() => document.getElementById("app").classList.contains("menu-open"));
      async function swipe(x, y, dx, dy) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 5; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove",
            touchPoints: [{ x: x + dx * i / 5, y: y + dy * i / 5 }] });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      await page.locator('[data-key="overview"]').waitFor();
      await swipe(260, 250, -140, 2);
      await swipe(126, 250, 40, 2);
      assert.equal(await tab(), "status", "horizontal swipes must not change tabs");
      assert.equal(await menuOpen(), false, "a leftward drag and a short drag must not open the menu");
      await swipe(20, 254, -10, -110);
      await swipe(20, 250, 30, 0);
      assert.equal(await menuOpen(), false, "vertical and short edge gestures must not open the menu");

      // The drawer must follow the finger before the release decides.
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 150, y: 300 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 240, y: 301 }] });
      const tracking = await page.evaluate(() => {
        const nav = document.getElementById("side-nav");
        const scrim = document.getElementById("menu-scrim");
        return { transform: nav.style.transform, opacity: Number(scrim.style.opacity),
          open: document.getElementById("app").classList.contains("menu-open"),
          dragging: document.getElementById("app").classList.contains("menu-dragging") };
      });
      assert.equal(tracking.dragging, true, "a horizontal drag must move the drawer");
      assert.match(tracking.transform, /^translateX\(-\d/, "the drawer must follow the finger");
      assert.ok(tracking.opacity > 0.1 && tracking.opacity < 0.6, "the scrim must fade with the drag: " + tracking.opacity);
      assert.equal(tracking.open, false, "the drawer must not commit before release");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForFunction(() => !document.getElementById("app").classList.contains("menu-dragging"));
      assert.equal(await menuOpen(), false, "a drag less than 40% must settle back closed");
      assert.equal(await page.locator("#side-nav").evaluate(el => el.style.transform), "", "release must clear inline styles");

      await page.evaluate(() => {
        window.cardTaps = 0;
        document.querySelector(".workspace").addEventListener("click", event => {
          if (!event.target.closest('[data-action="boot-inventory"]')) return;
          window.cardTaps++;
          event.stopPropagation();
        });
      });
      const card = page.locator(selector("boot-inventory"));
      await card.scrollIntoViewIfNeeded();
      const box = await card.boundingBox();
      assert.ok(box);
      await swipe(box.x + 4, box.y + box.height / 2, 180, 2);
      await page.locator("#side-nav").waitFor({ state: "visible" });
      assert.equal(await menuOpen(), true, "a drag from the middle must open the side menu");
      assert.equal(await page.locator('#page-heading [data-action="menu"]').getAttribute("aria-expanded"), "true");
      assert.equal(await tab(), "status", "opening the menu must not change tabs");
      assert.equal(await page.evaluate(() => window.cardTaps), 0, "the drag must not activate an underlying card");

      await swipe(360, 250, -200, 2);
      await page.locator("#side-nav").waitFor({ state: "hidden" });
      assert.equal(await menuOpen(), false, "a drag on the scrim must close the side menu");
      assert.equal(await page.locator('#page-heading [data-action="menu"]').getAttribute("aria-expanded"), "false");

      await swipe(160, 300, 180, 2);
      await page.locator("#side-nav").waitFor({ state: "visible" });
      await swipe(120, 300, -200, 2);
      await page.locator("#side-nav").waitFor({ state: "hidden" });
      assert.equal(await menuOpen(), false, "a drag on the drawer must close the side menu");
      assert.equal(await tab(), "status", "closing the drawer with a drag must not activate a nav item");

      await navigate(page, "modules");
            const input = page.locator('input[data-field="module-search"]');
      await input.tap();
      await swipe(20, 250, 140, 0);
      assert.equal(await menuOpen(), false, "a focused text field must block the menu drag");
      await navigate(page, "settings");
      await page.locator('[data-action="preference"][data-key="theme"]').tap();
      await page.locator("#editor").waitFor();
      await swipe(20, 240, 140, 0);
      assert.equal(await menuOpen(), false, "an open dialog must block the menu drag");
      assert.equal(await page.locator("#editor").isVisible(), true);
      await page.locator(selector("close-dialog")).tap();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await openView(page, "workspaces");
      await swipe(40, 240, 180, 0);
      await page.locator("#side-nav").waitFor({ state: "visible" });
      assert.match(page.url(), /view=workspaces/);
    }, { touch: true });

    await runCase(project, "touch-taps-still-open-a-card-after-swipe-support", async page => {
      const panel = page.locator('details[data-key="status-technical"]');
      const summary = panel.locator(":scope > summary");
      assert.equal(await panel.evaluate(el => el.open), false);
      await summary.tap();
      await page.waitForFunction(() => document.querySelector('details[data-key="status-technical"]').open);
      assert.equal(new URL(page.url()).searchParams.get("tab"), "status");
    }, { touch: true });

    await runCase(project, "daily-actions-come-before-advanced-settings", async page => {
      const above = async (first, second) => assert.ok(await page.locator(first).evaluate(
        (el, selector) => Boolean(el.compareDocumentPosition(document.querySelector(selector)) & Node.DOCUMENT_POSITION_FOLLOWING), second));
      await page.locator('[data-key="overview"]').getByText(/Mount command this boot/).waitFor();
      await navigate(page, "modules");
      await above("#module-results", '[data-key="apk-management"]');
      await navigate(page, "hosts");
      await above('[data-key="hosts-live"]', '[data-key="hosts-advanced"]');
      await navigate(page, "settings");
      await above('[data-key="diagnose-export"]', '[data-key="settings-advanced"]');
      assert.equal(await page.locator('details[data-key="logging-settings"]').count(), 0);
    }, { touch: true });

    await runCase(project, "matte-wallpapers-apply-offline-and-persist", async page => {
      await navigate(page, "settings");
      const wallpaper = page.locator("#wallpaper");
      const background = () => wallpaper.evaluate(node => getComputedStyle(node).backgroundImage);
      await reveal(page, "background");
      const artworks = new Set();
      await page.context().setOffline(true);
      for (const name of ["Tide", "Iris", "Jade", "Ember"]) {
        const choice = page.getByRole("button", { name, exact: true });
        await choice.tap();
        await page.locator(`html[data-wallpaper-preset="${name}"]`).waitFor();
        await page.getByRole("button", { name, exact: true, pressed: true }).waitFor();
        const rendered = await background();
        assert.match(rendered, /gradient/);
        assert.match(rendered, /(?:data:image\/svg\+xml|\/wallpapers\/[^"]+\.svg)/);
        artworks.add(rendered);
      }
      assert.equal(artworks.size, 4, "each preset needs its own illustration");
      await page.context().setOffline(false);
      await page.reload({ waitUntil: "networkidle" });
      await page.locator('html[data-wallpaper-preset="Ember"]').waitFor();
      await reveal(page, "background");
      await page.locator(selector("reset-background")).tap();
      await page.locator('html[data-wallpaper]').waitFor({ state: "detached" });
    }, { touch: true });

    await runCase(project, "small-screen-separates-everyday-actions-from-details", async page => {
      await page.setViewportSize({ width: 320, height: 720 });
      const cases = [
        ["status", '[data-key="overview"]', "status-technical", '[data-key="mount-summary"]'],
        ["modules", '[data-field="module-search"]', "apk-management", selector("apk-stage")],
        ["kasumi", '[data-key="kernel-compatibility"]', "kasumi-links", '[data-view="lkm"]'],
        ["features", selector("features-diagnose"), "feature-advanced", '[data-key="feature-engine"]'],
        ["hosts", '[data-key="hosts-live"]', "hosts-advanced", '[data-key="dns-routing"]'],
        ["settings", '[data-key="preferences"]', "settings-advanced", '[data-key="workspaces-link"]'],
      ];
      for (const [tab, primary, key, secondary] of cases) {
        await navigate(page, tab);
        await page.locator(primary).waitFor();
        const details = page.locator(`details[data-key="${key}"]`);
        const hidden = details.locator(secondary);
        assert.equal(await details.evaluate(el => el.open), false, tab);
        assert.equal(await hidden.isVisible(), false, tab);
        const workspace = page.locator(".workspace");
        const compactHeight = await workspace.evaluate(el => el.scrollHeight);
        await reveal(page, key);
        await hidden.waitFor();
        if (tab === "features") {
          const expandedHeight = await workspace.evaluate(el => el.scrollHeight);
          assert.ok(compactHeight < expandedHeight / 2, "the Features landing screen should be less than half as tall");
        }
        await page.locator('#page-heading [data-action="refresh"]').click();
        assert.equal(await details.evaluate(el => el.open), true, "refresh should not collapse an open section");
        await details.locator(":scope > summary").click();
        assert.equal(await details.evaluate(el => el.open), false, tab);
      }
    }, { touch: true });

    await runCase(project, "settings-guard-preserves-unrelated-open-panels", async page => {
      await navigate(page, "settings");
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      const background = page.locator('[data-key="background"]');
      await background.locator("summary").click();
      await background.locator(".gallery button").first().waitFor();
      await page.evaluate(() => {
        const background = document.querySelector('[data-key="background"]');
        window.settingsSavedGallery = background.querySelector(".gallery button");
        window.settingsSavedLogging = document.querySelector('[data-key="logging-settings"]');
        window.settingsGalleryMutations = 0;
        const observer = new MutationObserver(records => { window.settingsGalleryMutations += records.length; });
        observer.observe(background.querySelector(".gallery"), { subtree: true, childList: true, attributes: true, characterData: true });
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        window.settingsTemplateNodes = 0;
        Object.defineProperty(Element.prototype, "innerHTML", { ...descriptor, set(value) {
          descriptor.set.call(this, value);
          if (this instanceof HTMLTemplateElement) window.settingsTemplateNodes += this.content.querySelectorAll("*").length;
        }});
      });
      const toggle = page.locator('md-switch[data-field="debug"]');
      await toggle.click();
      await page.waitForFunction(() => window.__kagamiFixture.config.debug === true);
      await page.locator('[data-key="save-config:debug"]').getByText("Saved and applied", { exact: true }).waitFor();
      const evidence = await page.evaluate(() => ({
        nodes: window.settingsTemplateNodes,
        mutations: window.settingsGalleryMutations,
        sameGallery: window.settingsSavedGallery === document.querySelector('[data-key="background"] .gallery button'),
        sameLogging: window.settingsSavedLogging === document.querySelector('[data-key="logging-settings"]'),
        open: document.querySelector('[data-key="background"]').open && window.settingsSavedLogging.open,
      }));
      console.log("SETTINGS GUARD", project, JSON.stringify(evidence));
      const { nodes, ...stable } = evidence;
      assert.ok(nodes <= 2, "Only a small status template may be parsed");
      assert.deepEqual(stable, { mutations: 0, sameGallery: true, sameLogging: true, open: true });
    });
    await runCase(project, "settings-layering-is-readable-at-mobile-widths", async page => {
      await navigate(page, "settings");
      const preferences = page.locator('[data-key="preferences"] > .row-list');
      const appearance = page.locator('[data-key="preferences"] [data-key="theme"]');
      for (const width of [320, 390, 600]) {
        await page.setViewportSize({width, height: 820});
        await assertNoOverflow(page);
        assert.equal(await preferences.evaluate(el => getComputedStyle(el).borderRadius), "16px");
        assert.equal(await appearance.locator(".row-symbol").evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
        assert.ok(await appearance.evaluate(el => el.getBoundingClientRect().height >= 48));
      }
      await page.evaluate(() => { document.documentElement.dataset.contrast = "high"; });
      assert.equal(await preferences.evaluate(el => getComputedStyle(el).backdropFilter), "none");
      await appearance.tap();
      await page.locator("#editor").waitFor();
    }, { touch: true });

    await runCase(project, "local-background", async (page) => {
      await navigate(page, "settings");
      const input = page.locator("#background-file");
      const choose = page.locator(selector("choose-background"));
      const reset = page.locator(selector("reset-background"));
      const filter = locator => locator.evaluate(el => getComputedStyle(el).backdropFilter);
      const glass = page.locator('[data-key="preferences"] .row-list');
      const canvas = page.locator("#wallpaper");
      const custom = page.locator("html[data-wallpaper]");
      await reveal(page, "background");
      const picker = page.waitForEvent("filechooser");
      await choose.click();
      await (await picker).setFiles(path.join(root, "webui/banner.jpg"));
      await custom.waitFor();
      assert.equal(await filter(canvas), "none");
      assert.equal(await canvas.evaluate(el => getComputedStyle(el).filter), "none");
      assert.match(await filter(glass), /blur/);
      assert.equal(await filter(page.locator('[data-key="glass-blur"]')), "none");
      await page.reload({ waitUntil: "networkidle" });
      await custom.waitFor();
      const photo = () => canvas.evaluate(el => getComputedStyle(el).backgroundImage);
      const original = await photo();
      assert.match(original, /blob:/);
      await input.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("bad") });
      await page.getByText(/Choose a valid JPEG/).waitFor();
      assert.equal(await photo(), original);
      const huge = Buffer.alloc(32);
      huge.writeUInt32BE(0x89504e47);
      huge.write("IHDR", 12);
      huge.writeUInt32BE(8000, 16);
      huge.writeUInt32BE(8000, 20);
      await input.setInputFiles({ name: "large.png", mimeType: "image/png", buffer: huge });
      await page.getByText(/16 megapixels/).waitFor();
      assert.equal(await photo(), original);
      await page.locator("md-switch[data-ui-blur]").click();
      assert.equal(await filter(glass), "none");
      assert.equal(await photo(), original);
      await reveal(page, "background");
      await reset.click();
      await custom.waitFor({ state: "detached" });
      await page.reload({ waitUntil: "networkidle" });
      await reveal(page, "background");
      await page.getByText(/JPEG, PNG or WebP ·/).waitFor();
      assert.equal(await custom.count(), 0);
      assert.doesNotMatch(await photo(), /blob:/);
      const defaultPhoto = await photo();
      assert.match(defaultPhoto, /wallpapers\/dusk-basin\.svg|data:image\/svg\+xml/);
      assert.doesNotMatch(defaultPhoto, /data:image\/webp/);
      await page.getByText("Dusk Basin", { exact: true }).waitFor();
      await assertNoOverflow(page);
    });

    await runCase(project, "wallpaper-bounded-decode-and-release", async page => {
      await navigate(page, "settings");
      await page.evaluate(async () => {
        const source = document.createElement("canvas");
        source.width = 2200;
        source.height = 1200;
        const color = source.getContext("2d");
        const gradient = color.createLinearGradient(0, 0, 2200, 1200);
        gradient.addColorStop(0, "#0f4168");
        gradient.addColorStop(1, "#f1b48c");
        color.fillStyle = gradient;
        color.fillRect(32, 32, 2136, 1136);
        const encoded = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
        const cases = {};
        for (const mime of ["image/png", "image/webp"]) {
          const blob = await encoded(source, mime);
          const bitmap = await createImageBitmap(blob);
          const baseline = document.createElement("canvas");
          baseline.width = 1920;
          baseline.height = Math.round(1200 * 1920 / 2200);
          const pixels = baseline.getContext("2d");
          pixels.fillStyle = "#162641";
          pixels.fillRect(0, 0, baseline.width, baseline.height);
          pixels.drawImage(bitmap, 0, 0, baseline.width, baseline.height);
          const jpeg = await encoded(baseline, "image/jpeg", .86);
          bitmap.close();
          cases[mime] = { blob, jpeg };
        }
        window.wallpaperProbe = { cases };
        const create = window.createImageBitmap.bind(window);
        window.createImageBitmap = async (...args) => {
          const result = await create(...args);
          window.wallpaperProbe.bitmap = result;
          return result;
        };
        const slice = Blob.prototype.slice;
        Blob.prototype.slice = function(start, end, type) {
          if (this instanceof File && this.name.startsWith("memory-fixture.")) {
            window.wallpaperProbe.slices.push([start, end]);
          }
          return slice.call(this, start, end, type);
        };
        const toBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
          if (type === "image/jpeg") {
            const probe = window.wallpaperProbe;
            probe.closedBeforeEncode = probe.bitmap.width === 0 && probe.bitmap.height === 0;
            probe.output = this;
            probe.dimensions = [this.width, this.height];
          }
          return toBlob.call(this, callback, type, quality);
        };
      });
      for (const [mime, ext] of [["image/png", "png"], ["image/webp", "webp"]]) {
        const old = await page.evaluate(() => document.documentElement.style.getPropertyValue("--wallpaper-image"));
        await page.evaluate(([mime, ext]) => {
          window.wallpaperProbe.slices = [];
          const transfer = new DataTransfer();
          transfer.items.add(new File([window.wallpaperProbe.cases[mime].blob], "memory-fixture." + ext, { type: mime }));
          const input = document.getElementById("background-file");
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }, [mime, ext]);
        await page.waitForFunction(old => {
          const current = document.documentElement.style.getPropertyValue("--wallpaper-image");
          return current.includes("blob:") && current !== old;
        }, old);
        assert.deepEqual(await page.evaluate(async mime => {
          const p = window.wallpaperProbe;
          const url = document.documentElement.style.getPropertyValue("--wallpaper-image").match(/blob:[^"\)]+/)[0];
          const actual = new Uint8Array(await (await fetch(url)).arrayBuffer());
          const expected = new Uint8Array(await p.cases[mime].jpeg.arrayBuffer());
          return {
            slices: p.slices, closedBeforeEncode: p.closedBeforeEncode, dimensions: p.dimensions,
            released: [p.output.width, p.output.height],
            exact: actual.length === expected.length && actual.every((byte, idx) => byte === expected[idx]),
          };
        }, mime), { slices: [[0, 32]], closedBeforeEncode: true, dimensions: [1920, 1047], released: [0, 0], exact: true });
      }
    });

    await runCase(project, "background-storage-unavailable", async (page) => {
      await page.addInitScript(() => Object.defineProperty(window, "indexedDB", {
        get() { throw new DOMException("Storage disabled", "SecurityError"); }
      }));
      await page.reload({ waitUntil: "networkidle" });
      await navigate(page, "settings");
      await page.getByText(/Could not access background storage/).waitFor();
      await page.locator("#background-file").setInputFiles(path.join(root, "webui/banner.jpg"));
      await page.getByText(/Could not access background storage/).waitFor();
      assert.equal(await page.locator("html[data-wallpaper]").count(), 0);
      await navigate(page, "status");
      await page.locator('[data-key="overview"]').waitFor();
    });

    await runCase(project, "side-menu-glass-and-active-tab", async page => {
      await page.setViewportSize({width: 320, height: 740});
      await ensureMenu(page);
      const menu = page.locator(".side-nav");
      const sample = () => menu.evaluate(el => {
        const base = getComputedStyle(el);
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        context.fillStyle = base.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return { blur: base.backdropFilter, alpha: context.getImageData(0, 0, 1, 1).data[3] / 255 };
      });
      for (const mode of ["light", "dark"]) {
        await page.emulateMedia({colorScheme: mode});
        const glass = await sample();
        assert.match(glass.blur, /blur/);
        assert.ok(glass.alpha > 0.3 && glass.alpha < 0.8, "menu background alpha " + glass.alpha);
      }
      await menu.locator('[data-tab="hosts"]').tap();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("tab") === "hosts");
      await page.locator('.side-nav [data-tab="hosts"][aria-current="page"]').waitFor({ state: "attached" });
      assert.equal(await page.evaluate(() => document.getElementById("app").classList.contains("menu-open")), false);
      await assertNoOverflow(page);
      await ensureMenu(page);
      await page.evaluate(() => { document.documentElement.dataset.blur = "off"; });
      const performanceMode = await sample();
      assert.equal(performanceMode.blur, "none");
      await page.evaluate(() => {
        document.documentElement.dataset.blur = "on";
        document.documentElement.dataset.contrast = "high";
      });
      const high = await sample();
      assert.equal(high.blur, "none");
      assert.equal(high.alpha, 1);
    }, {touch: true});
    await runCase(project, "side-menu-lists-tabs-and-pins-actions", async page => {
      const menu = page.locator(".side-nav");
      for (const width of [320, 386, 600]) {
        await page.setViewportSize({width, height: 800});
        await ensureMenu(page);
        assert.equal(await menu.locator("#side-links .nav-item").count(), 5);
        assert.equal(await menu.locator("#side-actions .nav-item").count(), 2);
        for (const tab of ["modules", "kasumi", "features", "hosts", "settings", "status"]) {
          await navigate(page, tab);
          const active = menu.locator(`[data-tab="${tab}"]`);
          assert.equal(await active.getAttribute("aria-current"), "page");
          assert.ok(await active.getAttribute("aria-label"));
          assert.equal(await page.locator('.side-nav [aria-current="page"]').count(), 1);
          const labels = await page.locator("#side-links .nav-label").allTextContents();
          assert.deepEqual(labels, ["Status", "Modules", "Kasumi Next", "Mount Lab", "Hosts & DNS"]);
          await assertNoOverflow(page);
        }
      }
      await page.setViewportSize({width: 900, height: 800});
      assert.equal(await page.locator(".side-nav").isVisible(), true);
      assert.equal(await page.locator("#side-links .nav-label").last().isVisible(), true);
    }, {touch: true});
    await runCase(project, "side-menu-keyboard-focus-trap-and-return", async page => {
      const menu = page.locator(".side-nav");
      const menuButton = page.locator('#page-heading [data-action="menu"]');
      const focused = () => page.evaluate(() => {
        const element = document.activeElement;
        return {
          inMenu: Boolean(element?.closest("#side-nav")),
          tab: element?.dataset.tab || null,
          view: element?.dataset.view || null,
        };
      });
      await ensureMenu(page);
      assert.equal(await menu.isVisible(), true);
      assert.equal((await focused()).tab, "status");
      const forward = [];
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press("Tab");
        const active = await focused();
        assert.equal(active.inMenu, true, `Tab left the open drawer at step ${i + 1}: ${JSON.stringify(active)}`);
        forward.push(active.tab || active.view);
      }
      assert.deepEqual(forward, ["modules", "kasumi", "features", "hosts", "settings", "about", "status"]);
      const backward = [];
      for (let i = 0; i < 2; i++) {
        await page.keyboard.press("Shift+Tab");
        const active = await focused();
        assert.equal(active.inMenu, true, `Shift+Tab left the open drawer at step ${i + 1}: ${JSON.stringify(active)}`);
        backward.push(active.tab || active.view);
      }
      assert.deepEqual(backward, ["about", "settings"]);

      await page.keyboard.press("Escape");
      await page.locator("#side-nav").waitFor({ state: "hidden" });
      assert.equal(await menuButton.evaluate(el => document.activeElement === el), true, "Escape must focus the menu button");
      assert.equal(await menuButton.getAttribute("aria-expanded"), "false");

      await ensureMenu(page);
      await page.locator("#menu-scrim").click({ position: { x: 370, y: 80 } });
      await page.locator("#side-nav").waitFor({ state: "hidden" });
      assert.equal(await menuButton.evaluate(el => document.activeElement === el), true, "Closing the menu must focus the menu button");

      await ensureMenu(page);
      await page.locator('#side-nav [data-tab="status"]').click();
      await page.locator("#side-nav").waitFor({ state: "hidden" });
      assert.equal(await menuButton.evaluate(el => document.activeElement === el), true, "Choosing the current tab must focus the menu button");
    });
    await runCase(project, "desktop-rtl-sidebar-width-and-no-overlap", async page => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl");
      for (const width of [840, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await page.locator("#side-nav").waitFor({ state: "visible" });
        const geometry = await page.evaluate(() => {
          const box = element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, width: rect.width };
          };
          return {
            viewport: innerWidth,
            nav: box(document.querySelector("#side-nav")),
            workspace: box(document.querySelector(".workspace")),
            content: box(document.querySelector("#page-content")),
            heading: box(document.querySelector("#page-heading")),
          };
        });
        assert.ok(Math.abs(geometry.nav.width - 208) <= 1, `RTL sidebar width at ${width}px: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.nav.left > geometry.viewport / 2, `RTL sidebar must sit on the right: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.nav.right <= geometry.viewport - 11, `RTL sidebar must keep its edge gap: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.workspace.right <= geometry.nav.left + 1, `workspace overlaps RTL sidebar: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.content.right <= geometry.nav.left + 1, `content overlaps RTL sidebar: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.heading.right <= geometry.nav.left + 1, `heading overlaps RTL sidebar: ${JSON.stringify(geometry)}`);
        await assertNoOverflow(page);
      }
    }, { fixture: { language: "ar" } });
    await runCase(project, "side-menu-touch-taps-and-scroll-survive", async page => {
      const client = await page.context().newCDPSession(page);
      const send = (type, x, y) => client.send("Input.dispatchTouchEvent", {
        type, touchPoints: type === "touchEnd" ? [] : [{ x, y }]
      });
      await ensureMenu(page);
      const menu = page.locator(".side-nav");
      const tab = menu.locator('[data-tab="status"]');
      const box = await tab.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.evaluate(() => {
        window.menuClicks = 0;
        document.querySelector(".side-nav").addEventListener("click", () => window.menuClicks++);
      });
      await send("touchStart", x, y);
      await send("touchMove", x + 36, y);
      await send("touchEnd");
      assert.equal(await page.evaluate(() => window.menuClicks), 0);
      await page.touchscreen.tap(x, y);
      await page.waitForFunction(() => new URL(location.href).searchParams.get("tab") === "status");
      assert.equal(await page.evaluate(() => window.menuClicks), 1);
      await ensureMenu(page);
      const settings = page.locator('#side-actions [data-tab="settings"]');
      const settingsBox = await settings.boundingBox();
      await page.touchscreen.tap(settingsBox.x + settingsBox.width / 2, settingsBox.y + settingsBox.height / 2);
      await page.waitForFunction(() => new URL(location.href).searchParams.get("tab") === "settings");
      assert.equal(await page.evaluate(() => window.menuClicks), 2);
    }, { query: "?tab=settings", touch: true });
    await runCase(project, "glass-tab-frame-stability", async page => {
      await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "dark" });
      await page.setViewportSize({ width: 1280, height: 844 });
      // Sample from the click itself. Waiting for navigation to settle misses the flash.
      const failures = await page.evaluate(async () => {
        const errors = [];
        for (const tab of ["modules", "kasumi", "hosts", "settings", "status"]) {
          document.querySelector(`.side-nav [data-tab="${tab}"]`).click();
          const start = performance.now();
          do {
            // Read the connected viewport on each frame, including immediately
            // after the click; the previous route's element has been detached.
            const main = document.getElementById("page-content");
            const style = main && getComputedStyle(main);
            if (main?.dataset.pageTab !== tab || style.opacity !== "1" || style.transform !== "none") {
              errors.push([tab, main?.dataset.pageTab, style?.opacity, style?.transform]);
              break;
            }
            await new Promise(requestAnimationFrame);
          } while (performance.now() - start < 320);
        }
        return errors;
      });
      assert.deepEqual(failures, []);
    });

    await runCase(project, "rendered-glass-surfaces", async (page) => {
      async function checkGlass(selector, min = 0.19, max = 0.23, insetRim = true) {
        const style = await page.locator(selector).first().evaluate(el => {
          const css = getComputedStyle(el);
          // Resolve either rgba() or color() serialization to a pixel.
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.fillStyle = css.backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          return { alpha: ctx.getImageData(0, 0, 1, 1).data[3] / 255,
            filter: css.backdropFilter, shadow: css.boxShadow };
        });
        assert.ok(style.alpha >= min && style.alpha <= max, selector + " alpha " + style.alpha);
        assert.match(style.filter, /blur\(.+\) saturate\(/, selector);
        if (insetRim) assert.match(style.shadow, /inset/, selector);
        else assert.equal(style.shadow, "none", selector);
      }
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        for (const selector of [".metric", '[data-key="status-technical"]']) await checkGlass(selector);
        await checkGlass(".side-nav", 0.3, 0.8);
        await checkGlass('[data-key="overview"]', 0, 0.02);
        await navigate(page, "modules");
        await checkGlass(".module-row");
        assert.equal(await page.locator("#module-results .row-list").evaluate(el => getComputedStyle(el).backdropFilter), "none");
        await navigate(page, "settings");
        await checkGlass('[data-key="settings-advanced"]', 0.92, 0.96, false);
        await checkGlass('[data-key="preferences"] .row-list', 0.92, 0.96, false);
        await page.locator('[data-action="preference"][data-key="theme"]').click();
        await checkGlass("#editor[open]", 0.81, 0.85);
        await page.keyboard.press("Escape");
        await page.locator("#editor").waitFor({ state: "hidden" });
        await navigate(page, "status");
      }
    });

    await runCase(project, "quick-guide-covers-features-and-opens-offline", async page => {
      await page.setViewportSize({width: 320, height: 740});
      await navigate(page, "settings");
      await openView(page, "about");
      await page.context().setOffline(true);
      await page.getByRole("button", {name: "Open Kagami quick guide", exact: true}).click();
      const guide = page.locator("#editor .quick-guide");
      await guide.waitFor();
      assert.equal(await guide.locator(".quick-guide-group").count(), 7);
      const labels = await guide.locator("dt").allTextContents();
      for (const label of [
        "Run feature diagnostics", "Enable Kasumi Next", "Enable Stealth", "Policy owner", "Check UID decision",
        "Mount hide", "Hide OverlayFS xattrs", "Maps spoof", "Statfs spoof", "SELinux Guard",
        "Kstat spoof", "Merge directory", "Managed hide", "Rule bypass policy", "Safe rule retirement",
        "Process camouflage", "Property spoof", "uname spoof", "Cmdline spoof", "Whiteout rules",
        "statx override", "d_path cleanup", "Unload quiesce", "Kernel Hooks",
      ]) assert.ok(labels.some(value => value.includes(label)), label);
      const diagnostics = guide.locator(".quick-guide-group").filter({hasText:"Mount Lab · Diagnostics"});
      await diagnostics.locator("summary").click();
      await diagnostics.getByText("Unsupported / Unavailable this boot", {exact:true}).waitFor();
      await assertNoOverflow(page);
      await page.locator(selector("close-dialog")).click();
      await page.locator("#editor").waitFor({state:"hidden"});
      assert.match(page.url(), /view=about/);
    });

    await runCase(project, "appearance-off-persists-when-android-recreates-webview-storage", async page => {
      await navigate(page, "settings");
      const appearance = page.locator(selector("accessibility-appearance"));
      const motion = page.locator('#editor input[name="motion"]');
      const performance = page.locator("md-switch[data-ui-blur]");
      const write = async (key, enabled) => {
        await page.waitForFunction(([key, value]) => JSON.parse(localStorage.getItem("fixture_device_appearance") ?? "{}")[key] === value, [key, enabled]);
      };
      await performance.click();
      await write("performance", true);
      await appearance.click();
      await motion.check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await write("motion", true);
      await performance.click();
      await write("performance", false);
      await appearance.click();
      await motion.uncheck();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await write("motion", false);
      // Keep the simulated module files but discard the WebView's own keys.
      await page.evaluate(() => {
        localStorage.removeItem("kagami_static_blur");
        localStorage.removeItem("kagami_reduced_motion");
        localStorage.setItem("kagami_static_blur", "off");
        localStorage.setItem("kagami_reduced_motion", "on");
      });
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.documentElement.dataset.blur === "on" &&
        document.documentElement.dataset.motion === "system");
      assert.equal(await performance.evaluate(el => el.selected), false);
      await appearance.click();
      assert.equal(await motion.isChecked(), false);
    });

    await runCase(project, "glass-blur-preference", async (page) => {
      const control = page.locator("md-switch[data-ui-blur]");
      const filter = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backdropFilter);
      assert.match(await filter(".side-nav"), /blur/);
      assert.match(await filter('[data-key="overview"]'), /blur/);
      await navigate(page, "settings");
      assert.equal(await page.locator("#blur-label").textContent(), "Performance mode");
      assert.equal(await control.evaluate(el => el.selected), false);
      await page.locator("#blur-label").click();
      assert.equal(await filter(".side-nav"), "none");
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await control.evaluate(el => el.selected), true);
      await navigate(page, "status");
      assert.equal(await filter('[data-key="overview"]'), "none");
      await page.setViewportSize({ width: 960, height: 760 });
      assert.equal(await filter(".side-nav"), "none");
      await navigate(page, "settings");
      await control.click();
      assert.match(await filter(".side-nav"), /blur/);
      assert.equal(await page.evaluate(() => localStorage.getItem("kagami_static_blur")), "on");
      await page.setViewportSize({ width: 320, height: 740 });
      await assertNoOverflow(page);
    });

    await runCase(project, "responsive-status-english", async (page) => {
      await page.locator('[data-key="overview"]').waitFor();
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      await page.addStyleTag({ content: ":root { --window-inset-left: 26px; --window-inset-bottom: 20px; }" });
      await ensureMenu(page);
      const nav = page.locator(".side-nav");
      const box = await nav.boundingBox();
      assert.ok(box.x >= 26 && box.y + box.height <= page.viewportSize().height - 20);
      assert.equal(await nav.locator("button").first().evaluate(el => getComputedStyle(el).transitionDuration), "0s");
      const sky = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--sky"));
      const light = await sky();
      await page.emulateMedia({ colorScheme: "dark" });
      assert.notEqual(await sky(), light);
      for (const width of [320, 720, 840, 1100]) {
        await page.setViewportSize({ width, height: 820 });
        await assertNoOverflow(page);
        if (width >= 840) assert.ok((await page.locator(".side-nav").boundingBox()).x >= 26);
      }
    }, { fixture: false, query: "?mock=1&tab=status", locale: "tr-TR" });
    await runCase(project, "bypass-module-rule-hide-roundtrip", async (page) => {
      await navigate(page, "modules");
      await page.locator('[data-action="module-detail"][data-id="beta_audio"]').click();
      const moduleSwitch = page.locator('md-switch[data-field="module_bypass"]');
      assert.equal(await moduleSwitch.getAttribute('selected'), null);
      await moduleSwitch.click();
      await page.waitForFunction(() => window.__kagamiFixture.modules.find(m => m.id === 'beta_audio').bypass === true);
      await page.waitForFunction(() => !document.querySelector('md-switch[data-field="module_bypass"]').disabled);
      await page.getByText('Saved and applied to Kasumi Next.', { exact: true }).waitFor();
      await moduleSwitch.click();
      await page.waitForFunction(() => window.__kagamiFixture.modules.find(m => m.id === 'beta_audio').bypass === false);
      await page.locator('[data-action="rule-add"]').click();
      await page.locator('#editor input[name="path"]').fill('/system/bypass-test');
      await page.locator('#editor md-switch[name="bypass"]').click();
      await page.locator(selector("dialog-save")).click(); await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.modules.find(m => m.id === 'beta_audio').rules[0].bypass), true);
      await page.locator('[data-action="rule-edit"][data-path="/system/bypass-test"]').click();
      assert.equal(await page.locator('#editor md-switch[name="bypass"]').evaluate(node => node.selected), true);
      await page.locator('#editor md-switch[name="bypass"]').click();
      await page.locator(selector("dialog-save")).click(); await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.modules.find(m => m.id === 'beta_audio').rules[0].bypass), false);
      await navigate(page, "kasumi");
      await openView(page, "hide");
      const hideSwitch = page.locator('md-switch[data-field="hide_bypass"]').first();
      assert.equal(await hideSwitch.isVisible(), false);
      await page.locator('.hide-options summary').first().click();
      await hideSwitch.click();
      await page.waitForFunction(() => window.__kagamiFixture.hideBypasses?.['/data/local/tmp/fixture-hidden'] === true);
      await page.waitForFunction(() => {
        const control = document.querySelector('md-switch[data-field="hide_bypass"]');
        return control.selected && !control.disabled;
      });
      await hideSwitch.evaluate(async control => {
        await control.updateComplete;
        await Promise.all(control.shadowRoot.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
      });
      await page.locator('.hide-options summary').first().click();
      assert.equal(await hideSwitch.isVisible(), false);
      await page.locator('.hide-options summary').getByText('Global', { exact: true }).waitFor();
      const applies = await page.evaluate(() => window.__kagamiFixture.commands.filter(command => command.includes('module apply')));
      assert.equal(applies.length, 4, 'Each completed module edit applies its saved rules');
      await assertNoOverflow(page);
    });
    await runCase(project, 'bypass-module-apply-failure-retry', async (page) => {
      await page.locator('md-switch[data-field="module_bypass"]').click();
      await page.getByText(/Saved, but runtime application failed/).first().waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.modules.find(module => module.id === 'beta_audio').bypass), true);
      await page.locator('[data-action="retry-mutation"][data-key="module:beta_audio:bypass"]').click();
      await page.getByText('Saved and applied to Kasumi Next.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter(command => command.includes('module apply')).length), 2);
    }, { query: '?tab=modules&view=module&id=beta_audio', fixture: { failures: { 'module apply': 1 } } });
    await runCase(project, 'bypass-module-reboot-pending', async (page) => {
      await page.locator('md-switch[data-field="module_bypass"]').click();
      await page.getByText('Saved changes are used at the next boot.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.modules.find(module => module.id === 'alpha_fonts').runtime.backend), 'overlay');
      assert.equal(await page.getByText('Saved and applied to Kasumi Next.', { exact: true }).count(), 0);
    }, { query: '?tab=modules&view=module&id=alpha_fonts' });
    await runCase(project, 'hide-bypass-collapsed-editor', async (page) => {
      await page.locator('[data-action="hide-add"]').first().click();
      const toggle = page.locator('#editor md-switch[name="bypass"]');
      assert.equal(await toggle.isVisible(), false);
      await page.locator('#editor details summary').click();
      await toggle.click();
      await page.locator('#editor input[name="value"]').fill('/system/global-new');
      await page.evaluate(() => { window.__kagamiFixture.held.push('hide add'); });
      await page.locator(selector('dialog-save')).click();
      await page.waitForFunction(() => document.querySelector('#editor md-switch[name="bypass"]').disabled);
      await page.evaluate(() => window.__kagamiFixture.release());
      await page.locator('#editor').waitFor({ state: 'hidden' });
      await page.locator('.hide-options summary').filter({ hasText: '/system/global-new' }).getByText('Global', { exact: true }).waitFor();
      await navigate(page, 'modules');
      await navigate(page, 'kasumi');
      await openView(page, 'hide');
      const row = page.locator('.hide-options').filter({ hasText: '/system/global-new' });
      assert.equal(await row.locator('md-switch').isVisible(), false);
      await row.locator('summary').click();
      assert.equal(await row.locator('md-switch').evaluate(control => control.selected), true);
      await assertNoOverflow(page);
    }, { query: '?tab=kasumi&view=hide' });
    await runCase(project, 'active-rules-kernel-bypass', async (page) => {
      await page.evaluate(() => { window.__kagamiFixture.hideBypasses = { '/data/local/tmp/fixture-hidden': true }; });
      await navigate(page, 'kasumi');
      await openView(page, 'rules');
      const rules = page.locator('.rule-details details');
      await rules.first().waitFor();
      assert.equal(await rules.count(), 4);
      for (const path of ['/system/global-file', '/system/global-dir']) {
        await rules.filter({ hasText: path }).locator('summary').getByText('Global', { exact: true }).waitFor();
      }
      for (const path of ['/data/local/tmp/fixture-hidden', '/system/legacy']) {
        assert.equal(await rules.filter({ hasText: path }).getByText('Global', { exact: true }).count(), 0, 'Saved flags and missing flags cannot imply a live bypass');
      }
      await assertNoOverflow(page);
    }, { fixture: { activeRules: [
      { type: 'ADD', target: '/system/global-file', source: '/data/adb/modules/example/file', bypass: true },
      { type: 'MERGE', target: '/system/global-dir', source: '/data/adb/modules/example/dir', bypass: true },
      { type: 'HIDE', path: '/data/local/tmp/fixture-hidden', bypass: false },
      { type: 'HIDE', path: '/system/legacy' },
    ] } });
    await runCase(project, "bypass-unsupported-kernel", async (page) => {
      await navigate(page, "modules");
      await page.locator('[data-action="module-detail"][data-id="beta_audio"]').click();
      assert.equal(await page.locator('md-switch[data-field="module_bypass"]').evaluate(node => node.disabled), true);
      await page.locator('[data-action="rule-add"]').click();
      assert.equal(await page.locator('#editor md-switch[name="bypass"]').evaluate(node => node.disabled), true);
    }, { fixture: { noBypass: true } });

    if (project === "bundle") await runCase(project, "standalone-file-offline", async (page) => {
      await navigate(page, "modules");
      await page.locator(selector("module-detail")).first().waitFor();
      await navigate(page, "settings");
      await openView(page, "about");
      assert.equal(new URL(page.url()).protocol, "file:");
      await back(page);
      await selectPreference(page, "theme", "dark");
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
      await selectPreference(page, "language", "ar");
      assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
      await page.reload({ waitUntil: "domcontentloaded" });
      await ensureMenu(page);
      await page.locator("#side-links").getByRole("button", { name: "الحالة", exact: true }).waitFor();
      await assertNoOverflow(page);
    }, { fixture: false, offlineFile: true });

    await runCase(project, "kasumi-conflict-ack", async (page) => {
      const dialog = page.locator('#editor[open]');
      await dialog.waitFor();
      await page.getByText('Kasumi Next conflict blocked', { exact: true }).waitFor();
      assert.ok((await dialog.innerText()).includes('susfs_guard_lkm'));
      assert.equal(await dialog.locator('[data-action="close-dialog"]').isVisible(), false);
      await page.keyboard.press('Escape');
      assert.equal(await dialog.count(), 1);
      await page.evaluate(() => {
        window.__kagamiFixture.kasumiConflicts.push({ sequence: '9007199254740994', kind: 3, target: 'pathmask' });
      });
      await dialog.locator('[data-action="dialog-save"]').click();
      await page.locator('#dialog-error:not([hidden])').waitFor();
      assert.equal(await dialog.count(), 1);
      await dialog.locator('[data-action="dialog-save"]').click();
      await page.getByText('Loading pathmask was refused because Kasumi Next was already active.', { exact: true }).waitFor();
      assert.equal(await page.getByText('Loading susfs_guard_lkm was refused because Kasumi Next was already active.', { exact: true }).count(), 0);
      await dialog.locator('[data-action="dialog-save"]').click();
      await page.waitForFunction(() => !document.querySelector('#editor[open]'));
      const commands = await page.evaluate(() => window.__kagamiFixture.commands.filter(command => command.includes('ack-conflicts')));
      assert.equal(commands.length, 3);
      assert.ok(commands[0].includes('9007199254740993'));
      assert.ok(commands[1].includes('9007199254740993'));
      assert.ok(commands[2].includes('9007199254740994'));
    }, { fixture: { kasumiConflicts: [{ sequence: '9007199254740993', kind: 3, target: 'susfs_guard_lkm' }], failures: { 'kasumi ack-conflicts': 1 } } });

    await runCase(project, "first-use-confirmation", async (page) => {
      const confirm = page.locator(selector("dialog-save"));
      await page.locator("#editor[open]").waitFor();
      assert.equal(await confirm.isEnabled(), true, "First-use acknowledgement must not impose a countdown");
      assert.equal((await confirm.innerText()).trim(), "I understand");
      await page.goBack();
      await page.locator("#editor[open]").waitFor();
      assert.notEqual(await page.evaluate(() => localStorage.getItem("kagami_experimental_ack")), "true", "Browser back must not acknowledge the first-use notice");
      await confirm.click();
      const dialog = page.locator("#editor[open]");
      await dialog.getByRole("heading", { name: "Updates on Telegram" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("kagami_experimental_ack")), "true");
      const link = dialog.getByRole("link", { name: "https://t.me/tr1ckyscrappylab" });
      assert.equal(await link.getAttribute("href"), "https://t.me/tr1ckyscrappylab");
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(command => command.startsWith("/system/bin/am start"))), false);
      await dialog.getByRole("button", { name: "Not now" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await page.locator("#editor").isVisible(), false);
    }, { fixture: { acknowledged: false, ciWelcomeSeen: false } });

    await runCase(project, "first-use-telegram-reopen", async (page) => {
      const dialog = page.locator("#editor[open]");
      await dialog.getByRole("heading", { name: "Updates on Telegram" }).waitFor();
      const url = page.url();
      // Tear down the WebUI document without dismissing its dialog first.
      const preview = new URL(url);
      preview.searchParams.set("mock", "1");
      await page.goto(preview.href);
      await page.goto(url, { waitUntil: "networkidle" });
      assert.equal(await page.evaluate(() => localStorage.getItem("kagami_ci_welcome_seen")), "true");
      assert.equal(await page.locator("#editor[open]").count(), 0);
    }, { fixture: { ciWelcomeSeen: false } });

    await runCase(project, "first-use-telegram-launch", async (page) => {
      const dialog = page.locator("#editor[open]");
      await dialog.getByRole("heading", { name: "Updates on Telegram" }).waitFor();
      await assertNoOverflow(page);
      await dialog.getByRole("button", { name: "Open Telegram" }).click();
      await waitForCommand(page, "tg://resolve?domain=tr1ckyscrappylab");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => localStorage.getItem("kagami_ci_welcome_seen")), "true");
    }, { fixture: { ciWelcomeSeen: false } });

    await runCase(project, "status-kasumi-mount-total", async page => {
      await reveal(page, "status-technical");
      const card = page.locator('[data-key="mounts"]');
      const summary = card.locator('[data-key="mount-summary"]');
      const details = card.locator('[data-key="mount-breakdown"]');
      await summary.locator('.mount-summary-total strong').getByText('2', { exact: true }).waitFor();
      const mapped = summary.locator('.mount-summary-breakdown > div').filter({ hasText: 'Kasumi Next mapped paths' });
      await mapped.locator('dd').getByText('2', { exact: true }).waitFor();
      assert.equal(await details.locator('[data-key="OverlayFS"] dd').isVisible(), false);
      await details.locator('summary').click();
      await details.locator('[data-key="OverlayFS"] dd').getByText('0', { exact: true }).waitFor();
    }, { fixture: { mountStats: { total_mounts: 0, overlayfs_mounts: 0, kasumi_mapped_paths: 2 } } });

    await runCase(project, "status-real-mount-diagnostics", async page => {
      await reveal(page, "status-technical");
      const live = page.locator('[data-key="mounts"]');
      const boot = page.locator('[data-key="boot-backends"]');
      await live.locator('.mount-summary-total strong').getByText('12', { exact: true }).waitFor();
      const details = live.locator('[data-key="mount-breakdown"]');
      await details.locator('summary').click();
      await details.locator('[data-key="File mount targets"] dd').getByText('1', { exact: true }).waitFor();
      await boot.locator('[data-key="OverlayFS"] dd').getByText('Failed', { exact: true }).waitFor();
      await boot.locator('[data-key="Magic Mount"] dd').getByText('Skipped', { exact: true }).waitFor();
    }, { fixture: {
      mountStats: { total_mounts: 4, files_mounted: 1, dirs_mounted: 2, unclassified_mounts: 1, tmpfs_mounts: 1, kasumi_mapped_paths: 8 },
      bootMount: { backends: { magic: { state: 'skipped', module_symlinks_created: 0 }, overlay: { state: 'failed' }, kasumi: { state: 'ok' } } },
    } });

    await runCase(project, "text-editors-wait-for-a-tap-before-focusing", async page => {
      const dialog = page.locator("#editor");
      await page.evaluate(() => {
        document.querySelector("#editor").addEventListener("focusin", event => {
          if (event.target.matches('input:not([type=radio]):not([type=checkbox]), textarea, [contenteditable=true]')) {
            window.editorTextFocuses++;
          }
        });
      });
      for (const [opener, field] of [
        [page.getByRole("button", { name: "Create workspace" }), 'input[name="alias"]'],
        [page.locator(selector("hosts-sources")), 'textarea[name="sources"]'],
      ]) {
        if (field.startsWith("input")) {
          await navigate(page, "settings");
          await openView(page, "workspaces");
        } else {
          await navigate(page, "hosts");
        }
        await page.evaluate(() => { window.editorTextFocuses = 0; });
        await opener.tap();
        const input = dialog.locator(field);
        await input.waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.evaluate(() => window.editorTextFocuses), 0, "opening the editor must never focus a text field");
        assert.ok(await dialog.locator(selector("close-dialog")).evaluate(element => document.activeElement === element));
        await input.tap();
        assert.ok(await input.evaluate(element => document.activeElement === element), "tapping the field can still focus it");
        await input.fill("typed after tapping");
        assert.equal(await input.inputValue(), "typed after tapping");
        await dialog.locator(selector("close-dialog")).tap();
        await dialog.waitFor({ state: "hidden" });
      }
    }, { touch: true });

    await runCase(project, "android-workspace-creation-and-confirmed-delete", async page => {
      await navigate(page, "settings");
      await openView(page, "workspaces");
      await page.getByText("No workspaces yet", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Create workspace" }).click();
      const dialog = page.locator("#editor");
      await dialog.locator('input[name="alias"]').fill("qa-clean");
      await dialog.locator('input[name="package"]').fill("com.example.qa");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      const card = page.locator('[data-key="workspace-qa-clean"]');
      await card.getByText(/Android user 12 · Not registered/).waitFor();
      await card.getByRole("button", { name: "Register app" }).click();
      await card.getByText(/Android user 12 · Registered/).waitFor();
      await card.getByRole("button", { name: "Fixture preset" }).click();
      await dialog.locator('input[type="radio"][value="sample"]').check();
      await dialog.getByRole("button", { name: "Stage for next boot" }).click();
      await dialog.waitFor({ state: "hidden" });
      await card.getByText("Fixture: sample · selected for next boot").waitFor();
      await waitForCommand(page, "'fixture' 'qa-clean' 'sample'");
      await page.getByText(/Published this boot: off/).waitFor();
      await card.getByRole("button", { name: "Remove workspace" }).click();
      await dialog.getByRole("button", { name: "Delete Android user" }).click();
      await dialog.getByText("Workspace name does not match.").waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(c => c.includes("'remove' 'qa-clean'"))), false);
      await dialog.locator('input[name="confirmation"]').fill("qa-clean");
      await dialog.getByRole("button", { name: "Delete Android user" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("No workspaces yet", { exact: true }).waitFor();
      await waitForCommand(page, "'remove' 'qa-clean' '--confirm-delete-user'");
    });

    await runCase(project, "about-telegram-links", async page => {
      const section = page.locator('[data-key="telegram-links"]');
      await section.waitFor();
      assert.equal(await section.getByRole("link").count(), 2);
      for (const [label, url] of [
        ["Automated CI builds", "https://t.me/tr1ckyscrappylab"],
        ["Discussion group", "https://t.me/tr1ckyscrappyworks"],
      ]) {
        const link = section.getByRole("link", { name: new RegExp(label) });
        assert.equal(await link.getAttribute("href"), url);
        assert.equal(await link.getAttribute("target"), "_blank");
        await link.click();
      }
      const nativeUrls = () => window.__kagamiFixture.commands
        .filter(command => command.startsWith("/system/bin/am start"))
        .map(command => command.split(" -d '")[1]?.slice(0, -1));
      await page.waitForFunction(collect => {
        const launch = window.__kagamiFixture.commands.filter(command => command.startsWith("/system/bin/am start"));
        return launch.length === collect;
      }, 3);
      assert.deepEqual(await page.evaluate(nativeUrls), [
        "tg://resolve?domain=tr1ckyscrappylab",
        "tg://resolve?domain=tr1ckyscrappyworks",
        "https://t.me/tr1ckyscrappyworks",
      ]);
      const projectLinks = page.locator('[data-key="project-links"] a');
      assert.equal(await projectLinks.nth(3).getAttribute("href"), "https://github.com/tr1ckyv2");
      assert.equal(await projectLinks.nth(4).getAttribute("href"), "https://git.anatdx.com/Anatdx/kagami");
      const original = page.url();
      const urls = await projectLinks.evaluateAll(nodes => nodes.map(node => node.href));
      for (const link of await projectLinks.all()) await link.click();
      assert.deepEqual((await page.evaluate(nativeUrls)).slice(3), urls);
      assert.equal(page.url(), original);
      assert.equal(await page.getByText(/YukiSU|GitLab/i).count(), 0);
      await assertNoOverflow(page);
    }, { query: "?tab=settings&view=about" });

    await runCase(project, "about-ci-update-telegram", async page => {
      await page.setViewportSize({ width: 320, height: 720 });
      const api = "https://api.github.com/repos/tr1ckyv2/Kagami-mount-lab/";
      const installed = Number(process.env.GITHUB_RUN_NUMBER || 0);
      const localBundle = project === "bundle" && !installed;
      // The source path uses the same build number as the bundled CI path.
      const buildNumber = installed || 138;
      if (project === "source") {
        await page.addInitScript(number => { globalThis.__KG_RUN__ = number; }, buildNumber);
        await page.reload({ waitUntil: "networkidle" });
      }
      let latest = buildNumber + 1;
      await page.route(api + "releases/latest", route => route.fulfill({ json: {
        tag_name: "v0.1.8", assets: [{ name: "kagami_mount_lab-v0.1.8.zip" }],
      } }));
      await page.route(api + "actions/workflows/build.yml/runs?*", route => route.fulfill({ json: {
        workflow_runs: [{ event: "push", run_number: latest, id: 9841, head_sha: "a".repeat(40) }],
      } }));
      const banner = page.locator(selector("check-updates"));
      const credit = banner.locator(".update-banner-credit");
      assert.equal(await credit.textContent(), "tr1ckyv2");
      const box = await banner.boundingBox();
      const mark = await credit.boundingBox();
      const label = await banner.locator(".update-banner-label").boundingBox();
      assert.ok(mark.x < box.x + box.width / 4 && mark.y > box.y + box.height / 2);
      assert.ok(mark.x + mark.width <= label.x, "the credit must not cover the update button text");
      await banner.click();
      const status = page.locator(".update-results");
      const original = page.url();
      const expected = localBundle ? ["Local build · CI comparison unavailable"] :
        ["A new CI build is available", "You’re using the latest CI build", "No newer CI build available"];
      for (const [i, label] of expected.entries()) {
        if (i) { latest--; await banner.click(); }
        const link = status.getByRole("link", { name: label, exact: true });
        assert.equal(await link.getAttribute("href"), "https://t.me/tr1ckyscrappylab");
        assert.equal(await link.getAttribute("data-action"), "open-telegram");
        await link.click();
        await page.waitForFunction(expected => window.__kagamiFixture.commands.filter(
          command => command.includes("tg://resolve?domain=tr1ckyscrappylab")).length === expected, i + 1);
        assert.equal(page.url(), original, "Telegram opens outside the WebUI");
      }
      assert.equal(await status.locator('a[href*="/actions/"]').count(), 0);
      assert.equal(await status.getByRole("link").first().getAttribute("data-action"), "open-about");
      await assertNoOverflow(page);
    }, { query: "?tab=settings&view=about" });

    await runCase(project, "hosts-backup-lit-preview", async page => {
      await navigate(page, "hosts");
      await page.locator(selector("hosts-import-preview")).click();
      const file = page.locator("#hosts-backup-files");
      await file.setInputFiles({ name: "whitelist.txt", mimeType: "text/plain", buffer: Buffer.from("lit-preview.example") });
      await page.locator(selector("dialog-save")).click();
      const value = page.locator("#hosts-backup-result textarea");
      await value.waitFor();
      assert.equal(await value.inputValue(), "lit-preview.example");
      assert.equal(await value.getAttribute("readonly"), "");
      await file.setInputFiles({ name: "whitelist.txt", mimeType: "text/plain", buffer: Buffer.from("second-preview.example") });
      await page.locator(selector("dialog-save")).click();
      await page.waitForFunction(() => document.querySelector("#hosts-backup-result textarea")?.value === "second-preview.example");
      assert.equal(await value.count(), 1);
      await page.locator(selector("dialog-cancel")).click();
      assert.equal(await page.locator("#editor").evaluate(el => el.open), false);
    }, { fixture: false, query: "?mock=1&tab=status" });

    await runCase(project, "hosts-editor", async (page) => {
      await navigate(page, "hosts");
      await reveal(page, "hosts-advanced");
      await page.getByRole("button", { name: "Magic Mount", exact: true }).click();
      await page.locator('.hosts-note').filter({ hasText: 'Magic Mount' }).waitFor();
      assert.ok(await page.getByRole("button", { name: "Kasumi Next (Recommended)" }).isVisible());
      assert.ok(await page.getByRole("button", { name: "Load hosts", exact: true }).isDisabled());
      await page.getByText("Hosts not prepared", { exact: true }).waitFor();
      await assertNoOverflow(page);
    }, { fixture: false, query: "?mock=1&tab=status" });

    await runCase(project, "hosts-live-toggle-overlay-fallback", async page => {
      await navigate(page, "hosts");
      const card = page.locator('[data-key="hosts-live"]');
      await card.getByText("Hosts loaded", { exact: true }).waitFor();
      await card.getByText("Using OverlayFS fallback this boot.").waitFor();
      await reveal(page, "hosts-advanced");
      await page.locator('[data-mode="overlay"][aria-pressed="true"]').waitFor();
      await page.getByText("Automatic fallback", { exact: true }).waitFor();
      assert.ok(await page.getByRole("button", { name: "Kasumi Next (Load Kernel Module First)" }).isDisabled());
      assert.ok(await card.getByRole("button", { name: "Unload hosts", exact: true }).isDisabled());
    }, { fixture: { noLkm: true, unavailable: true,
      hosts: { mode: "kasumi", live: "loaded", prepared: "kasumi", mounted: "overlay" } } });

    await runCase(project, "hosts-download-spinner", async page => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await navigate(page, "hosts");
      await page.getByRole("button", { name: "Hosts sources" }).click();
      const save = page.locator(selector("dialog-save"));
      const ring = save.locator(".dialog-save-spinner");
      const appearance = () => save.evaluate(button => {
        const bg = getComputedStyle(button.shadowRoot.querySelector(".background"));
        const label = getComputedStyle(button.shadowRoot.querySelector(".label"));
        return [bg.backgroundColor, bg.opacity, label.color, label.opacity];
      });
      const idle = await appearance();
      await page.evaluate(() => {
        window.__kagamiFixture.held.push("hosts-feeds.sh refresh");
        window.__kagamiFixture.failures["hosts-feeds.sh refresh"] = 1;
      });
      await save.click();
      await ring.waitFor();
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      assert.equal(await page.locator("#editor").getAttribute("aria-busy"), "true");
      assert.ok(await save.locator("button").isDisabled());
      assert.deepEqual(await appearance(), idle);
      assert.equal(await ring.evaluate(node => getComputedStyle(node).animationName), "spin");
      await page.locator("#editor-form").evaluate(form => form.requestSubmit());
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter(command => command.includes("hosts-feeds.sh refresh")).length), 1);
      await page.evaluate(() => window.__kagamiFixture.release());
      const error = page.locator("#dialog-error");
      await error.waitFor();
      assert.match(await error.textContent(), /Fixture failure/);
      await ring.waitFor({ state: "detached" });
      assert.ok(await save.locator("button").isEnabled());
      await save.click();
      await page.locator("#editor").waitFor({ state: "hidden" });
    });

    await runCase(project, "hosts-live-kasumi", async page => {
      await navigate(page, "hosts");
      const card = page.locator('[data-key="hosts-live"]');
      await page.locator('[data-key="hosts-live"] + [data-key="hosts-blocking"]').waitFor();
      await card.getByText("Hosts loaded", { exact: true }).waitFor();
      const gap = await card.evaluate(section => {
        const status = section.querySelector('[data-key="hosts-live-status"]');
        return status.nextElementSibling.getBoundingClientRect().top - status.getBoundingClientRect().bottom;
      });
      assert.equal(gap, 26, "Separate the status card and Saved backend rows");
      await card.getByRole("button", { name: "Unload hosts", exact: true }).click();
      await card.getByText("Hosts not loaded", { exact: true }).waitFor();
      assert.equal(await card.getByRole("button", { name: "Unload hosts", exact: true }).count(), 0);
      await card.getByRole("button", { name: "Load hosts", exact: true }).click();
      await card.getByText("Hosts loaded", { exact: true }).waitFor();
    }, { fixture: { hosts: { mode: "kasumi", live: "loaded", prepared: "kasumi", mounted: "kasumi" } } });

    await runCase(project, "hosts-ipv4-dns-routing", async page => {
      await navigate(page, "hosts");
      await reveal(page, "hosts-advanced");
      const card = page.locator('[data-key="dns-routing"]');
      await card.getByText("Not active", { exact: true }).waitFor();
      await card.locator(selector("dns-editor")).click();
      await page.locator('#editor input[value="quad9"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await card.getByText("Quad9 ECS", { exact: true }).waitFor();
      await card.getByText("Not active", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.dns.profile), "quad9");
      await page.evaluate(() => Object.assign(window.__kagamiFixture.dns, {
        boot: "quad9 (IPv4)", connection: "connected quad9 (IPv4)",
      }));
      await page.locator(selector("refresh")).click();
      await card.getByText("IPv4 rules installed", { exact: true }).waitFor();
      await card.locator(selector("dns-editor")).click();
      await page.locator('#editor input[value="custom"]').check();
      await page.getByLabel("1. DNS (IPv4)", { exact: true }).fill("1.1.1.1");
      assert.equal(await page.getByLabel("2. DNS (IPv4, optional)").inputValue(), "");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.dns.custom), ["1.1.1.1", "1.1.1.1"]);
      await assertNoOverflow(page);
    });

    await runCase(project, "browser-preview", async (page) => {
      await navigate(page, "modules");
      await page.locator(selector("module-detail")).first().waitFor();
      await navigate(page, "settings");
      await openView(page, "about");
      await assertNoOverflow(page);
    }, { fixture: false, query: "?mock=1&tab=status" });

    await runCase(project, "slow-poll-keeps-touch-controls-responsive", async (page) => {
      await page.locator(selector("module-detail")).first().waitFor();
      await page.evaluate(() => { window.__kagamiFixture.held = ["module list"]; });
      await page.clock.fastForward(16000);
      await page.waitForFunction(() => window.__kagamiFixture.pending.length > 0);
      await page.locator(selector("module-filter")).tap();
      await page.locator('#editor input[value="all"]').check();
      await page.locator(selector("dialog-save")).tap();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.locator(selector("module-detail")).first().tap();
      await page.locator(selector("rule-add")).tap();
      await page.locator(selector("dialog-cancel")).tap();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await back(page);
      await assertStableInput(page, "module-search", "Alpha");
      await navigate(page, "settings");
      await selectPreference(page, "theme", "dark");
      assert.equal(await page.evaluate(() => window.__kagamiFixture.execCalls), 0);
      await page.evaluate(() => window.__kagamiFixture.release());
      await navigate(page, "modules");
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      assert.equal(await page.locator('[data-field="module-search"]').inputValue(), "Alpha");
      await page.locator(selector("module-detail")).first().tap();
      await back(page);
    }, { query: "?tab=modules", clock: true, touch: true });

    await runCase(project, "route-refresh-skips-abandoned-tab", async page => {
      await page.locator(selector("module-detail")).first().waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      await page.evaluate(() => { window.__kagamiFixture.held = ["module list"]; });
      await page.locator(selector("refresh")).click();
      await page.waitForFunction(() => window.__kagamiFixture.pending.length > 0);
      const marker = await page.evaluate(() => window.__kagamiFixture.commands.length);
      await navigate(page, "hosts");
      await navigate(page, "settings");
      await page.evaluate(() => { window.__kagamiFixture.release(); });
      // A manual Settings refresh is queued after both tab changes.
      await page.locator(selector("refresh")).click();
      await page.waitForFunction(marker => window.__kagamiFixture.commands.slice(marker).some(cmd => cmd.endsWith("api meta")), marker);
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      assert.equal(await page.evaluate(marker => window.__kagamiFixture.commands.slice(marker)
        .some(cmd => /hosts[^ ]*\.sh (?:status|read)/.test(cmd)), marker), false);
    }, { query: "?tab=modules" });

    await runCase(project, "hosts-editor-delay-and-reverse-replies", async page => {
      const source = page.locator(selector("hosts-sources"));
      const allow = page.locator(selector("hosts-allow"));
      await source.waitFor();
      await page.evaluate(() => { window.__kagamiFixture.held = ["hosts-feeds.sh list", "hosts-feeds.sh allow"]; });
      await source.evaluate(el => { el.click(); el.click(); });
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      await page.locator('[data-action="hosts-sources"][aria-busy=true] .spinning').waitFor();
      assert.equal(await page.locator("#editor").isVisible(), false);

      await allow.click();
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 2);
      await page.locator('[data-action="hosts-allow"][aria-busy=true] .spinning').waitFor();
      assert.equal(await source.getAttribute("aria-busy"), null);
      // Resolve the second read first, as a real asynchronous host can.
      await page.evaluate(() => window.__kagamiFixture.pending.splice(1, 1)[0]());
      await page.locator("#editor textarea[name=domains]").waitFor();
      assert.equal(await page.locator("#editor textarea[name=domains]").inputValue(), "allowed.fixture.test");
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await navigate(page, "settings");
      await page.evaluate(() => { window.__kagamiFixture.failures["hosts-feeds.sh list"] = 1; window.__kagamiFixture.release(); });
      await page.waitForFunction(() => window.__kagamiFixture.failures["hosts-feeds.sh list"] === 0);
      const theme = page.locator('[data-action="preference"][data-key="theme"]');
      await theme.click();
      await page.locator('#editor input[value="system"]').waitFor();
      assert.equal(await page.locator("#toast-stack").getByText(/Fixture failure/).count(), 0);
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await navigate(page, "hosts");
      assert.equal(await source.getAttribute("aria-busy"), null);
      await source.click();
      await page.locator("#editor textarea[name=sources]").waitFor();
    }, { query: "?tab=hosts", fixture: { delayMs: 80 } });

    await runCase(project, "late-hosts-editor-does-not-open-on-another-tab", async page => {
      const source = page.locator(selector("hosts-sources"));
      await source.waitFor();
      await page.evaluate(() => { window.__kagamiFixture.held = ["hosts-feeds.sh list"]; });
      await source.evaluate(element => { element.click(); element.click(); });
      await page.waitForFunction(() => window.__kagamiFixture.pending.length > 0);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands
        .filter(command => command.includes("hosts-feeds.sh list")).length), 1);
      await navigate(page, "settings");
      await page.evaluate(async () => {
        window.__kagamiFixture.release();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await page.locator("#editor").isVisible(), false);
      const editor = page.locator('[data-action="preference"][data-key="language"]');
      await editor.click();
      await page.locator("#editor input[type=radio]:checked").waitFor();
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await navigate(page, "hosts");
      await source.click();
      await page.locator("#editor textarea[name=sources]").waitFor();
    }, { query: "?tab=hosts" });

    await runCase(project, "late-apk-dialog-does-not-open-on-another-tab", async page => {
      await reveal(page, "apk-management");
      const stage = page.locator(selector("apk-stage"));
      await stage.waitFor();
      await page.evaluate(() => { window.__kagamiFixture.held = ["apks.sh downloads"]; });
      await stage.evaluate(element => element.click());
      await page.waitForFunction(() => window.__kagamiFixture.pending.length > 0);
      await navigate(page, "settings");
      await page.evaluate(async () => {
        window.__kagamiFixture.release();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await page.locator("#editor").isVisible(), false);
      await page.locator('[data-action="preference"][data-key="language"]').click();
      await page.locator("#editor input[type=radio]:checked").waitFor();
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await navigate(page, "modules");
      await reveal(page, "apk-management");
      await stage.click();
      await page.locator("#editor").waitFor({ state: "visible" });
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
    }, { query: "?tab=modules" });

    await runCase(project, "page-render-failure-keeps-navigation-and-retries", async page => {
      await page.evaluate(() => {
        const originals = {};
        for (const method of ["insertBefore", "appendChild"]) {
          originals[method] = Node.prototype[method];
          Node.prototype[method] = function (node, ...rest) {
            if (node?.nodeType === 1 && node.id === "module-results") {
              throw new Error("fixture render failure");
            }
            return originals[method].call(this, node, ...rest);
          };
        }
        window.restoreRenderFixture = () => {
          for (const method of ["insertBefore", "appendChild"]) Node.prototype[method] = originals[method];
        };
      });
      await navigate(page, "modules");
      const retry = page.locator(selector("retry-render"));
      await retry.waitFor();
      await navigate(page, "settings");
      await page.locator('[data-action="preference"][data-key="language"]').waitFor();
      await navigate(page, "modules");
      await retry.waitFor();
      // Let the route finish its pending read before restoring the renderer.
      // Otherwise a late render can replace the retry button during the click.
      await page.waitForFunction(() => !document.querySelector('#page-heading [data-action="refresh"]').disabled);
      await retry.evaluate(element => {
        window.restoreRenderFixture();
        element.click();
      });
      await page.locator(selector("module-detail")).first().waitFor();
      assert.equal(await retry.count(), 0);
    });

    await runCase(project, "search-commits-only-final-input-per-frame", async page => {
      await page.locator(selector("module-detail")).first().waitFor();
      const addedIntermediateResult = await page.evaluate(async () => {
        const results = document.querySelector('#module-results');
        const search = document.querySelector('[data-field="module-search"]');
        let intermediate = false;
        const observer = new MutationObserver(records => {
          intermediate ||= records.some(record => [...record.addedNodes].some(node => node.textContent.includes('No matching results')));
        });
        observer.observe(results, { subtree: true, childList: true });
        for (const value of ['does-not-exist', 'Beta']) {
          search.value = value;
          search.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        observer.disconnect();
        return intermediate;
      });
      assert.equal(addedIntermediateResult, false);
      await page.locator(`${selector("module-detail")}[data-id="beta_audio"]`).waitFor();
      assert.equal(await page.locator(selector("module-detail")).count(), 1);
    }, { query: "?tab=modules" });

    for (const [view, query, selector] of [
      ["modules", "?tab=modules", "#module-results .module-row"],
      ["logs", "?tab=status&view=logs", "#log-results pre"],
    ]) await runCase(project, "independent-" + view + "-paints-with-slow-bridge-peer", async page => {
      await page.waitForFunction(() => window.__kagamiFixture.pending.length > 0);
      await page.locator(selector).first().waitFor();
      assert.ok(await page.evaluate(() => window.__kagamiFixture.pending.length > 0));
      await page.evaluate(() => window.__kagamiFixture.release());
      await page.waitForFunction(() => !document.querySelector('#page-heading [data-action="refresh"]').disabled);
    }, {query, fixture:{holdCommands:["kasumi conflicts"]}});

    await runCase(project, "startup-reads-only-the-open-tab", async page => {
      await page.locator(selector("module-detail")).first().waitFor();
      const commands = () => page.evaluate(() => window.__kagamiFixture.commands);
      const startup = (await commands()).join("\n");
      assert.match(startup, /module list/);
      assert.match(startup, /kasumi conflicts/);
      assert.doesNotMatch(startup, /config show|api storage|api system|recovery status|api meta/);
      await navigate(page, "status");
      await page.locator('[data-key="boot-protection"]').getByText("Monitoring", { exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      const status = (await commands()).join("\n");
      assert.match(status, /api storage/);
      assert.match(status, /api system/);
      assert.match(status, /recovery status/);
    }, { query: "?tab=modules" });

    await runCase(project, "hidden-view-pauses-poll-and-resumes-once", async page => {
      await page.locator(selector("module-detail")).first().waitFor();
      const scans = () => page.evaluate(() => window.__kagamiFixture.commands.filter(cmd => cmd.includes("module list")).length);
      const visibility = hidden => page.evaluate(hidden => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
      const before = await scans();
      await visibility(true);
      await page.clock.fastForward(31000);
      assert.equal(await scans(), before);
      await visibility(false);
      await page.waitForFunction(before => window.__kagamiFixture.commands.filter(cmd => cmd.includes("module list")).length === before + 1, before);
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      await page.clock.fastForward(16000);
      await page.waitForFunction(before => window.__kagamiFixture.commands.filter(cmd => cmd.includes("module list")).length === before + 2, before);
      assert.equal(await scans(), before + 2);
    }, { query: "?tab=modules", clock: true });

    await runCase(project, "legacy-host-does-not-poll-synchronous-exec", async (page) => {
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      const count = await page.evaluate(() => window.__kagamiFixture.commands.length);
      await page.clock.fastForward(31000);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.length), count);
      await page.locator(selector("refresh")).click();
      await page.waitForFunction(count => window.__kagamiFixture.commands.length > count, count);
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      await page.locator(selector("module-detail")).first().click();
      await back(page);
    }, { query: "?tab=modules", fixture: { legacyExec: true }, clock: true });

    await runCase(project, "navigation-search-detail", async (page) => {
      for (const tab of ["status", "modules", "kasumi", "settings"]) assert.equal(await page.locator(`[data-tab="${tab}"]`).count(), 1);
      await navigate(page, "modules");
      await assertStableInput(page, "module-search", "Alpha");
      await page.locator(`${selector("module-detail")}[data-id="alpha_fonts"]`).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "alpha_fonts");
      assert.ok((await page.locator("#page-content").innerText()).includes("Alpha Fonts"));
      await back(page);
      assert.equal(await page.locator('[data-field="module-search"]').inputValue(), "Alpha");
      await page.locator('[data-field="module-search"]').fill("");
      assert.equal(await page.locator('img[src="x"]').count(), 0, "Module text must not become executable HTML");
      await page.waitForFunction(() => [...document.querySelectorAll('[data-action="module-detail"] svg')].every((svg) => svg.getBBox().width > 0), undefined, { timeout: 3000 });
      await page.screenshot({ path: path.join(output, `${project}-modules-list.png`), fullPage: true });
      await openView(page, "conflicts");
      await waitForCommand(page, "module check-conflicts");
      await page.getByText("/system/etc/shared.xml", { exact: true }).waitFor();
      await page.getByText("/system/etc/qa", { exact: true }).waitFor();
      await page.getByText("/system/etc/qa/<img data-preview-test>", { exact: true }).waitFor();
      assert.equal(await page.locator("img[data-preview-test]").count(), 0);
      await back(page);
      for (const tab of ["kasumi", "settings", "status"]) {
        await navigate(page, tab);
        await page.screenshot({ path: path.join(output, `${project}-${tab}.png`), fullPage: true });
      }
      await assertNoOverflow(page);
    });

    await runCase(project, "mount-outcomes", async (page) => {
      await openView(page, "mount-outcomes");
      await page.locator('[data-lkm-status="not-loaded"]').waitFor();
      const outcomes = page.locator('.mount-outcome');
      const fallback = outcomes.filter({ hasText: "Fallback fixture" });
      assert.match(await fallback.innerText(), /Configured strategy: Kasumi Next/);
      assert.match(await fallback.innerText(), /Observed backend: OverlayFS/);
      const missing = outcomes.filter({ hasText: "Missing fixture" });
      assert.match(await missing.innerText(), /No mount record for this boot/);
      assert.match(await missing.innerText(), /Observed backend: Unverified/);
      const absent = outcomes.filter({ hasText: "Absent fixture" });
      assert.match(await absent.innerText(), /Not mounted/);
      assert.match(await absent.innerText(), /Recorded mount not observed/);
      assert.match(await absent.innerText(), /Observed backend: None/);
      const unknown = outcomes.filter({ hasText: "Unhandled fixture" });
      assert.match(await unknown.innerText(), /Observed backend: Unverified/);
      assert.doesNotMatch(await unknown.innerText(), /constructor/);
      await fallback.locator(selector("module-detail")).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "fallback");
      await page.locator(selector("back")).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "mount-outcomes");
      await fallback.waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(
        command => /module (set-|apply|hot-|delete|add-rule|remove-rule)/.test(command))), false);
      await assertNoOverflow(page);
    }, { query: "?tab=modules", fixture: { noLkm: true, modules: [
      { id: "fallback", name: "Fallback fixture", mode: "kasumi", strategy: "kasumi",
        runtime: { state: "mounted", backend: "overlay", reason: null } },
      { id: "missing", name: "Missing fixture", mode: "kasumi", strategy: "kasumi",
        runtime: { state: "unknown", backend: "kasumi", reason: "no_record" } },
      { id: "absent", name: "Absent fixture", mode: "magic", strategy: "magic",
        runtime: { state: "unmounted", backend: "magic", reason: "not_present" } },
      { id: "unhandled", name: "Unhandled fixture", mode: "auto",
        runtime: { state: "unknown", backend: null, reason: "constructor" } },
    ] } });

    await runCase(project, "mount-health-on-demand", async (page) => {
      await page.setViewportSize({ width: 320, height: 740 });
      const inspect = page.locator(selector('check-mount-health'));
      const result = page.locator('[data-key="mount-health-result"]');
      await inspect.waitFor();
      assert.equal(await result.count(), 0);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(cmd => cmd.includes('hosts.sh'))), false);
      await page.evaluate(() => { window.__kagamiFixture.held = ["api system"]; });
      await inspect.evaluate(el => { el.click(); el.click(); });
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      await page.locator(selector("check-mount-health") + "[disabled]").waitFor();
      await page.evaluate(() => window.__kagamiFixture.release());
      await result.getByText(/Observed live: 8/).waitFor();
      await result.getByText(/No read-only runtime evidence/).first().waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(cmd =>
        /config (apply|merge)|lkm (load|unload)|kasumi (enable|disable)|hosts\.sh['"]? (load|unload)/.test(cmd))), false);
      await page.evaluate(() => { window.__kagamiFixture.failures["api system"] = 1; });
      await inspect.click();
      await result.getByText(/Some readings are unavailable/).waitFor();
      assert.equal(await result.getByText(/Observed live: 8/).count(), 0);
      await navigate(page, 'settings');
      await navigate(page, 'kasumi');
      assert.equal(await result.count(), 0, "the view must not present an old demand check");
      await assertNoOverflow(page);
    }, { query: "?tab=kasumi" });

    await runCase(project, "kasumi-overview-lit-refresh", async page => {
      const overview = page.locator('[data-key="kernel-overview"]');
      await overview.getByText("Compatible", { exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('#page-heading [data-action="refresh"]').disabled);
      await page.evaluate(() => {
        const details = document.querySelector('[data-key="kasumi-links"]');
        details.open = true;
        window.__kasumiStable = { details, status: document.querySelector('[data-key="kasumi-status"]'), parsed: 0 };
        const original = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        Object.defineProperty(Element.prototype, "innerHTML", { ...original, set(value) {
          original.set.call(this, value);
          if (this.tagName === "TEMPLATE" && this.content.querySelector('[data-key="kernel-overview"]')) {
            window.__kasumiStable.parsed++;
          }
        } });
        window.__kagamiFixture.failures["api system"] = 1;
      });
      await page.locator('#page-heading ' + selector("refresh")).click();
      await page.locator('[data-key="kasumi-status"]').getByText("Stale", { exact: true }).waitFor();
      const result = await page.evaluate(() => ({
        parsed: window.__kasumiStable.parsed,
        sameStatus: window.__kasumiStable.status === document.querySelector('[data-key="kasumi-status"]'),
        sameOpenDetails: window.__kasumiStable.details === document.querySelector('[data-key="kasumi-links"]') &&
          window.__kasumiStable.details.open,
      }));
      console.log("KASUMI OVERVIEW REFRESH", project, JSON.stringify(result));
      assert.deepEqual(result, { parsed: 0, sameStatus: true, sameOpenDetails: true });
    }, { query: "?tab=kasumi" });

    await runCase(project, "kernel-diagnostics-read-only", async (page) => {
      await page.setViewportSize({ width: 320, height: 740 });
      await page.locator('[data-connection="connected"]').getByText("Compatible", { exact: true }).waitFor();
      const count = () => page.evaluate(() => window.__kagamiFixture.commands.filter(cmd => cmd.endsWith("api system")).length);
      const before = await count();
      await openView(page, "kernel-diagnostics");
      await page.locator('[data-key="kernel-link"]').getByText("Connected", { exact: true }).waitFor();
      assert.equal(await count(), before, "reuses fresh system observations when details open");
      await page.evaluate(() => { window.__kagamiFixture.failures["api system"] = 1; });
      await page.locator('[data-key="kernel-diagnostic-actions"] [data-action="refresh"]').click();
      await page.locator('[data-key="kernel-link"]').getByText("Stale", { exact: true }).waitFor();
      assert.equal(await page.locator('[data-key="kernel-link"] [data-key="Kernel API"] dd').innerText(), "—");
      assert.equal(await page.locator('[data-key="Consecutive failures"] dd').innerText(), "1");
      assert.equal(await count(), before + 1);
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async value => { window.__kernelCopied = value; },
        } });
      });
      await page.locator(selector('copy-kernel-summary')).click();
      const copied = JSON.parse(await page.evaluate(() => window.__kernelCopied));
      assert.equal(copied.link, 'stale');
      assert.ok(copied.lastSuccessfulAt);
      assert.equal(copied.connectionErrors, 1);
      await page.evaluate(() => { window.__kagamiFixture.held = ["api system"]; });
      const headerRefresh = page.locator('#page-heading ' + selector('refresh'));
      await headerRefresh.evaluate(el => { el.click(); el.click(); });
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      await back(page);
      await page.evaluate(() => window.__kagamiFixture.release());
      await page.locator('[data-connection="connected"]').waitFor();
      assert.equal(await count(), before + 3, "one deduplicated detail read and one parent-route read");
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(cmd => /lkm (load|unload)|config merge|kasumi (enable|disable)/.test(cmd))), false);
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme });
        await assertNoOverflow(page);
      }
      await navigate(page, 'settings');
      await page.locator('#blur-label').click();
      await navigate(page, 'kasumi');
      await page.locator('[data-connection="connected"]').waitFor();
      assert.equal(await page.locator('[data-key="kernel-overview"]').evaluate(el => getComputedStyle(el).backdropFilter), 'none');
      await assertNoOverflow(page);
    }, { query: "?tab=kasumi" });

    await runCase(project, "mount-outcomes-lkm-unverified", async (page) => {
      await openView(page, "mount-outcomes");
      const statusCard = page.locator('[data-lkm-status="unknown"][data-engine-link="unknown"]');
      for (const label of ["Kasumi Next · Kernel module", "Controller connection"]) {
        await statusCard.locator(`[data-key="${label}"] dd`).getByText("Unverified", { exact: true }).waitFor();
      }
      assert.equal(await page.locator('[data-lkm-status="not-loaded"]').count(), 0);
      await page.locator('.mount-outcome[data-module="alpha_fonts"]').waitFor();
    }, { query: "?tab=modules", fixture: { failures: { "api lkm": true, "api system": true } } });

    for (const [scenario, status, fixture] of [
      ["connected", "connected", {}],
      ["no-response", "unreachable", { unavailable: true }],
      ["inconsistent-status", "unreachable", { kasumiVersionUnavailable: true }],
      ["inactive", "inactive", { unavailable: true, noLkm: true }],
      ["mismatch", "mismatch", { mismatch: true }],
      ["unverified", "unknown", { failures: { "api system": true } }],
    ]) {
      await runCase(project, `engine-link-${scenario}`, async (page) => {
        await openView(page, "mount-outcomes");
        const statusCard = page.locator(`[data-key="mount-outcome-kasumi"][data-engine-link="${status}"]`);
        await statusCard.waitFor();
        await page.locator('.mount-outcome[data-module="alpha_fonts"]').waitFor();
        if (scenario === "mismatch") {
          await statusCard.getByText("18", { exact: true }).waitFor();
          await statusCard.getByText("17", { exact: true }).waitFor();
        } else if (scenario === "unverified") {
          await statusCard.locator('[data-key="Controller connection"] dd').getByText("Unverified", { exact: true }).waitFor();
          assert.equal(await statusCard.getByText("Expected API", { exact: true }).count(), 0);
        }
        await assertNoOverflow(page);
      }, { query: "?tab=modules", fixture });
    }

    await runCase(project, "conflict-preview-module-links", async (page) => {
      await page.evaluate(() => {
        window.__kagamiFixture.moduleConflicts = [
          { file: "/system/etc/qa", modules: ["alpha_fonts", "removed-module"], descendants: [
            { file: "/system/etc/qa/sample", modules: ["beta_audio"] },
          ] },
        ];
      });
      await openView(page, "conflicts");
      const removed = page.getByText("removed-module", { exact: true });
      await removed.waitFor();
      assert.equal(await page.locator('[data-action="module-detail"][data-id="removed-module"]').count(), 0);
      await page.locator('.conflict-owner-link[data-id="beta_audio"]').click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "beta_audio");
      await page.locator(".module-intro h2").waitFor();
      await page.locator(selector("back")).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "conflicts");
      await page.getByText("/system/etc/qa/sample", { exact: true }).waitFor();
      await page.locator('.conflict-owner-link[data-id="alpha_fonts"]').click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "alpha_fonts");
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(
        command => /module (set-|apply|hot-|delete|add-rule|remove-rule)/.test(command))), false);
      await assertNoOverflow(page);
    }, { query: "?tab=modules" });

    await runCase(project, "conflict-preview-timeout", async (page) => {
      await page.evaluate(() => { window.__kagamiFixture.held = ["module check-conflicts"]; });
      await openView(page, "conflicts");
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      const retry = page.locator('[data-action="retry-resource"][data-resource="conflicts"]');
      assert.equal(await page.locator(selector("back")).isEnabled(), true);
      await page.clock.fastForward(9000);
      assert.equal(await retry.count(), 0);
      await page.clock.fastForward(1100);
      await retry.waitFor();
      await page.getByText("Conflict scan timed out after 10 seconds", { exact: true }).waitFor();
      await page.evaluate(() => window.__kagamiFixture.release());
      assert.equal(await page.getByText("/system/etc/shared.xml", { exact: true }).count(), 0,
        "A late response must not replace the timed-out attempt");
      await retry.click();
      await page.getByText("/system/etc/shared.xml", { exact: true }).waitFor();
    }, { query: "?tab=modules", clock: true });

    await runCase(project, "conflict-preview-retry", async (page) => {
      await openView(page, "conflicts");
      const oldTarget = page.getByText("/system/etc/shared.xml", { exact: true });
      const noConflicts = page.getByText("No conflicts detected", { exact: true });
      await oldTarget.waitFor();
      await page.evaluate(() => {
        window.__kagamiFixture.failures["module check-conflicts"] = 1;
        window.__kagamiFixture.moduleConflicts = [];
      });
      await page.locator(selector("refresh")).click();
      const retry = page.locator(`${selector("retry-resource")}[data-resource="conflicts"]`);
      await retry.waitFor();
      assert.equal(await oldTarget.count(), 0, "Do not show stale conflicts after an error");
      assert.equal(await noConflicts.count(), 0, "Do not claim a failed scan is clean");
      await retry.click();
      await noConflicts.waitFor();
      assert.equal(await oldTarget.count(), 0, "A successful retry owns the new result");
    }, { query: "?tab=modules" });

    await runCase(project, "logs-focus-and-back", async (page) => {
      await openView(page, "logs");
      await waitForCommand(page, "tail -n");
      await assertStableInput(page, "log-search", "Fixture warning");
      assert.ok((await page.locator("#page-content").innerText()).includes("Fixture warning"));
      await back(page);
      assert.equal(new URL(page.url()).searchParams.get("tab"), "status");
      await openView(page, "logs");
      await page.goBack();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("view"));
    });

    await runCase(project, "large-log-search-narrows-and-restores-results", async page => {
      const text = Array.from({ length: 1000 }, (_, i) =>
        i === 999 ? "[ERROR] Retry operation <img src=x>" : "[INFO] Loading fixture " + i).join("\n");
      await page.evaluate(text => { window.__kagamiFixture.logs = text; }, text);
      await openView(page, "logs");
      const output = page.locator("#log-results pre");
      await output.waitFor();
      assert.equal(await output.textContent(), text);
      const blocks = output.locator(".log-lines");
      assert.equal(await blocks.count(), 10, "All 1,000 lines are retained in ten chunks");
      assert.equal(await blocks.last().evaluate(el => getComputedStyle(el).contentVisibility), "auto");
      // The chunk border box still exists when its contents are skipped.
      await blocks.last().evaluate(el => {
        const probe = document.createElement("span");
        probe.id = "culling-probe";
        probe.textContent = ".";
        el.prepend(probe);
      });
      await page.waitForFunction(() => document.getElementById("culling-probe")
        ?.checkVisibility({ contentVisibilityAuto: true }) === false);
      await blocks.last().evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.getElementById("culling-probe")
        ?.checkVisibility({ contentVisibilityAuto: true }) === true);
      await page.locator("#culling-probe").evaluate(el => el.remove());
      const input = page.locator('[data-field="log-search"]');
      await page.evaluate(() => {
        window.oldLogTerminal = document.querySelector("#log-results pre");
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        window.logTemplateParses = 0;
        Object.defineProperty(Element.prototype, "innerHTML", { ...descriptor, set(html) {
          descriptor.set.call(this, html);
          if (this instanceof HTMLTemplateElement && this.content.querySelector("pre.terminal")) window.logTemplateParses++;
        }});
      });
      await input.fill("retry");
      await page.waitForFunction(() => document.querySelector("#log-results pre")?.textContent === "[ERROR] Retry operation <img src=x>");
      assert.equal(await page.evaluate(() => window.oldLogTerminal === document.querySelector("#log-results pre")), true);
      await input.fill("retry missing");
      await output.waitFor({ state: "hidden" });
      await input.fill("RETRY");
      await output.waitFor();
      assert.equal(await output.textContent(), "[ERROR] Retry operation <img src=x>");
      assert.equal(await page.locator("#log-results img").count(), 0);
      await input.fill("");
      await page.waitForFunction(() => document.querySelector("#log-results pre")?.textContent.split("\n").length === 1000);
      assert.equal(await output.textContent(), text);
      assert.equal(await input.evaluate(element => document.activeElement === element), true);
      assert.equal(await page.evaluate(() => window.logTemplateParses), 0);
    });

    await runCase(project, "language-focus-and-active-tab-noop", async page => {
      await navigate(page, "settings");
      await page.evaluate(() => {
        window.languageFocus = [];
        document.querySelector("#editor").addEventListener("focusin", event => {
          window.languageFocus.push(event.target.name || event.target.getAttribute("data-action"));
        });
        window.sameTabHistoryWrites = 0;
        const replace = history.replaceState.bind(history);
        history.replaceState = (...args) => { window.sameTabHistoryWrites++; return replace(...args); };
      });
      await ensureMenu(page);
      await page.locator('#side-actions [data-tab="settings"]').click();
      assert.equal(await page.evaluate(() => window.sameTabHistoryWrites), 0, "active root tab must not rewrite history");
      await page.locator('[data-action="preference"][data-key="language"]').click();
      const dialog = page.locator("#editor");
      await dialog.waitFor({ state: "visible" });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(await page.evaluate(() => window.languageFocus), ["value"]);
      assert.ok(await dialog.locator('input[name="value"]:checked').evaluate(el => document.activeElement === el));
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    });

    await runCase(project, "language-picker-prepares-only-in-settings-idle-time", async page => {
      await page.evaluate(() => {
        window.languageIdle = [];
        window.requestIdleCallback = callback => window.languageIdle.push(callback);
        window.languageRadioClones = 0;
        window.flushLanguageIdle = budget => {
          for (const callback of window.languageIdle.splice(0)) callback({ timeRemaining: () => budget });
        };
        const original = Document.prototype.createElementNS;
        Document.prototype.createElementNS = function (namespace, tag, ...args) {
          if (String(tag).toLowerCase() === "input") window.languageRadioClones++;
          return original.call(this, namespace, tag, ...args);
        };
      });
      await navigate(page, "settings");
      await page.waitForFunction(() => window.languageIdle.length > 0);
      await page.evaluate(() => window.flushLanguageIdle(0));
      assert.equal(await page.evaluate(() => window.languageRadioClones), 0);
      await navigate(page, "status");
      await page.evaluate(() => window.flushLanguageIdle(40));
      assert.equal(await page.evaluate(() => window.languageRadioClones), 0);
      await navigate(page, "settings");
      await page.waitForFunction(() => window.languageIdle.length > 0);
      await page.evaluate(() => window.flushLanguageIdle(40));
      const prepared = await page.evaluate(() => window.languageRadioClones);
      assert.ok(prepared > 1);
      assert.equal(await page.locator('#editor input[type="radio"]').count(), 0, "preparation must stay detached");
      await page.locator('[data-action="preference"][data-key="language"]').click();
      const picker = page.locator('#editor[open]');
      await picker.waitFor();
      assert.equal(await picker.locator('input[type="radio"]').count(), prepared);
      assert.equal(await page.evaluate(() => window.languageRadioClones), prepared, "first open must not clone the options");
      assert.equal(await picker.locator('input:checked').evaluate(input => input === document.activeElement), true);
    });

    await runCase(project, "theme-picker-reuses-options-and-resets-cancelled-draft", async page => {
      await navigate(page, "settings");
      const dialog = page.locator("#editor");
      const dark = dialog.locator('input[value="dark"]');
      const theme = page.locator('[data-action="preference"][data-key="theme"]');
      await theme.click();
      await dark.waitFor();
      const close = dialog.locator('[data-action="close-dialog"]');
      assert.equal(await close.evaluate(el => document.activeElement === el), true);
      await dark.check();
      await dark.evaluate(el => window.savedThemeRadio = el);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await selectPreference(page, "language", "fr");
      await theme.click();
      await dark.waitFor();
      assert.equal(await dark.evaluate(el => el === window.savedThemeRadio), true);
      assert.equal(await dark.isChecked(), false, "a cancelled theme change must not survive");
      assert.equal(await dialog.locator('input[value="system"]').isChecked(), true);
      assert.match(await dark.locator('..').innerText(), /Sombre/i);
    });

    await runCase(project, "language-picker-reuses-options-and-resets-cancelled-draft", async page => {
      await navigate(page, "settings");
      const language = page.locator('[data-action="preference"][data-key="language"]');
      const theme = page.locator('[data-action="preference"][data-key="theme"]');
      const dialog = page.locator("#editor");
      await language.click();
      await dialog.waitFor({ state: "visible" });
      await dialog.locator('input[value="fr"]').check();
      await page.evaluate(() => {
        window.savedLanguageRadios = [...document.querySelectorAll("#editor input[type=radio]")];
        const inner = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        window.reparsedLanguageInputs = 0;
        window.reparsedDialogChrome = 0;
        window.savedDialogSubmit = document.querySelector('#editor [data-action="dialog-save"]');
        window.savedCloseIcon = document.querySelector('#editor [data-action="close-dialog"] svg');
        Object.defineProperty(Element.prototype, "innerHTML", {
          ...inner,
          set(markup) {
            inner.set.call(this, markup);
            if (this.id === "dialog-actions" || this.dataset.action === "close-dialog") window.reparsedDialogChrome++;
            if (this.id === "dialog-body") window.reparsedLanguageInputs += this.querySelectorAll('input[name="value"][value="fr"]').length
              ? this.querySelectorAll('input[type="radio"]').length : 0;
          },
        });
      });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await theme.click();
      await dialog.locator('input[value="dark"]').waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await language.click();
      await dialog.waitFor({ state: "visible" });
      const result = await page.evaluate(() => {
        const radios = [...document.querySelectorAll("#editor input[type=radio]")];
        return {
          reused: radios.filter((radio, i) => radio === window.savedLanguageRadios[i]).length,
          count: radios.length,
          reparsed: window.reparsedLanguageInputs,
          chromeParses: window.reparsedDialogChrome,
          sameSubmit: window.savedDialogSubmit === document.querySelector('#editor [data-action="dialog-save"]'),
          sameCloseIcon: window.savedCloseIcon === document.querySelector('#editor [data-action="close-dialog"] svg'),
          selected: radios.find(radio => radio.checked)?.value,
          focused: document.activeElement.value,
        };
      });
      console.log("LANGUAGE PICKER", project, JSON.stringify(result));
      assert.ok(result.count > 1);
      assert.equal(result.reused, result.count);
      assert.equal(result.reparsed, 0);
      assert.equal(result.chromeParses, 0);
      assert.equal(result.sameSubmit, true);
      assert.equal(result.sameCloseIcon, true);
      assert.equal(result.selected, "en");
      assert.equal(result.focused, "en");
    });

    await runCase(project, "all-languages-save-reopen-and-cancel", async (page) => {
      const labels = [
        ["zh-CN", "状态", "自动更新"], ["zh-TW", "狀態", "自動更新"],
        ["fr", "État", "Mises à jour automatiques"], ["es", "Estado", "Actualizaciones automáticas"],
        ["ja", "ステータス", "自動更新"], ["ko", "상태", "자동 업데이트"],
        ["ru", "Статус", "Автоматические обновления"], ["ar", "الحالة", "التحديثات التلقائية"],
        ["en", "Status", "Automatic updates"],
      ];
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate(page, "settings");
      const check = async (locale, label) => {
        await ensureMenu(page);
        const status = page.locator("#side-links").getByRole("button", { name: label, exact: true });
        await status.waitFor();
        assert.equal(await status.getAttribute("data-tab"), "status");
        assert.equal(await page.locator("html").getAttribute("lang"), locale);
        assert.equal(await page.locator("html").getAttribute("dir"), locale === "ar" ? "rtl" : "ltr");
        assert.equal(await page.evaluate(() => localStorage.getItem("kagami_static_language")), locale);
        await assertNoOverflow(page);
        const menuButton = page.locator('#page-heading [data-action="menu"]');
        if (await menuButton.isVisible() && (await menuButton.getAttribute("aria-expanded")) === "true") {
          await page.keyboard.press("Escape");
          await page.locator("#side-nav").waitFor({ state: "hidden" });
        }
      };
      for (const [locale, label, schedule] of labels) {
        await selectPreference(page, "language", locale);
        await check(locale, label);
        await page.reload({ waitUntil: "domcontentloaded" });
        await check(locale, label);
        const messages = getMessages(locale);
        await page.getByText(messages["appearance.backgroundImage"], { exact: true }).waitFor();
        await navigate(page, "hosts");
        await page.getByRole("heading", { name: messages["hosts.card.live"], exact: true }).waitFor();
        const action = page.locator(selector("hosts-hours"));
        await action.getByText(schedule, { exact: true }).waitFor();
        await action.click();
        await page.locator("#editor[open]").getByText(schedule, { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.locator("#editor").waitFor({ state: "hidden" });
        await assertNoOverflow(page);
        await navigate(page, "settings");
      }
      await page.locator('[data-action="preference"][data-key="language"]').click();
      await page.locator('#editor input[name="value"][value="fr"]').check();
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await check("en", "Status");
    });

    await runCase(project, "preferences-rtl-narrow", async (page) => {
      await navigate(page, "settings");
      await page.emulateMedia({ colorScheme: "dark" });
      await selectPreference(page, "theme", "light");
      const forcedLight = await page.evaluate(() => ({ mode: document.documentElement.dataset.theme, background: getComputedStyle(document.body).backgroundColor }));
      assert.equal(forcedLight.mode, "light");
      await page.screenshot({ path: path.join(output, `${project}-forced-light.png`), fullPage: true });
      await selectPreference(page, "theme", "dark");
      const forcedDark = await page.evaluate(() => ({ mode: document.documentElement.dataset.theme, background: getComputedStyle(document.body).backgroundColor }));
      assert.equal(forcedDark.mode, "dark");
      assert.notEqual(forcedDark.background, forcedLight.background, "Forced light must override the system dark palette");
      await page.screenshot({ path: path.join(output, `${project}-forced-dark.png`), fullPage: true });
      await selectPreference(page, "language", "ar");
      assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
      await page.setViewportSize({ width: 320, height: 740 });
      for (const tab of ["status", "modules", "kasumi", "settings"]) {
        await navigate(page, tab);
        await assertNoOverflow(page);
        await page.screenshot({ path: path.join(output, `${project}-rtl-320-${tab}.png`), fullPage: true });
      }
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
      await assertNoOverflow(page);
    });

    await runCase(project, "host-colors-and-insets", async (page) => {
      await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--md-sys-color-primary").trim().toLowerCase() === "#7654ab");
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--window-inset-top").trim()), "24px");
      await assertNoOverflow(page);
      await navigate(page, "settings");
      await selectPreference(page, "theme", "light");
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--md-sys-color-primary").trim().toLowerCase()), "#7654ab", "An explicit palette must override host dynamic colors");
    }, { hostStyles: true });

    await runCase(project, "direct-module-link", async (page) => {
      await page.getByText("Beta Audio", { exact: true }).first().waitFor();
      assert.equal(new URL(page.url()).searchParams.get("view"), "module");
      await back(page);
      assert.equal(new URL(page.url()).searchParams.get("tab"), "modules");
    }, { query: "?tab=modules&view=module&id=beta_audio" });

    await runCase(project, "pending-module-mode", async (page) => {
      const fresh = page.locator(`${selector("module-detail")}[data-id="fresh"]`);
      await fresh.getByText("Pending activation", { exact: true }).waitFor();
      const upgrade = page.locator(`${selector("module-detail")}[data-id="upgrade"]`);
      await upgrade.getByText("Pending activation", { exact: true }).waitFor();
      assert.equal(await upgrade.locator("[data-runtime-state]").innerText(), "OverlayFS Mounted");
      await fresh.click();
      await page.getByText("Pending activation", { exact: true }).waitFor();
      await page.locator(selector("module-mode")).click();
      await page.locator('#editor input[name="value"][value="magic"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.locator(selector("module-mode")).getByText("Magic Mount", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(cmd => cmd.includes("module apply"))), false);
    }, { query: "?tab=modules", fixture: { modules: [
      { id: "fresh", mode: "auto", pending: true, rules: [] },
      { id: "upgrade", mode: "auto", pending: true, rules: [], runtime: { state: "mounted", backend: "overlay" } },
    ] } });

    await runCase(project, "hosts-details-built-on-first-open-and-kept-on-refresh", async page => {
      const advanced = page.locator('details[data-key="hosts-advanced"]');
      const downloads = page.locator('details[data-key="hosts-downloads"]');
      await advanced.waitFor();
      assert.equal(await advanced.locator('[data-key="dns-routing"]').count(), 0);
      assert.equal(await downloads.locator('.hosts-feed').count(), 0);
      await reveal(page, "hosts-advanced");
      const dns = advanced.locator('[data-key="dns-routing"]');
      await dns.waitFor();
      await dns.evaluate(el => window.savedHostsDns = el);
      await advanced.locator('summary').first().click();
      await page.locator('#page-heading [data-action="refresh"]').click();
      await page.waitForFunction(() => !document.querySelector('#page-heading [data-action="refresh"]').disabled);
      assert.equal(await advanced.evaluate(el => el.open), false);
      assert.equal(await dns.evaluate(el => el === window.savedHostsDns), true);
      await reveal(page, "hosts-downloads");
      await downloads.locator('.hosts-feed').waitFor();
    }, { query: "?tab=hosts", fixture: { hostFeedStatus: ["123", "24",
      "1730000000 unchanged https://ok.test/list"].join("\n") } });

    await runCase(project, "hosts-feed-health", async (page) => {
      await reveal(page, "hosts-downloads");
      const downloads = page.locator('[data-key="hosts-downloads"]');
      await downloads.getByText(/Already current/).waitFor();
      await downloads.getByText(/Refresh failed; previous cache retained/).waitFor();
      await downloads.getByText(/Refresh failed; no cached list/).waitFor();
      await downloads.getByText(/Timed out/).waitFor();
      await downloads.getByText(/HTTP error/).waitFor();
      await downloads.locator('[data-key="https://cache.test/list"] > summary').click();
      const feed = downloads.locator('[data-key="https://cache.test/list"]');
      await feed.evaluate(node => { window.savedHostFeed = node; });
      await downloads.getByRole("button", {name: "Retry source: https://cache.test/list"}).click();
      await page.waitForFunction(() => window.__kagamiFixture.commands.some(
        cmd => cmd.includes("hosts-feeds.sh retry 'https://cache.test/list'")));
      assert.equal(await feed.evaluate(node => node === window.savedHostFeed && node.open), true);
      await downloads.locator('[data-key="https://legacy.test/list"] > summary').click();
      await downloads.getByText("https://legacy.test/list", {exact: true}).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands
        .filter(command => command.includes("hosts-feeds.sh status health-v3")).length >= 1), true);
    }, { query: "?tab=hosts", fixture: { hostFeedStatus: [
      "123", "24", "1730000000 unchanged https://ok.test/list",
      "1730000000 failed timeout https://cache.test/list", "0 failed http https://empty.test/list",
      "1730000000 https://legacy.test/list",
    ].join("\n") } });

    await runCase(project, "module-mount-review", async (page) => {
      await page.evaluate(() => {
        window.__kagamiFixture.moduleConflicts = [{ file: "/system/etc/test<sample>", modules: ["alpha_fonts", "beta_audio"] }];
      });
      await page.locator(selector("module-mode")).click();
      const editor = page.locator("#editor");
      await editor.locator('#mount-review-evidence').getByText(/Mounted · OverlayFS.*Skipped/).waitFor();
      await editor.getByText("/system/etc/test<sample>", { exact: true }).waitFor();
      await editor.locator('#mount-review-selection').getByText(/preview: Magic Mount.*direct partition files/).waitFor();
      await editor.locator('input[name="value"][value="overlay"]').check();
      await editor.locator('#mount-review-selection').getByText(/preview: OverlayFS.*requested backend/).waitFor();
      await editor.locator('input[name="value"][value="magic"]').check();
      await editor.locator('#mount-review-draft').getByText(/Selected: Magic Mount/).waitFor();
      await editor.locator('#mount-review details summary').click();
      await editor.locator('#mount-review-file').setInputFiles({
        name: 'result.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
          schema: 1, kind: 'mount-boot-result', boot_id: 'offline-test', plan_sha256: 'a'.repeat(64),
          operations: [{ module: 'alpha_fonts', target: '/system/etc/<sample>', state: 'failed', reason: 'io_error' }],
        })),
      });
      await editor.getByText(/Imported evidence for boot offline-test.*1 failed/).waitFor();
      await editor.getByText('/system/etc/<sample>', { exact: true }).waitFor();

      const commands = await page.evaluate(() => window.__kagamiFixture.commands);
      assert.equal(commands.filter(cmd => cmd.includes("module preview-backends")).length, 1);
      assert.equal(commands.some(cmd => /module (set-mode|mount-all|apply|hot-mount|unmount)\b/.test(cmd)), false);
      await page.locator(selector("dialog-cancel")).click();
      await editor.waitFor({ state: "hidden" });
      await page.evaluate(() => { window.__kagamiFixture.failures["module check-conflicts"] = 1; });
      await page.locator(selector("module-mode")).click();
      await editor.getByText(/Target conflicts could not be checked/).waitFor();
    }, { query: "?tab=modules&view=module&id=alpha_fonts", fixture: {
      bootMount: { backends: { kasumi: { state: 'skipped' } } },
    } });

    await runCase(project, "module-dialog-save-cancel", async (page) => {
      const opener = page.locator(`${selector("module-mode")}[data-id="alpha_fonts"]`);
      await opener.click();
      await page.locator('#editor input[name="value"][value="kasumi"]').check();
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.modules.find((item) => item.id === "alpha_fonts").mode), "auto");
      await opener.click();
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await opener.click();
      await page.locator('#editor input[name="value"][value="kasumi"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.__kagamiFixture.modules.find((item) => item.id === "alpha_fonts").mode === "kasumi");
      assert.ok((await page.locator('[data-key="module-mode"]').innerText()).includes("OverlayFS"), "Persisting a strategy must not claim the running backend changed");
      assert.equal(await page.locator('[data-key="runtime-status"]').innerText(), "OverlayFS Mounted");
      assert.equal(await opener.locator("small").innerText(), "Kasumi Next");
      await back(page);
      // The URL updates before the runtime badge is published by the WebUI.
      const runtimeBadge = page.locator(`${selector("module-detail")}[data-id="alpha_fonts"] [data-runtime-state]`);
      await runtimeBadge.getByText("OverlayFS Mounted", { exact: true }).waitFor();
    }, { query: "?tab=modules&view=module&id=alpha_fonts" });

    await runCase(project, "module-runtime-backends-and-inactive", async (page) => {
      assert.equal(await page.locator('[data-key="mounted-count"] strong').innerText(), "6", "Only mounted and partial runtime evidence contributes to the count");
      assert.equal(await page.locator('[data-key="module-count"] strong').innerText(), String(runtimeModules.length));
      await navigate(page, "modules");
      await page.locator(`${selector("module-detail")}[data-id="disabled"]`).waitFor();
      assert.equal(await page.locator(selector("module-detail")).count(), runtimeModules.length);
      for (const module of runtimeModules) {
        const expectedState = module.runtime?.error ? "unknown" : module.runtime?.state || "unknown";
        const backend = { overlay: "OverlayFS", magic: "Magic Mount", kasumi: "Kasumi Next", none: "None" }[module.runtime?.backend];
        const expectedLabel = module.runtime?.error ? "Could not read mount status" : expectedState === "unknown" ? "Mount status unavailable"
          : `${module.runtime.backend === "none" ? "" : `${backend} `}${{ mounted: "Mounted", unmounted: "Not mounted", partial: "Partially mounted" }[expectedState]}`;
        const item = page.locator(`${selector("module-detail")}[data-id="${module.id}"]`);
        // Offscreen rows use content-visibility: auto. Render before reading innerText.
        await item.scrollIntoViewIfNeeded();
        assert.equal(await item.locator("[data-runtime-state]").getAttribute("data-runtime-state"), expectedState);
        assert.equal(await item.locator("[data-runtime-state]").innerText(), expectedLabel);
        await item.click();
        assert.equal(await page.locator('[data-key="runtime-status"]').innerText(), expectedLabel);
        const actualBackend = page.locator('[data-key="module-mode"] dl div').filter({ has: page.locator("dt", { hasText: "Running backend" }) }).locator("dd");
        // The detail section is also subject to content-visibility during route restoration.
        await actualBackend.scrollIntoViewIfNeeded();
        assert.equal(await actualBackend.innerText(), module.runtime?.error ? "Could not read mount status" : backend || "Unknown");
        if (module.runtime?.error) await page.getByText("Cannot read mountinfo", { exact: true }).waitFor();
        await back(page);
      }
      assert.ok(await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("module list")).every((command) => command.endsWith("module list --include-inactive"))));
      assert.doesNotMatch(await page.locator("#page-content").innerText(), /observed in Kasumi Next|Reported strategy|Active in Kasumi Next/);
      await assertNoOverflow(page);
    }, { fixture: { modules: runtimeModules } });

    await runCase(project, "native-external-mount-observed", async (page) => {
      assert.equal(await page.locator('[data-key="Mount management"] dd').innerText(), "Outside Kagami");
      const details = page.locator('[data-key="native-diagnostics"]');
      assert.equal(await details.locator('[data-key="Runtime activation"] dd').innerText(), "Not checked by Kagami");
      assert.equal(await details.locator('[data-key="External mounts"] dd').innerText(), "Observed · 2");
      assert.equal(await details.locator('[data-key="External mount target 1"] dd').innerText(), "/system/bin/example");
      assert.equal(await details.locator('[data-key="External mount target 2"] dd').innerText(), "/system/etc/example");
      assert.equal(await details.locator('[data-key="Mount namespace"] dd').innerText(), "4:123");
      assert.equal(await page.locator('[data-key="runtime-status"]').innerText(), "Native payload · external mount observed");
    }, {
      query: "?tab=modules&view=module&id=zygisk_vector",
      fixture: { modules: [{
        id: "zygisk_vector", name: "Vector", native_only: true, rules: [],
        runtime: { state: "unknown", backend: "native", reason: "managed_by_root_provider",
          external_mounts: { namespace_id: "4:123", targets: ["/system/bin/example", "/system/etc/example"] } },
      }] },
    });

    await runCase(project, "native-module-options-and-runtime", async (page) => {
      assert.equal(await page.locator('[data-key="Mount management"] dd').innerText(), "Outside Kagami");
      const details = page.locator('[data-key="native-diagnostics"]');
      assert.equal(await details.locator('[data-key="Native payload"] dd').innerText(), "Detected in module files");
      assert.equal(await details.locator('[data-key="Runtime activation"] dd').innerText(), "Not checked by Kagami");
      assert.equal(await details.locator('[data-key="External mounts"] dd').innerText(), "Unverified");
      assert.equal(await details.locator('[data-key="External mount target 1"]').count(), 0);
      const status = page.locator('[data-key="runtime-status"]');
      assert.equal(await status.innerText(), "Native payload · Kagami mount not required");
      assert.equal(await status.getAttribute("data-runtime-state"), "unknown");
      assert.equal(await page.locator(selector("rule-add")).count(), 0);
      assert.equal(await page.locator(selector("module-mode")).count(), 0);
      await page.locator('[data-key="native-diagnostics"]').getByRole('heading', { name: 'Xposed compatibility' }).waitFor();
    }, {
      query: "?tab=modules&view=module&id=zygisk_lsposed",
      fixture: { modules: [{
        id: "zygisk_lsposed", name: "LSPosed", native_only: true, mode: "overlay", rules: [],
        runtime: { state: "unknown", backend: "native", reason: "managed_by_root_provider" },
      }] },
    });

    await runCase(project, "bindhosts-skip-mount", async page => {
      await page.evaluate(() => {
        window.__kagamiFixture.modules.push({ id: "bindhosts", name: "bindhosts", mode: "auto",
          skip_mount: true, runtime: { state: "unknown", backend: null, reason: "no_record", error: null } });
      });
      await navigate(page, "modules");
      const row = page.locator('[data-action="module-detail"][data-id="bindhosts"]');
      await row.getByText("Automatic mount skipped").waitFor();
      await row.click();
      await page.getByText(/This module declares skip_mount/).waitFor();
      assert.ok(await page.locator(selector("module-mode")).isDisabled());
    });

    await runCase(project, "modules-exclude-own-id", async page => {
      await page.evaluate(() => {
        const { modules } = window.__kagamiFixture;
        for (const id of ["kagami_mount_lab", "kagami_mount_lab_tools"])
          modules.push({ ...modules[0], id, name: "Kagami Mount Lab" });
      });
      await navigate(page, "modules");
      await page.locator('[data-action="module-detail"][data-id="kagami_mount_lab_tools"]').waitFor();
      assert.equal(await page.locator('[data-action="module-detail"][data-id="kagami_mount_lab"]').count(), 0);
    });

    await runCase(project, "large-module-list-batches-first-paint-and-keeps-deep-scroll", async page => {
      const firstPaint = await page.evaluate(() => {
        window.firstModuleBatch = 0;
        const observer = new MutationObserver(() => {
          const list = document.querySelector("#module-results .row-list[aria-busy=true]");
          if (!list) return;
          window.firstModuleBatch = list.childElementCount;
          observer.disconnect();
        });
        observer.observe(document.querySelector(".workspace"), {childList:true,subtree:true});
        document.querySelector('[data-action="menu"]')?.click();
        document.querySelector('.side-nav [data-tab="modules"]').click();
        return window.firstModuleBatch;
      });
      assert.equal(firstPaint, 0);
      await page.waitForFunction(() => window.firstModuleBatch > 0);
      assert.equal(await page.evaluate(() => window.firstModuleBatch), 24);
      const list = page.locator('#module-results .row-list[aria-busy=false]');
      await list.waitFor();
      assert.equal(await list.locator(".module-row").count(), 160);
      const deepRow = list.locator('[data-id="batch_140"]');
      await deepRow.scrollIntoViewIfNeeded();
      await deepRow.evaluate(row => row.addEventListener("click", () => {
        window.deepModuleScroll = document.querySelector(".workspace").scrollTop;
      }, {once:true}));
      await deepRow.click();
      const original = await page.evaluate(() => window.deepModuleScroll);
      assert.ok(original > 10000);
      await page.waitForFunction(() => document.querySelector("#page-content")?.dataset.pageView === "module");
      await back(page);
      await page.waitForFunction(() => document.querySelector(".workspace").scrollTop>10000);
      const restored = await page.locator(".workspace").evaluate(el => el.scrollTop);
      assert.ok(Math.abs(restored-original)<1500, `Scroll restored from ${original} to ${restored}`);
      const search = page.locator('[data-field="module-search"]');
      await search.fill("no matching module");
      await page.getByText("No matching results", {exact:true}).waitFor();
      await search.fill("");
      await search.fill("Module 159");
      await page.locator('#module-results [data-id="batch_159"]').waitFor();
      assert.equal(await page.locator("#module-results .module-row").count(), 1);
      assert.equal(await search.evaluate(input => input === document.activeElement), true);
    }, { fixture: { modules: Array.from({length:160}, (_, i) => ({
      id:"batch_" + i, name:"Module " + i, version:"1.0", mode:"auto", strategy:"overlay", rules:[],
    })) } });

    await runCase(project, "module-filter-restores-detached-cards-with-current-data", async page => {
      const result = page.locator('#module-results [data-id="sample_41"]');
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 160);
      assert.equal(await result.locator('md-ripple').count(), 1, "ordinary cards keep the Material ripple");
      await result.evaluate(row => { window.cachedExampleModule = row; });
      const search = page.locator('[data-field="module-search"]');
      await search.fill("not in the module list");
      await page.getByText("No matching results", {exact:true}).waitFor();
      assert.equal(await result.count(), 0);
      await page.evaluate(() => { window.__kagamiFixture.modules[41].name = "Renamed after hidden"; });
      await page.locator(selector("refresh")).click();
      await page.waitForFunction(() => !document.querySelector('[data-action="refresh"]').disabled);
      await search.fill("");
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 160);
      await result.getByText("Renamed after hidden", {exact:true}).waitFor();
      assert.equal(await result.evaluate(row => row === window.cachedExampleModule), true);
      assert.equal(await search.evaluate(input => input === document.activeElement), true);
      await result.click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "sample_41");
    }, { query:"?tab=modules", fixture:{ modules:Array.from({length:160},(_,i)=>({
      id:"sample_"+i, name:"Module "+i, version:"1.0", mode:"auto", strategy:"overlay", rules:[],
    })) } });

    await runCase(project, "module-empty-label-follows-search", async page => {
      const label = page.locator("#module-results .empty-state p");
      const search = page.locator('[data-field="module-search"]');
      await label.waitFor();
      assert.equal(await label.innerText(), "No modules found");
      await search.fill("absent");
      await page.waitForFunction(() => document.querySelector("#module-results .empty-state p")?.textContent === "No matching results");
      await search.fill("");
      await page.waitForFunction(() => document.querySelector("#module-results .empty-state p")?.textContent === "No modules found");
    }, { query: "?tab=modules", fixture: { empty: true } });

    await runCase(project, "module-refresh-preserves-unchanged-content", async page => {
      const list = page.locator('#module-results .row-list[aria-busy="false"]');
      await list.waitFor();
      await list.evaluate(el => {
        window.originalCopies = [...el.querySelectorAll(".row-copy")];
        const modules = window.__kagamiFixture.modules;
        modules[42].version = "2.0";
        modules[258].runtime = { state: "mounted", backend: "overlay", reason: null, error: null };
      });
      await page.locator(selector("refresh")).click();
      await list.locator('[data-id="stable_42"] small').filter({ hasText: "2.0" }).waitFor();
      await list.locator('[data-id="stable_258"] [data-runtime-state="mounted"]').waitFor({ state: "attached" });
      const replaced = await list.evaluate(el => [...el.querySelectorAll(".row-copy")].flatMap((copy, i) =>
        copy === window.originalCopies[i] ? [] : [i]));
      assert.equal(await list.locator(".module-row").count(), 300);
      assert.deepEqual(replaced.filter(i => i !== 42 && i !== 258), [], "unmodified rows keep their DOM");
    }, { query: "?tab=modules", fixture: { modules: Array.from({ length: 300 }, (_, i) => ({
      id: "stable_" + i, name: "Module " + i, version: "1.0", mode: "auto", strategy: "overlay", rules: [],
    })) } });

    await runCase(project, "module-card-cache-does-not-retain-large-snapshots", async page => {
      const query = page.locator('[data-field="module-search"]');
      const row = page.locator('#module-results [data-id="oversize_25"]');
      await row.waitFor();
      assert.equal(await row.locator('md-ripple').count(), 0, "large cards use a CSS press layer");
      assert.equal(await row.getAttribute('type'), 'button');
      assert.equal(await row.locator('[data-runtime-state]').count(), 1);
      await row.evaluate(el => { window.oversizeOriginal = el; });
      await query.fill("matched nothing");
      await page.getByText("No matching results", {exact:true}).waitFor();
      await query.fill("Module 25");
      await row.waitFor();
      assert.equal(await row.evaluate(el => el !== window.oversizeOriginal), true);
      assert.equal(await row.locator('md-ripple').count(), 0);
      await row.press('Enter');
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "oversize_25");
    }, { query:"?tab=modules", fixture:{ modules:Array.from({length:300},(_,i)=>({
      id:"oversize_"+i, name:"Module "+i, version:"1.0", mode:"auto", strategy:"overlay", rules:[],
    })) } });

    await runCase(project, "long-module-culling-keeps-search-keyboard-focus-and-screen-reader-tree", async page => {
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 300 &&
        document.querySelector("#module-results .row-list")?.getAttribute("aria-busy") === "false");
      const list = page.locator("#module-results");
      const last = page.locator('#module-results [data-id="long_299"]');
      const culling = await last.evaluate(row => ({
        contentVisibility: getComputedStyle(row).contentVisibility,
        skipped: !row.querySelector(".row-copy").checkVisibility({ contentVisibilityAuto: true }),
      }));
      assert.equal(culling.contentVisibility, "auto");
      assert.equal(culling.skipped, true, "deep off-screen row is skipped by content-visibility");
      const snapshot = await list.ariaSnapshot();
      assert.match(snapshot, /- status: 300 matching modules/);
      assert.match(snapshot, /Module 0 long_0/);
      assert.match(snapshot, /Module 299 long_299/);
      assert.equal(await page.getByRole("button", { name: /Module 299/ }).count(), 1, "culled off-screen row stays in the accessibility tree");

      await last.focus();
      await page.waitForFunction(() => document.activeElement?.dataset?.id === "long_299");
      const focused = await last.evaluate(row => ({
        active: document.activeElement === row,
        rendered: row.querySelector(".row-copy").checkVisibility({ contentVisibilityAuto: true }),
        top: row.getBoundingClientRect().top,
        bottom: row.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      }));
      assert.equal(focused.active, true);
      assert.equal(focused.rendered, true, "focus brings the culled row into rendering");
      assert.ok(focused.top >= 0 && focused.top < focused.viewportHeight, `focused row top ${focused.top} should be in viewport`);
      assert.ok(focused.bottom > focused.top);
      await last.press("Enter");
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "long_299");
      await back(page);
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 300 &&
        document.querySelector("#module-results .row-list")?.getAttribute("aria-busy") === "false");

      const search = page.locator('[data-field="module-search"]');
      await page.evaluate(() => {
        const scroller = document.querySelector(".workspace");
        if (scroller) scroller.scrollTop = 0;
      });
      await search.focus();
      await search.fill("Module 299");
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 1);
      assert.equal(await search.evaluate(el => document.activeElement === el), true, "filtering the long list keeps focus on the search field");
      const filteredRow = page.locator('#module-results [data-id="long_299"]');
      await filteredRow.waitFor();
      const filteredSnapshot = await list.ariaSnapshot();
      assert.match(filteredSnapshot, /- status: 1 matching modules/);
      assert.match(filteredSnapshot, /Module 299 long_299/);
      assert.equal(await page.getByRole("button", { name: /Module 299/ }).count(), 1);
      assert.equal(await filteredRow.locator(".row-copy").evaluate(el => el.checkVisibility({ contentVisibilityAuto: true })), true);

      let reachesRow = false;
      for (let index = 0; index < 12; index++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate(() => document.activeElement?.dataset?.id === "long_299")) {
          reachesRow = true;
          break;
        }
      }
      assert.equal(reachesRow, true, "Tab from the search field reaches the filtered module row");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => new URL(location.href).searchParams.get("id") === "long_299");
      await back(page);
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 1);
      await search.focus();
      assert.equal(await search.inputValue(), "Module 299");
      await search.fill("");
      await page.waitForFunction(() => document.querySelectorAll("#module-results .module-row").length === 300 &&
        document.querySelector("#module-results .row-list")?.getAttribute("aria-busy") === "false");
      assert.equal(await search.evaluate(el => document.activeElement === el), true, "clearing search keeps focus on the search field");
    }, { query: "?tab=modules", fixture: { modules: Array.from({ length: 300 }, (_, i) => ({
      id: "long_" + i, name: "Module " + i, version: "1.0", mode: "auto", strategy: "overlay", rules: [],
    })) } });

    await runCase(project, "large-module-filter-reuses-rows-and-refreshes-changes", async page => {
      const list = page.locator(selector("module-detail"));
      await page.waitForFunction(() => document.querySelectorAll(".module-row").length === 120);
      await page.evaluate(() => {
        window.retainedModule = document.querySelector('[data-id="sample_0"]');
      });
      const search = page.locator('[data-field="module-search"]');
      await search.fill("driver");
      await page.waitForFunction(() => document.querySelectorAll(".module-row").length === 60);
      assert.equal(await page.evaluate(() => window.retainedModule === document.querySelector('[data-id="sample_0"]')), true);
      assert.equal(await search.evaluate(input => input === document.activeElement), true);
      assert.equal(await list.count(), 60);
      assert.equal(await page.locator('[data-id="sample_1"]').count(), 0);
      await page.evaluate(() => {
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        window.parsedModuleButtons = 0;
        Object.defineProperty(Element.prototype, "innerHTML", { ...descriptor, set(html) {
          descriptor.set.call(this, html);
          if (this instanceof HTMLTemplateElement) window.parsedModuleButtons += this.content.querySelectorAll(".module-row").length;
        }});
        window.retainedNarrowModule = document.querySelector('[data-id="sample_10"]');
      });
      await search.fill("driver 1");
      await page.waitForFunction(() => document.querySelectorAll(".module-row").length === 15);
      assert.equal(await page.evaluate(() => window.parsedModuleButtons), 0);
      assert.equal(await page.evaluate(() => window.retainedNarrowModule === document.querySelector('[data-id="sample_10"]')), true);
      await search.fill("driver");
      await page.waitForFunction(() => document.querySelectorAll(".module-row").length === 60);
      assert.equal(await page.evaluate(() => window.parsedModuleButtons), 0, "Preact should update rows without parsing templates");

      await page.evaluate(() => {
        window.retainedModuleBeforeRefresh = document.querySelector('[data-id="sample_0"]');
        window.__kagamiFixture.modules[0].name = "Renamed driver";
      });
      await page.locator(selector("refresh")).click();
      await page.getByText("Renamed driver", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.retainedModuleBeforeRefresh === document.querySelector('[data-id="sample_0"]')), true);
      await search.fill("");
      await page.waitForFunction(() => document.querySelectorAll(".module-row").length === 120);
      await assertNoOverflow(page);
    }, { query: "?tab=modules", fixture: { modules: Array.from({ length: 120 }, (_, i) => ({
      id: "sample_" + i, name: (i % 2 ? "Effect " : "Driver ") + i, description: "Sample fixture",
      mode: "auto", strategy: "overlay", rules: [],
    })) } });


    await runCase(project, "module-saved-view-and-offline-help", async page => {
      await page.locator(`${selector("module-detail")}[data-id="alpha_fonts"]`).waitFor();
      const search = page.locator('[data-field="module-search"]');
      await search.fill("alpha");
      await page.locator(selector("module-views")).click();
      await page.locator('#editor input[name="name"]').fill("Fonts");
      await page.locator(selector("dialog-save")).click();
      await page.locator('#editor').waitFor({ state: "hidden" });
      await search.fill("");
      await page.locator(selector("module-views")).click();
      await page.locator('#editor input[value="load:0"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator('#editor').waitFor({ state: "hidden" });
      assert.equal(await search.inputValue(), "alpha");
      assert.equal(await page.locator(selector("module-detail")).count(), 1);
      await page.locator(selector("module-detail")).click();
      await page.locator('#module-help-file').setInputFiles({
        name: 'README.md', mimeType: 'text/plain', buffer: Buffer.from('<img src=x onerror="window.unsafeHelp=1">'),
      });
      const help = page.locator('#editor .offline-help-text');
      await help.waitFor();
      assert.match(await help.textContent(), /<img src=x/);
      assert.equal(await help.locator('img').count(), 0);
      assert.equal(await page.evaluate(() => window.unsafeHelp), undefined);
    }, { query: "?tab=modules" });

    await runCase(project, "display-accessibility-preview-persists-independently", async page => {
      await navigate(page, "settings");
      await page.locator(selector("accessibility-appearance")).click();
      await page.locator('#editor input[name="contrast"]').check();
      await page.locator('#editor input[name="motion"]').check();
      assert.equal(await page.locator('.appearance-contrast-sample').getAttribute("data-sample-high"), "on");
      assert.equal(await page.locator('html').getAttribute("data-contrast"), "normal");
      const before = await page.locator('html').getAttribute('data-blur');
      await page.locator(selector("dialog-save")).click();
      await page.locator('#editor').waitFor({ state: "hidden" });
      assert.equal(await page.locator('html').getAttribute("data-contrast"), "high");
      assert.equal(await page.locator('html').getAttribute("data-motion"), "reduced");
      assert.equal(await page.locator('html').getAttribute("data-blur"), before);
      const preferences = page.locator('[data-key="preferences"]');
      const surface = await preferences.evaluate(element => {
        const card = getComputedStyle(element);
        const heading = getComputedStyle(element.querySelector("h2"));
        return {
          corners: [card.borderTopLeftRadius, card.borderTopRightRadius, card.borderBottomLeftRadius, card.borderBottomRightRadius],
          background: card.backgroundColor,
          headingBackground: heading.backgroundColor,
          backdrop: card.backdropFilter,
        };
      });
      assert.ok(surface.corners.every(radius => Number.parseFloat(radius) >= 20),
        "High contrast should keep the Preferences card rounded");
      assert.ok(surface.background.startsWith("rgb("), "High contrast should still have an opaque surface");
      assert.equal(surface.headingBackground, "rgba(0, 0, 0, 0)");
      assert.equal(surface.backdrop, "none");
      await page.reload();
      await page.locator(selector("accessibility-appearance")).waitFor();
      assert.equal(await page.locator('html').getAttribute("data-contrast"), "high");
      assert.equal(await page.locator('html').getAttribute("data-motion"), "reduced");
    });

    await runCase(project, "module-mounted-filter-and-search-focus", async (page) => {
      await page.locator(selector("module-filter")).click();
      await page.locator('#editor input[name="value"][value="active"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.locator(selector("module-detail")).count(), 6);
      assert.deepEqual((await page.locator(`${selector("module-detail")} [data-runtime-state]`).evaluateAll((items) => items.map((item) => item.dataset.runtimeState))).sort(), ["mounted", "mounted", "mounted", "partial", "partial", "partial"]);
      await assertStableInput(page, "module-search", "magic");
      assert.equal(await page.locator(selector("module-detail")).count(), 2);
      await page.locator(`${selector("module-detail")}[data-id="magic_partial"]`).click();
      await back(page);
      assert.equal(await page.locator('[data-field="module-search"]').inputValue(), "magic");
      await assertStableInput(page, "module-search", "kasumi");
      assert.equal(await page.locator(selector("module-detail")).count(), 2, "Legacy Kasumi membership must not enter the mounted filter");
      await page.locator(selector("module-filter")).click();
      await page.locator('#editor input[name="value"][value="kasumi"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.locator('[data-field="module-search"]').fill("");
      await page.locator(`${selector("module-detail")}[data-id="disabled"]`).waitFor();
      assert.deepEqual((await page.locator(selector("module-detail")).evaluateAll((items) => items.map((item) => item.dataset.id))).sort(), ["beta_audio", "disabled"], "Configured-mode filtering remains independent of running backend");
    }, { query: "?tab=modules", fixture: { modules: runtimeModules, failures: { "api system": true } } });

    await runCase(project, "module-runtime-read-failure-is-not-unmounted", async (page) => {
      await page.locator(`${selector("module-detail")}[data-id="alpha_fonts"]`).waitFor();
      await page.evaluate(() => { window.__kagamiFixture.failures["module list"] = true; });
      await page.locator(selector("refresh")).click();
      await page.getByText(/Fixture failure: module list/).first().waitFor();
      assert.equal(await page.getByText("Could not read mount status", { exact: true }).count(), 3);
      assert.equal(await page.locator('[data-runtime-state="mounted"]').count(), 0);
      await page.locator(`${selector("module-detail")}[data-id="alpha_fonts"]`).click();
      assert.equal(await page.locator('[data-key="runtime-status"]').innerText(), "Could not read mount status");
      assert.equal(await page.locator(selector("module-mode")).isEnabled(), false);
      await back(page);
      await page.locator(selector("module-filter")).click();
      await page.locator('#editor input[name="value"][value="active"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.locator(selector("module-detail")).count(), 0, "Stale mounted badges must not survive a failed read");
      await navigate(page, "status");
      assert.equal(await page.locator('[data-key="mounted-count"] strong').innerText(), "—");
    }, { query: "?tab=modules" });

    await runCase(project, "rule-rename-partial-failure", async (page) => {
      const renamed = "/system/fonts/fixture's theme";
      await page.locator(`${selector("rule-edit")}[data-path="/system/fonts"]`).click();
      await page.locator('#editor input[name="path"]').fill(renamed);
      await page.locator('#editor input[name="mode"][value="hide"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#dialog-error").waitFor({ state: "visible" });
      assert.match(await page.locator("#dialog-error").innerText(), /old rule could not be removed/);
      assert.equal(await page.locator('#editor input[name="path"]').inputValue(), renamed, "Failed saves must retain the draft");
      const added = await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("module add-rule")).length);
      assert.equal(added, 1);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.some(command => command.includes('module apply'))), false, 'Do not apply a partially renamed rule');
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      const state = await page.evaluate(() => ({ rules: window.__kagamiFixture.modules.find((item) => item.id === "alpha_fonts").rules, additions: window.__kagamiFixture.commands.filter((command) => command.includes("module add-rule")).length }));
      assert.deepEqual(state.rules, [{ path: renamed, mode: "hide", bypass: false }]);
      assert.equal(state.additions, added, "Partial rename retry must not add the same rule again");
      await page.locator(selector("rule-remove")).click();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.modules.find((item) => item.id === "alpha_fonts").rules), []);
    }, { query: "?tab=modules&view=module&id=alpha_fonts", fixture: { failures: { "module remove-rule": 1 } } });

    await runCase(project, "lit-storage-cards-and-form-preserve-focus-and-draft", async page => {
      const field = page.locator('[data-action="config-edit"][data-field="moduledir"]');
      await field.waitFor();
      await page.evaluate(() => { window.savedStorageRow = document.querySelector('[data-key="field-moduledir"] button'); });
      await page.locator('#page-heading [data-action="refresh"]').click();
      assert.equal(await field.evaluate(node => node === window.savedStorageRow), true);
      await field.click();
      const input = page.locator('#editor input[name="value"]');
      await input.waitFor();
      assert.equal(await input.evaluate(node => node === document.activeElement), false);
      await input.fill("/data/adb/modules-fixture");
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await field.click();
      assert.equal(await input.inputValue(), "/data/adb/modules");
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.locator('[data-action="config-edit"][data-field="fs_type"]').click();
      await page.locator('#editor input[name="value"][value="tmpfs"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.fs_type), "tmpfs");
    }, { query: "?tab=settings&view=storage" });

    await runCase(project, "lit-about-preserves-branding-and-credits", async page => {
      const banner = page.locator(".project-banner");
      await banner.waitFor();
      assert.match(await banner.getAttribute("src"), /^(\.\/banner\.jpg|data:image\/jpeg;base64,)/);
      const credits = await page.locator('[data-key="credits"]').textContent();
      for (const label of ["tr1ckyv2", "Anatdx", "KOWX712", "Default wallpaper:", "Dusk Basin"]) assert.ok(credits.includes(label));
      assert.equal(await page.getByRole("link", { name: /Automated CI builds/ }).getAttribute("href"), "https://t.me/tr1ckyscrappylab");
      assert.equal(await page.getByRole("link", { name: /Discussion group/ }).getAttribute("href"), "https://t.me/tr1ckyscrappyworks");
      assert.doesNotMatch(await page.locator("main").textContent(), /YukiSU|GitLab/i);
    }, { query: "?tab=settings&view=about" });

    await runCase(project, "partition-scan-preserves-defaults", async (page) => {
      await page.locator(selector("partition-scan")).click();
      await page.waitForFunction(() => window.__kagamiFixture.config.partitions.includes("odm_dlkm"));
      const partitions = await page.evaluate(() => window.__kagamiFixture.config.partitions);
      for (const name of ["system", "vendor", "product", "system_ext", "odm", "oem", "vendor_dlkm", "odm_dlkm"]) assert.ok(partitions.includes(name), `Missing managed partition ${name}`);
      assert.equal(new Set(partitions).size, partitions.length);
      await page.locator('[data-key="save-config:partitions"]').getByText("Saved changes are used at the next boot.", { exact: true }).waitFor();
    }, { query: "?tab=settings&view=partitions", fixture: { partitions: [] } });

    await runCase(project, "partition-scan-failure-preserves-config", async (page) => {
      await page.locator(selector("partition-scan")).click();
      await page.getByText(/Fixture failure: config sync-partitions/).first().waitFor();
      const state = await page.evaluate(() => ({ partitions: window.__kagamiFixture.config.partitions, commands: window.__kagamiFixture.commands }));
      assert.deepEqual(state.partitions, []);
      assert.equal(state.commands.some(command => command.includes("config merge-json")), false);
    }, { query: "?tab=settings&view=partitions", fixture: { partitions: [], failures: { "config sync-partitions": 1 } } });

    await runCase(project, "partition-scan-removes-obsolete-resource-directories", async (page) => {
      await page.locator(selector("partition-scan")).click();
      await page.waitForFunction(() => window.__kagamiFixture.config.partitions.includes("odm_dlkm"));
      assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.config.partitions), ["system", "vendor_dlkm", "my_product", "odm_dlkm"]);
    }, { query: "?tab=settings&view=partitions", fixture: { partitions: ["system", "vendor_dlkm", "my_product", "zygisk", "lkm", "webroot"], invalidPartitions: ["zygisk", "lkm", "webroot"] } });

    await runCase(project, "config-write-failure-retry", async (page) => {
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      const toggle = page.locator('md-switch[data-field="debug"]');
      await toggle.click();
      await page.getByText(/Fixture failure: config merge-json/).first().waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.debug), false);
      await page.locator(`${selector("retry-mutation")}[data-key="config:debug"]`).click();
      await page.waitForFunction(() => window.__kagamiFixture.config.debug === true);
      await page.locator('[data-key="save-config:debug"]').getByText("Saved and applied", { exact: true }).waitFor();
      await waitForCommand(page, "config apply");
      assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.config.future_setting), { keep: true });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.policy.owner), "manual");
    }, { query: "?tab=settings", fixture: { failures: { "config merge-json": 1 } } });

    await runCase(project, "config-apply-failure-retry", async (page) => {
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      await page.locator('md-switch[data-field="debug"]').click();
      await page.getByText(/Saved, but runtime application failed/).first().waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.debug), true);
      await waitForCommand(page, "kasumi disable");
      await page.locator(`${selector("retry-mutation")}[data-key="config:debug"]`).click();
      await page.locator('[data-key="save-config:debug"]').getByText("Saved and applied", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("config apply")).length), 2, "Retry must attempt runtime application again");
    }, { query: "?tab=settings", fixture: { failures: { "config apply": 1 } } });

    await runCase(project, "saved-readback-retry", async (page) => {
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      await page.locator('md-switch[data-field="debug"]').waitFor();
      await page.waitForFunction(() => !document.querySelector('md-switch[data-field="debug"]').disabled);
      await page.evaluate(() => { window.__kagamiFixture.failures["config show"] = 1; });
      await page.locator('md-switch[data-field="debug"]').click();
      await page.getByText(/Saved · status not confirmed/).first().waitFor();
      const writes = await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("config merge-json")).length);
      await page.locator(`${selector("retry-mutation")}[data-key="config:debug"]`).click();
      await page.locator('[data-key="save-config:debug"]').getByText("Saved and applied", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("config merge-json")).length), writes, "Readback retry must not repeat a successful mutation");
    }, { query: "?tab=settings" });

    await runCase(project, "slow-save-navigation-refresh", async (page) => {
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      await page.locator('md-switch[data-field="debug"]').click();
      await navigate(page, "modules");
      await page.locator(selector("refresh")).click();
      await navigate(page, "settings");
      await reveal(page, "settings-advanced");
      await reveal(page, "logging-settings");
      await page.locator('[data-key="save-config:debug"]').getByText("Saved and applied", { exact: true }).waitFor();
      assert.equal(await page.locator('md-switch[data-field="debug"]').evaluate((element) => element.selected), true);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.debug), true);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("config merge-json")).length), 1, "Navigation and refresh must not repeat a pending write");
      await openView(page, "storage");
      await page.locator(`${selector("config-edit")}[data-field="moduledir"]`).click();
      await page.locator('#editor input[name="value"]').fill("/data/adb/slow-write");
      await page.locator(selector("dialog-save")).click();
      await page.locator('#editor[aria-busy="true"]').waitFor();
      await page.goBack();
      assert.equal(await page.locator("#editor").isVisible(), true, "Back must not dismiss an operation whose result is still pending");
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.moduledir), "/data/adb/slow-write");
      assert.equal(new URL(page.url()).searchParams.get("view"), "storage");
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands.filter((command) => command.includes("config merge-json")).length), 2, "A locked back action must not duplicate the write");
    }, { query: "?tab=settings", fixture: { delayMs: 200 } });

    await runCase(project, "chinese-breakpoints-keyboard", async (page) => {
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
      for (const width of [390, 480, 840, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        for (const tab of ["status", "modules", "kasumi", "settings"]) {
          await navigate(page, tab);
          await assertNoOverflow(page);
          assert.equal(await page.locator(`[data-tab="${tab}"]`).count(), 1);
        }
        assert.equal(await page.locator(".side-nav").isVisible(), width >= 840);
        await page.screenshot({ path: path.join(output, `${project}-zh-CN-${width}.png`), fullPage: true });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await openView(page, "storage");
      await page.locator(`${selector("config-edit")}[data-field="moduledir"]`).click();
      const field = page.locator('#editor input[name="value"]');
      await field.fill("/data/adb/keyboard-draft");
      await page.setViewportSize({ width: 390, height: 390 });
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--viewport-height") === "390px");
      assert.equal(await field.inputValue(), "/data/adb/keyboard-draft");
      await page.locator(selector("dialog-save")).scrollIntoViewIfNeeded();
      const box = await page.locator(selector("dialog-save")).boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 390, "The keyboard-sized viewport must keep dialog actions reachable");
      await page.screenshot({ path: path.join(output, `${project}-keyboard-dialog.png`), fullPage: true });
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.moduledir), "/data/adb/modules");
    }, { fixture: { language: "zh-CN" } });

    await runCase(project, "offline-report-import", async page => {
      await page.locator('[data-key="boot-protection"]').getByText('Monitoring', { exact: true }).waitFor();
      await openView(page, 'offline-report');
      const report = { schema_version: 1, kind: 'kagami-module-inventory', elapsed_ms: 1.2,
        complete: false, details_truncated: false,
        counts: { modules: 2, files: 2, conflicts: 1, skipped_symlinks: 0, errors: 1 },
        conflicts: [{ target: '/system/<strong data-offline-test>', modules: ['private_a', 'private_b'] }] };
      await page.evaluate(() => {
        window.__reportInput = document.getElementById('offline-json');
        window.__reportFile = document.getElementById('offline-file');
      });
      await page.locator('#offline-json').fill(JSON.stringify(report));
      await page.locator(selector('offline-import')).click();
      await page.getByText('Conflicting targets', { exact: true }).waitFor();
      await page.getByText('Scan incomplete.', { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__reportInput === document.getElementById('offline-json') &&
        window.__reportFile === document.getElementById('offline-file')), true);
      assert.equal(await page.getByText(report.conflicts[0].target, { exact: true }).count(), 0);
      await page.locator('#offline-json').fill('unsent draft');
      await page.locator(selector('offline-toggle')).click();
      await page.getByText(report.conflicts[0].target, { exact: true }).waitFor();
      assert.equal(await page.locator('[data-offline-test]').count(), 0);
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
        value: { writeText(text) { window.copiedReport = JSON.parse(text); } }
      }));
      await page.locator(selector('offline-copy')).click();
      const copied = await page.evaluate(() => window.copiedReport);
      assert.equal(copied.counts.conflicts, 1);
      assert.equal(copied.complete, false);
      assert.deepEqual(copied.conflicts, []);
      assert.equal(await page.locator('#offline-json').inputValue(), 'unsent draft');
      await page.locator(selector('dismiss-toast')).click();
      assert.equal(await page.locator('#toast-stack .toast').count(), 0);
      await page.locator(selector('offline-copy')).click();
      await page.locator('#toast-stack .toast').waitFor();
      await back(page);
      await openView(page, 'offline-report');
      assert.equal(await page.getByText('Conflicting targets', { exact: true }).count(), 0);
      await page.locator('#offline-file').setInputFiles({ name: 'report.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(copied)) });
      await page.getByText('This report contains counts only', { exact: false }).waitFor();
    });

    await runCase(project, "offline-kasumi-kmi-package-diff", async page => {
      await navigate(page, "status");
      await openView(page, "offline-report");
      await page.locator("#offline-json").fill(JSON.stringify({
        schema: 1, kind: "kasumi-kmi-package-diff", runtime_load: "unmeasured", regressed_targets: 1,
        counts: { unchanged: 0, changed: 0, added: 0, removed: 1, absent_both: 0, unmeasured: 0 },
        targets: [{ kernel_kmi: "android16-6.12", difference: "removed", regressed: true,
          before: {status: "verified_bytes", sha256: "PRIVATE"}, after: {status: "missing"} }],
      }));
      await page.locator(selector("offline-import")).click();
      const report = page.locator('[data-key="kasumi-kmi-package-diff"]');
      await report.getByText("android16-6.12", { exact: true }).waitFor();
      await report.getByText("removed · regressed: verified_bytes → missing", { exact: true }).waitFor();
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(value) { window.safePackageDiff = value; } },
      }));
      await report.locator(selector("offline-copy")).click();
      const exported = await page.evaluate(() => window.safePackageDiff);
      assert.doesNotMatch(exported, /PRIVATE|sha256/);
      assert.equal(JSON.parse(exported).runtime_load, "unmeasured");
    });

    await runCase(project, "offline-kasumi-next-import", async page => {
      await navigate(page, "status");
      await openView(page, "offline-report");
      const input = page.locator("#offline-json");
      const preview = page.locator(selector("offline-import"));
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { writeText: async text => { window.copiedKasumiReport = text; } },
      }));
      await input.fill(JSON.stringify({
        schema: 1, evidence: "supplied_offline_reports", kasumi_runtime: "unmeasured",
        package: { scope: "device_label", status: "candidate_found", kmi: "android16-6.12", checks: {
          package_sha256_check: "unmeasured", vermagic_check: "failed", label_match: "passed",
          elf_header: "passed", crc_integrity: "unmeasured",
        } },
        android_device_compatibility: "unmeasured", stock_arm64_qemu: {
          status: "passed", reason: "private test reason", checks: { guest_init: "passed",
            fixture_read: "passed", guest_end: "passed", clean_shutdown: "passed", kernel_fault_scan: "passed" },
        },
      }));
      await preview.click();
      const support = page.locator('[data-key="kasumi-next-support-summary"]');
      await support.getByText("Stock ARM64 QEMU", { exact: true }).waitFor();
      const vermagic = support.locator("dl > div").filter({ hasText: "vermagic" });
      await vermagic.getByText("Failed", { exact: true }).waitFor();
      await support.locator(selector("offline-copy")).click();
      await page.waitForFunction(() => Boolean(window.copiedKasumiReport));
      assert.doesNotMatch(await page.evaluate(() => window.copiedKasumiReport), /private/);

      await input.fill(JSON.stringify({
        schema: 1, evidence: "supplied_offline_reports", kasumi_runtime: "unmeasured",
        android_device_compatibility: "unmeasured", stock_arm64_qemu: null,
        package: { scope: "matrix", status: "matrix_incomplete",
          counts: { candidate_found: 1, asset_missing: 1, ambiguous_asset: 0, invalid_elf_header: 0,
            asset_size_limit: 0, asset_integrity_failed: 0, asset_unreadable: 0 },
          checks: { package_sha256_check: "unmeasured", vermagic_check: "unmeasured" },
          attention: [{ kmi: "android15-6.6", status: "asset_missing" }],
        },
      }));
      await preview.click();
      const missingPackage = support.locator("dl > div").filter({ hasText: "android15-6.6" });
      await missingPackage.getByText("asset_missing", { exact: true }).waitFor();

      await input.fill(JSON.stringify({
        schema: 1, status: "conflicts_found", live_mounts: "not_inspected", operation_count: 2,
        exact_conflicts: [{ target: "/private/target", modules: ["private-a", "private-b"] }],
        file_ancestor_conflicts: [], comparison: { new: [{}], resolved: [], changed: [], unchanged: 0 },
        regressions: [{}],
      }));
      await preview.click();
      const plan = page.locator('[data-key="kasumi-next-plan-summary"]');
      await plan.getByText("New conflict regressions", { exact: true }).waitFor();
      assert.equal(await page.getByText("/private/target", { exact: true }).count(), 0);
      await plan.locator(selector("offline-copy")).click();
      await page.waitForFunction(() => JSON.parse(window.copiedKasumiReport).kind === "kasumi-next-plan-summary");
      const clipboard = await page.evaluate(() => window.copiedKasumiReport);
      assert.doesNotMatch(clipboard, /private/);
      assert.equal(JSON.parse(clipboard).regressions, 1);

      await page.locator("#offline-compare-json").fill(JSON.stringify({
        schema: 1, status: "no_declared_conflicts", live_mounts: "not_inspected", operation_count: 2,
        exact_conflicts: [], file_ancestor_conflicts: [],
      }));
      await page.locator(selector("offline-compare-import")).click();
      const changes = page.locator('[data-key="offline-comparison-result"]');
      await changes.getByText("1 → 0 (-1)", { exact: true }).waitFor();
      await changes.locator(selector("offline-compare-copy")).click();
      await page.waitForFunction(() => JSON.parse(window.copiedKasumiReport).mode === "kasumi-summary");
      const copiedDiff = JSON.parse(await page.evaluate(() => window.copiedKasumiReport));
      assert.equal(copiedDiff.counts.exact_conflicts.delta, -1);
      assert.equal(copiedDiff.target_changes, null);
      await assertNoOverflow(page);
    });

    await runCase(project, "offline-report-compare", async page => {
      await page.locator('[data-key="boot-protection"]').getByText("Monitoring", { exact: true }).waitFor();
      await openView(page, "offline-report");
      const report = { schema_version: 1, kind: "kagami-module-inventory", elapsed_ms: 1.2,
        complete: true, details_truncated: false,
        counts: { modules: 2, files: 2, conflicts: 1, skipped_symlinks: 0, errors: 0 },
        conflicts: [{ target: "/system/old", modules: ["private-a", "private-b"] }] };
      await page.locator("#offline-json").fill(JSON.stringify(report));
      await page.locator(selector("offline-import")).click();
      const changed = { ...report, conflicts: [{ target: "/system/new", modules: ["private-a", "private-b"] }] };
      await page.evaluate(() => { window.__compareInput = document.getElementById("offline-compare-json"); });
      await page.locator("#offline-compare-file").setInputFiles({ name: "newer.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
      const result = page.locator('[data-key="offline-comparison-result"]');
      await result.getByText("Resolved overlaps", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__compareInput === document.getElementById("offline-compare-json")), true);
      await page.locator("#offline-compare-json").fill("unsent draft");
      assert.equal(await result.getByText("/system/new", { exact: true }).count(), 0);
      await page.locator(selector("offline-compare-toggle")).click();
      await result.getByText("/system/new", { exact: true }).waitFor();
      await result.getByText("/system/old", { exact: true }).waitFor();
      assert.equal(await page.locator("#offline-compare-json").inputValue(), "unsent draft");
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(text) { window.copiedComparison = JSON.parse(text); } }
      }));
      await page.locator(selector("offline-compare-copy")).click();
      const copied = await page.evaluate(() => window.copiedComparison);
      assert.deepEqual(copied.target_changes, { added: 1, resolved: 1, changed: 0 });
      assert.doesNotMatch(JSON.stringify(copied), /private-|system/);
      await page.locator("#offline-compare-json").fill(JSON.stringify({ ...changed, conflicts: [] }));
      await page.locator(selector("offline-compare-import")).click();
      await result.getByText("Comparing counts only.", { exact: false }).waitFor();
      assert.equal(await result.getByText("/system/new", { exact: true }).count(), 0);
      await page.locator("#offline-compare-json").fill(JSON.stringify({ ...changed, complete: false }));
      await page.locator(selector("offline-compare-import")).click();
      await result.getByText("At least one scan is incomplete.", { exact: false }).waitFor();
      assert.equal(await result.getByText("Resolved overlaps", { exact: true }).count(), 0);
      await page.locator("#offline-compare-json").fill(JSON.stringify({ schema_version: 1, elapsed_ms: 0, checks: [] }));
      await page.locator(selector("offline-compare-import")).click();
      await page.getByText("Report types do not match.", { exact: true }).waitFor();
      assert.equal(await result.count(), 0);
      await page.locator(selector("offline-clear")).click();
      assert.equal(await page.locator("#offline-compare-json").count(), 0);
    });

    await runCase(project, "offline-rro-preflight", async page => {
      await page.locator('[data-key="boot-protection"]').getByText("Monitoring", { exact: true }).waitFor();
      await openView(page, "offline-report");
      const report = { schema_version: 1, kind: "kagami-rro-preflight", declaration: "declared_rro",
        observed: "not_listed", expected: "enabled", target_name_declared: true,
        resources_map_declared: true, package: "private.overlay" };
      await page.locator("#offline-json").fill(JSON.stringify(report));
      await page.locator(selector("offline-import")).click();
      const card = page.locator('[data-key="rro-report"]');
      await card.getByText("Not shown in this snapshot", { exact: true }).waitFor();
      await card.getByText("Not verified", { exact: true }).waitFor();
      assert.equal(await page.locator("#offline-compare-json").count(), 0);
      assert.equal(await card.getByText("private.overlay", { exact: false }).count(), 0);
    });

    await runCase(project, "advanced-logging-save-to-downloads", async page => {
      await navigate(page, "settings");
      const pause = page.locator("md-switch[data-ui-diagnostic-pause]");
      await page.locator("md-switch[data-ui-diagnostic-pause]:not([disabled])").waitFor();
      await page.locator('details[data-key="settings-advanced"] > summary').click();
      const logging = page.locator('details[data-key="logging-settings"]');
      await logging.locator("summary").click();
      const save = logging.getByRole("button", { name: /Save to Downloads/ });
      await save.waitFor();
      assert.equal(await save.isDisabled(), true);
      assert.equal(await logging.locator("md-switch").count(), 3);
      await pause.click();
      await page.waitForFunction(() => !document.querySelector('[data-action="save-logging-report"]').disabled);
      await save.click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      const exports = await page.evaluate(() => window.__kagamiFixture.commands.filter(c =>
        c.includes("diagnostics.sh") && !c.includes("--logging-state") && !c.includes("--set-logging")));
      assert.equal(exports.length, 1);
      assert.match(exports[0], /KDIAG1/);
    });

    await runCase(project, "diagnostic-live-switch-restores-device-state-on-render", async page => {
      const toggle = page.locator("md-switch[data-ui-diagnostic-pause]");
      await toggle.waitFor();
      await page.waitForFunction(() => {
        const control = document.querySelector("md-switch[data-ui-diagnostic-pause]");
        return control && !control.disabled && control.selected;
      });
      await toggle.evaluate(control => {
        window.retainedDiagnosticSwitch = control;
        control.selected = false;
      });
      assert.equal(await toggle.evaluate(control => control.selected), false);
      await page.locator('#page-heading [data-action="refresh"]').click();
      await page.waitForFunction(() => window.retainedDiagnosticSwitch.selected);
      assert.equal(await toggle.evaluate(control => control === window.retainedDiagnosticSwitch), true);
      assert.equal(await page.evaluate(() => localStorage.getItem("fixture_diagnostic_logging")), null);
    }, { query: "?tab=settings" });

    await runCase(project, "settings-refresh-retries-failed-diagnostic-read", async page => {
      const toggle = page.locator("md-switch[data-ui-diagnostic-pause]");
      const trigger = page.locator(selector("export-diagnostics"));
      await page.waitForFunction(() => window.__kagamiFixture.failures["--logging-state"] === 0);
      assert.equal(await toggle.evaluate(control => control.disabled), true);
      assert.equal(await trigger.isDisabled(), true);
      await page.locator('#page-heading [data-action="refresh"]:not([disabled])').click();
      await page.locator('[data-action="export-diagnostics"]:not([disabled])').waitFor();
      assert.equal(await toggle.evaluate(control => control.disabled), false);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands
        .filter(command => command.includes("--logging-state")).length), 2);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands
        .some(command => command.includes("--set-logging"))), false);
      await page.evaluate(() => {
        const fixture = window.__kagamiFixture;
        fixture.held.push("diagnostics.sh '");
        fixture.failures["diagnostics.sh '"] = 1;
      });
      await trigger.evaluate(button => { button.click(); button.click(); });
      await page.waitForFunction(() => window.__kagamiFixture.pending.length === 1);
      assert.equal(await trigger.isDisabled(), true);
      assert.equal(await toggle.evaluate(control => control.disabled), true);
      await page.evaluate(() => window.__kagamiFixture.release());
      await page.locator('#toast-stack').getByText(/Fixture failure/).waitFor();
      assert.equal(await trigger.isDisabled(), false);
      await trigger.click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.commands
        .filter(command => command.includes("diagnostics.sh '")).length), 2);
    }, { query: "?tab=settings", fixture: { diagnosticLogging: true, failures: { "--logging-state": 1 }, delayMs: 80 } });

    await runCase(project, "diagnostic-logging-opt-in", async page => {
      await navigate(page, "settings");
      const toggle = page.locator("md-switch[data-ui-diagnostic-pause]");
      const exportButton = page.locator(selector("export-diagnostics"));
      await page.locator("md-switch[data-ui-diagnostic-pause]:not([disabled])").waitFor();
      assert.equal(await toggle.evaluate(el => el.selected), true);
      await page.getByText("debug only do not touch", { exact: true }).waitFor();
      assert.equal(await exportButton.isDisabled(), true);
      await toggle.click();
      await page.waitForFunction(() => !document.querySelector('[data-action="export-diagnostics"]').disabled);
      assert.equal(await toggle.evaluate(el => el.selected), false);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => !document.querySelector('[data-action="export-diagnostics"]').disabled);
      await exportButton.click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      await toggle.click();
      await page.waitForFunction(() => localStorage.getItem("fixture_diagnostic_logging") === "disabled");
      await page.reload({ waitUntil: "networkidle" });
      await page.locator("md-switch[data-ui-diagnostic-pause]:not([disabled])").waitFor();
      assert.equal(await toggle.evaluate(el => el.selected), true);
      assert.equal(await exportButton.isDisabled(), true);
    });

    await runCase(project, "dialog-close-renders-once", async page => {
      await navigate(page, "settings");
      await page.locator('[data-action="preference"][data-key="theme"]').click();
      const dialog = page.locator("#editor");
      await dialog.waitFor({ state: "visible" });
      await page.locator('[data-action="refresh"]:not([aria-busy="true"])').waitFor({ state: "attached" });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        window.dispatchEvent(new ErrorEvent("error"));
        resolve();
      }))));
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.evaluate(() => window.dispatchEvent(new Event("unhandledrejection")));
      await page.locator(selector("export-diagnostics")).click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      const report = await page.evaluate(() => window.__kagamiFixture.commands.find(c => c.includes("diagnostics.sh") && !c.includes("--logging-state") && !c.includes("--set-logging")));
      const between = report.match(/script error -\|([^']*?)promise error -/);
      assert.ok(between, "trace covers the dialog dismissal");
      assert.equal((between[1].match(/render ok /g) || []).length, 1);
    }, { fixture: { diagnosticLogging: true } });

    await runCase(project, "export-session-log", async page => {
      await navigate(page, "settings");
      await page.evaluate(async () => {
        window.dispatchEvent(new ErrorEvent("error", { message: "sensitive.example" }));
        document.querySelector(".workspace").dispatchEvent(new Event("scroll"));
        // Stall between callbacks to exercise the real WebUI export path.
        await new Promise(resolve => requestAnimationFrame(() => {
          const end = performance.now() + 85;
          while (performance.now() < end) { /* synthetic UI stall */ }
          requestAnimationFrame(resolve);
        }));
      });
      await page.locator(selector("export-diagnostics")).click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      const command = await page.evaluate(() => window.__kagamiFixture.commands.find(c => c.includes("diagnostics.sh") && !c.includes("--logging-state") && !c.includes("--set-logging")));
      assert.match(command, /settings open -/);
      assert.match(command, /render ok [0-9]+/);
      assert.match(command, /script error -/);
      const frameFields = command.match(/'([1-9]\d*(?: \d+){5})' '[^']*' 'KDIAG1\|[^']*'$/);
      assert.ok(frameFields, "diagnostic export includes all six frame fields");
      const [samples, , atLeast50, atLeast100, , atLeast20] = frameFields[1].split(" ").map(Number);
      assert.ok(samples >= atLeast20 && atLeast20 >= atLeast50 && atLeast50 >= atLeast100,
        "longer frame thresholds are subsets of the shorter ones");
      assert.match(command, /\d+ \d{2,} settings scroll [-a-zA-Z,]+ (?:-|\d+) (?:-|\d+) (?:-|card\.[a-z-]+)/);
      assert.doesNotMatch(command, /sensitive|alpha_fonts/);
    }, { fixture: { diagnosticLogging: true } });

    await runCase(project, "diagnostic-ui-classes", async page => {
      await navigate(page, "settings");
      const exercise = selector => page.evaluate(selector => new Promise(resolve => {
        document.querySelector(selector).click();
        requestAnimationFrame(() => {
          const end = performance.now() + 85;
          while (performance.now() < end) { /* synthetic UI stall */ }
          requestAnimationFrame(resolve);
        });
      }), selector);
      await exercise('[data-key="preferences"] .section-heading');
      await exercise('[data-action="preference"][data-key="theme"]');
      await page.locator("#editor").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.locator(selector("export-diagnostics")).click();
      await page.getByText("kagami-diagnostics-20261213-120000-ABC123.txt", { exact: true }).waitFor();
      const command = await page.evaluate(() => window.__kagamiFixture.commands.find(c => c.includes("diagnostics.sh") && !c.includes("--logging-state") && !c.includes("--set-logging")));
      assert.match(command, /settings card-click [^|' ]+ (?:-|\d+) (?:-|\d+) card\.preferences/);
      assert.match(command, /settings dialog-open [^|' ]+ (?:-|\d+) (?:-|\d+) dialog\.theme/);
    }, { fixture: { diagnosticLogging: true } });

    await runCase(project, "copy-diagnostic-summary", async page => {
      await page.locator('[data-key="boot-protection"]').getByText("Monitoring", { exact: true }).waitFor();
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(text) { window.copiedReport = JSON.parse(text); } }
      }));
      await reveal(page, "status-diagnostics");
      await page.locator(selector("copy-diagnostics")).click();
      const report = await page.evaluate(() => window.copiedReport);
      assert.equal(report.preview, false);
      assert.equal(report.mounting_paused, false);
      assert.equal(report.selected_metamodule, "kagami_mount_lab");
      assert.equal(report.module_states, null);
    }, { fixture: { failures: { "module list": true } } });

    for (const [label, fixture, state, count] of [
      ["normal", {}, "Monitoring", "0 / 3"],
      ["paused", { mountingDisabled: true }, "Mounting paused", "0 / 3"],
      ["unavailable", { failures: { "recovery status": true } }, "Unknown", "—"],
    ]) {
      await runCase(project, `boot-protection-${label}`, async page => {
        const panel = page.locator('[data-key="boot-protection"]');
        await panel.getByText(state, { exact: true }).waitFor();
        await panel.getByText(count, { exact: true }).waitFor();
        assert.equal(await panel.locator(selector("recovery-reset")).count(), Number(label === "paused"));
      }, { fixture });
    }

    await runCase(project, "copy-redacted-support-report", async page => {
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(value) { window.copiedSupportReport = JSON.parse(value); } },
      }));
      await page.locator('[data-key="boot-error"]').getByText("Journal sample: 2 match, 1 unverified", { exact: true }).waitFor();
      await reveal(page, "status-diagnostics");
      await page.locator(selector("copy-support-report")).click();
      const report = await page.evaluate(() => window.copiedSupportReport);
      assert.equal(report.kind, "kagami-support-summary");
      assert.deepEqual(report.timing_ms, { apks: 10, hosts: 20, mount: 50, scan: 7 });
      assert.equal(report.backends.overlay.reason, "cleanup_incomplete");
      assert.deepEqual(report.backends.overlay.cleanup, { status: "journal_sampled", retained: 2, unmatched: 1 });
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|\/data\/adb/);
    }, { fixture: { bootTiming: { apks: 10, hosts: 20, mount: 50, scan: 7 },
      bootMount: { backends: { overlay: { state: "failed", cleanup_incomplete: true, path: "PRIVATE",
        cleanup_preview: { status: "journal_sampled", retained: 2, unmatched: 1, path: "PRIVATE" } } } } } });

    await runCase(project, "boot-phase-timing", async page => {
      await reveal(page, "status-technical");
      const timing = page.locator('[data-key="boot-timing"]');
      await timing.getByText("Module discovery (within mount pipeline)", { exact: true }).waitFor();
      for (const ms of [10, 20, 50, 7]) {
        await timing.getByText(ms + " ms", { exact: true }).waitFor();
      }
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(value) { window.safeBootReport = JSON.parse(value); } },
      }));
      await page.locator('[data-key="boot-error"]').locator(selector("copy-boot-report")).click();
      assert.deepEqual(await page.evaluate(() => window.safeBootReport.timing_ms),
        { apks: 10, hosts: 20, mount: 50, scan: 7 });
    }, { fixture: { stageResult: "7", bootTiming: { apks: 10, hosts: 20, mount: 50, scan: 7 } } });

    await runCase(project, "boot-report-redacted", async page => {
      const card = page.locator('[data-key="boot-error"]');
      await card.getByText("The mount command returned a nonzero exit code this boot.", { exact: true }).waitFor();
      await card.getByText("Bootloop protection reports that mounting is paused.", { exact: true }).waitFor();
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText(value) { window.safeBootReport = JSON.parse(value); } },
      }));
      await card.locator(selector("copy-boot-report")).click();
      const copied = await page.evaluate(() => window.safeBootReport);
      assert.deepEqual(Object.keys(copied).sort(), ["mount_exit_code", "mount_status", "protection_status", "schema_version", "signals", "threshold", "unconfirmed_boots"]);
      assert.deepEqual(copied.signals, ["protection_paused", "mount_failed"]);
      assert.equal(copied.mount_exit_code, 7);
      assert.equal(copied.protection_status, "paused");
      assert.equal(copied.threshold, 3);
      await card.locator(selector("open-boot-logs")).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "logs");
    }, { fixture: { stageResult: "7", mountingDisabled: true } });

    await runCase(project, "boot-report-snapshot-unavailable", async page => {
      const card = page.locator('[data-key="boot-error"]');
      await card.getByText("Some status could not be read; its current value is unknown.", { exact: true }).waitFor();
      assert.equal(await card.getByText("Bootloop protection reports that mounting is paused.", { exact: true }).count(), 0);
    }, { fixture: { failures: { "recovery status": true }, mountingDisabled: true } });

    await runCase(project, "boot-result-and-checkpoint-values", async (page) => {
      await reveal(page, "status-technical");
      const mounts = page.locator('[data-key="mounts"]');
      await mounts.getByText("Exit 7", { exact: true }).waitFor();
      const details = mounts.locator('[data-key="mount-breakdown"]');
      await details.locator('summary').click();
      await details.getByText("kagami_mount_lab", { exact: true }).waitFor();
      await navigate(page, "settings");
      await reveal(page, "settings-advanced");
      await page.locator(selector("checkpoint-restore")).click();
      const review = page.locator("#editor");
      await review.getByText("false → null", { exact: true }).waitFor();
      await review.getByText('Absent → "<b>saved</b>"', { exact: true }).waitFor();
      assert.equal(await review.locator(".checkpoint-change b").count(), 0);
      await assertNoOverflow(page);
    }, { fixture: { stageResult: "7", checkpoint: { available: true, revision: "1:2",
      changed_keys: ["debug", "label"], changes: [{key: "debug", current: "false", saved: "null"},
        {key: "label", saved: '"<b>saved</b>"'}] } } });

    await runCase(project, "runtime-read-failure", async (page) => {
      await waitForCommand(page, "api system");
      await page.getByText(/Fixture failure: api system/).first().waitFor();
      await navigate(page, "modules");
      await page.getByText("Alpha Fonts", { exact: true }).first().waitFor();
      await assertNoOverflow(page);
    }, { fixture: { failures: { "api system": true } } });

    await runCase(project, "hide-rules-active-and-builtin-lkm", async (page) => {
      await openView(page, "hide");
      await page.getByText("Confirmed active", { exact: true }).waitFor();
      assert.equal(await page.locator('code[dir="ltr"]').first().getAttribute("dir"), "ltr");
      await back(page);
      await openView(page, "rules");
      await page.locator(".rule-details details").first().waitFor();
      assert.equal(await page.locator(".rule-details details").count(), 2);
      await page.locator(".rule-details summary").filter({ hasText: "/system/etc/audio" }).click();
      await page.getByText("/data/adb/modules/beta_audio/system/etc/audio", { exact: true }).waitFor();
      assert.equal(await page.locator('#page-content [role="alert"]').count(), 0);
      await back(page);
      await openView(page, "lkm");
      await page.getByText("Kasumi Next is provided by the kernel. External module controls do not apply.", { exact: true }).waitFor();
      assert.equal(await page.locator(`${selector("lkm-load")}, ${selector("lkm-unload")}`).count(), 0);
      assert.equal(await page.locator('md-switch[data-field="lkm_autoload"]').count(), 0);
    }, { query: "?tab=kasumi", fixture: { builtin: true } });

    await runCase(project, "lkm-unverified-protocol", async page => {
      await page.setViewportSize({ width: 320, height: 740 });
      await page.locator(selector("lkm-load")).click();
      await page.locator(selector("dialog-save")).click();
      const message = page.locator("#dialog-error");
      await message.waitFor({ state: "visible" });
      assert.match(await message.innerText(), /^Load failed: Kagami could not verify the kernel module protocol/);
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      const status = page.locator('[data-key="save-lkm:load"]');
      assert.match(await status.innerText(), /Load failed/);
      assert.doesNotMatch(await page.locator("#page-content").innerText(), /Could not save|unavailable or incompatible/);
      await assertNoOverflow(page);
    }, { query: "?tab=kasumi&view=lkm", fixture: {
      noLkm: true, unavailable: true, loadError: "loaded Kasumi Next LKM protocol is unavailable or incompatible",
    } });

    await runCase(project, "lkm-unload-failure", async (page) => {
      await page.locator(selector("lkm-unload")).click();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#dialog-error").waitFor({ state: "visible" });
      assert.match(await page.locator("#dialog-error").innerText(), /Fixture failure: lkm unload/);
      assert.equal(await page.evaluate(() => window.__kagamiFixture.lkm.loaded), true);
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      assert.equal(await page.locator(selector("lkm-unload")).count(), 1);
      assert.equal(await page.locator(selector("lkm-load")).count(), 0);
    }, { query: "?tab=kasumi&view=lkm", fixture: { failures: { "lkm unload": 1 } } });

    await runCase(project, "protocol-mismatch", async (page) => {
      await page.locator("#page-content").getByText(/Kasumi Next Protocol Mismatch/i).first().waitFor();
      assert.equal(await page.getByText("Controller connected", { exact: true }).count(), 0);
      await navigate(page, "kasumi");
      await page.locator('[role="alert"]').getByText(/Kasumi Next protocol mismatch/i).first().waitFor();
    }, { fixture: { mismatch: true } });

    await runCase(project, "saved-hide-rule-not-active", async (page) => {
      await page.getByText("Saved · not observed as active", { exact: true }).waitFor();
      assert.equal(await page.getByText("Confirmed active", { exact: true }).count(), 0);
      assert.equal(await page.locator(selector("hide-remove")).count(), 1, "A saved rule remains editable when it is not observed active");
    }, { query: "?tab=kasumi&view=hide", fixture: { hidesActive: false } });

    await runCase(project, "disabled-kasumi-retains-inactive-rules", async (page) => {
      await page.getByText("Saved · not observed as active", { exact: true }).waitFor();
      assert.equal(await page.getByText("Confirmed active", { exact: true }).count(), 0);
      await back(page);
      await openView(page, "rules");
      await page.getByText("No active rules reported", { exact: true }).waitFor();
      assert.equal(await page.locator(".rule-details details").count(), 0);
      assert.equal(await page.locator('#page-content [role="alert"]').count(), 0);
    }, { query: "?tab=kasumi&view=hide", fixture: { kasumiDisabled: true } });

    await runCase(project, "policy-and-root-trace-presets", async (page) => {
      await reveal(page, "feature-advanced");
      const policySection = page.locator('[data-key="kasumi-policy"]');
      await policySection.getByText("App concealment policy", { exact: true }).waitFor();
      await policySection.getByText("Allow and deny UID lists still apply", { exact: false }).waitFor();
      await policySection.getByText("Concealed apps (allow list) (1)", { exact: true }).waitFor();
      await policySection.getByText("10234", { exact: true }).waitFor();
      await policySection.locator('[data-action="policy-owner"]').click();
      await page.locator('#editor').getByText("KernelSU unmount policy", { exact: true }).waitFor();
      await page.locator('#editor').getByText("allow and deny UID lists still apply with them", { exact: false }).waitFor();
      await page.locator('#editor input[name="value"][value="auto"]').check();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.__kagamiFixture.config.policy.owner === "auto");
      await waitForCommand(page, "config apply");
      await page.waitForFunction(() => document.querySelector('[data-key="kasumi-policy"]').innerText.includes("kernelsu · allow 1 · deny 0"));
      await policySection.locator('[data-action="policy-check-uid"]').click();
      await page.locator('#editor select[name="package"]').selectOption({ label: 'com.example.music · UID 10142' });
      assert.equal(await page.locator('#editor input[name="uid"]').inputValue(), "10142");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await policySection.getByText("UID 10142 · Not concealed (NONE)", { exact: true }).waitFor();
      await policySection.getByText("KernelSU unmount live answer: yes", { exact: false }).waitFor();
      await policySection.locator('[data-action="policy-add-allow"]').click();
      await page.locator('#editor select[name="package"]').selectOption({ label: 'com.example.music · UID 10142' });
      assert.equal(await page.locator('#editor input[name="uid"]').inputValue(), "10142");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.__kagamiFixture.config.policy.allow_uids.includes(10142));
      await policySection.getByText("Concealed apps (allow list) (2)", { exact: true }).waitFor();
      await policySection.locator('[data-action="policy-check-uid"]').click();
      await page.locator('#editor input[name="uid"]').fill('10142');
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await policySection.getByText("UID 10142 · Concealed (SPOOF)", { exact: true }).waitFor();
      await policySection.locator('[data-action="policy-uid-remove"][data-kind="allow"][data-uid="10142"]').click();
      await page.waitForFunction(() => !window.__kagamiFixture.config.policy.allow_uids.includes(10142));
      await policySection.getByText("Concealed apps (allow list) (1)", { exact: true }).waitFor();
      await policySection.locator('[data-action="policy-add-detectors"]').click();
      await page.waitForFunction(() => window.__kagamiFixture.config.policy.allow_uids.includes(10150));
      await policySection.getByText("Concealed apps (allow list) (2)", { exact: true }).waitFor();
      await policySection.locator('[data-action="policy-uid-remove"][data-kind="allow"][data-uid="10150"]').click();
      await page.waitForFunction(() => !window.__kagamiFixture.config.policy.allow_uids.includes(10150));

      await page.locator('[data-action="evasion-property-preset"]').click();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "evasion property preset general");
      await page.locator('.rule-row[data-key="evasion-property-ro.build.tags"]').waitFor();
      await page.waitForFunction(() => window.__kagamiFixture.evasion.property_rules.length === 30);

      await navigate(page, "kasumi");
      await openView(page, "hide");
      const suggestions = page.locator('[data-key="hide-suggestions"]');
      await suggestions.getByText("Root trace suggestions", { exact: true }).waitFor();
      await suggestions.locator('[data-action="hide-add"][data-path="/system/bin/daemonsu"]').click();
      await page.locator('#editor input[name="value"]').waitFor();
      await page.locator('#editor input[name="value"]').fill("/system//bin/./daemonsu/");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "hide add '/system/bin/daemonsu'");
      await page.waitForFunction(() => window.__kagamiFixture.hides.includes("/system/bin/daemonsu"));
      await assertNoOverflow(page);
    }, { query: "?tab=features", fixture: { packages: "package:com.example.browser uid:10123\npackage:com.example.music uid:10142\npackage:me.garfieldhan.holmes uid:10150\n" } });

    await runCase(project, "evasion-rules-from-ui", async (page) => {
      await reveal(page, "feature-advanced");
      const rulesSection = page.locator('[data-key="evasion-rules"]');
      await rulesSection.getByText("Evasion rules", { exact: true }).waitFor();
      await rulesSection.getByText("Camouflage rules (0)", { exact: true }).waitFor();
      await page.locator('[data-action="evasion-camo-add"]').click();
      await page.locator('#editor select[name="process"]').selectOption({ label: 'com.example.bro · PID 4242 · UID 10123' });
      assert.equal(await page.locator('#editor input[name="uid"]').inputValue(), "10123");
      assert.equal(await page.locator('#editor input[name="orig_comm"]').inputValue(), "com.example.bro");
      await page.locator('#editor input[name="masked_comm"]').fill("kworker/0:7");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "evasion camo add 10123 'com.example.bro' 'kworker/0:7'");
      const camoRow = page.locator('.rule-row[data-key="evasion-camo-10123-com.example.bro"]');
      await camoRow.getByText("Masked as kworker/0:7 · UID 10123", { exact: true }).waitFor();
      const afterCamo = await page.evaluate(() => ({
        enabled: window.__kagamiFixture.config.enable_process_camo,
        rules: window.__kagamiFixture.evasion.camo_rules,
      }));
      assert.equal(afterCamo.enabled, true);
      assert.deepEqual(afterCamo.rules, [{ uid: 10123, orig_comm: "com.example.bro", masked_comm: "kworker/0:7" }]);

      await page.locator('[data-action="evasion-property-add"]').click();
      await page.locator('#editor input[name="name"]').fill("ro.debuggable");
      await page.locator('#editor input[name="value"]').fill("0");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "evasion property add 'ro.debuggable' '0' 0");
      await page.locator('.rule-row[data-key="evasion-property-ro.debuggable"]').getByText("ro.debuggable", { exact: true }).waitFor();

      await page.locator('[data-action="evasion-whiteout-add"]').click();
      await page.locator('#editor input[name="path"]').fill("/system/etc/hosts");
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "evasion whiteout add '/system/etc/hosts'");
      await page.locator('.rule-row[data-key="evasion-whiteout-/system/etc/hosts"]').waitFor();
      assert.equal(await page.evaluate(() => window.__kagamiFixture.config.enable_whiteout), true);
      assert.deepEqual(await page.evaluate(() => window.__kagamiFixture.evasion.whiteouts), ["/system/etc/hosts"]);

      await camoRow.locator('[data-action="evasion-camo-remove"]').click();
      await page.locator(selector("dialog-save")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });
      await waitForCommand(page, "evasion camo del 10123 'com.example.bro'");
      await page.waitForFunction(() => window.__kagamiFixture.evasion.camo_rules.length === 0);
      await rulesSection.getByText("Camouflage rules (0)", { exact: true }).waitFor();

      await page.locator('[data-action="evasion-camo-add"]').click();
      await page.locator('#editor select[name="package"]').selectOption({ label: 'com.example.music · UID 10142' });
      assert.equal(await page.locator('#editor input[name="uid"]').inputValue(), "10142");
      assert.equal(await page.locator('#editor input[name="orig_comm"]').inputValue(), "com.example.mus");
      await page.locator(selector("dialog-cancel")).click();
      await page.locator("#editor").waitFor({ state: "hidden" });

      await page.locator('[data-action="features-diagnose"]').click();
      await page.locator('[data-key="feature-check-managed_hide"]').getByText("kernel rule list readable; hide_rules=0 applied", { exact: true }).waitFor();
      await page.locator('[data-key="feature-check-kstat_spoof"]').getByText("configured kstat_rules=0; kernel list has no runtime kstat count", { exact: true }).waitFor();
    }, { query: "?tab=features" });

    await runCase(project, "empty-modules-wide", async (page) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await navigate(page, "modules");
      assert.equal(await page.locator(selector("module-detail")).count(), 0);
      assert.ok((await page.locator("#page-content").innerText()).trim().length > 0);
      await assertNoOverflow(page);
    }, { fixture: { empty: true } });
  }
  await Promise.all(active);
} finally {
  await Promise.allSettled(active);
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  const order = item => caseOrder.get(`${item.project}-${item.name}`);
  results.sort((a, b) => order(a) - order(b));
  await writeFile(path.join(output, "results.json"), JSON.stringify(results, null, 2) + "\n");
  for (const project of projects) await writeFile(path.join(output, `results-${project}.json`), JSON.stringify(results.filter((result) => result.project === project), null, 2) + "\n");
}

const failed = results.filter((result) => result.status !== "passed");
console.log(`${results.length - failed.length}/${results.length} browser scenarios passed; artifacts: ${output}`);
if (failed.length) process.exitCode = 1;
