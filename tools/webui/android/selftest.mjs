/* SPDX-License-Identifier: Apache-2.0 */
// Browser-side sanity check for the Android harness page and runner. It does
// not measure Android RSS or real WebView jank; it verifies that the generated
// Android assets load, mount 600 rows, search, restore and finish with a result.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createTrialLog, parseHarnessResult } from "./trial-data.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const assetsRoot = path.join(here, "build/assets/webui");
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const filename = path.resolve(assetsRoot, decodeURIComponent(url.pathname).replace(/^\//, "") || "index.html");
    if (!filename.startsWith(assetsRoot + path.sep)) throw new Error();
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
const executablePath = process.env.KAGAMI_BROWSER_EXECUTABLE_PATH;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // Mirror MainActivity.PerfBridge, including chunk boundaries and event order.
  await page.addInitScript(() => {
    const lines = globalThis.trialLines = [];
    globalThis.AndroidPerf = {
      event(name, detail) { lines.push("EVENT " + name + " " + detail); },
      logLine(text) {
        const count = Math.ceil(text.length / 2500);
        for (let i = 0; i < count; i++) {
          lines.push("CHUNK " + (i + 1) + "/" + count + " " + text.slice(i * 2500, (i + 1) * 2500));
        }
      },
    };
  });
  await page.goto(`${origin}/index.html?modules=600&pressureWaitMs=100`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__kagamiAndroidPerfResult, null, { timeout: 120000 });
  const result = await page.evaluate(() => globalThis.__kagamiAndroidPerfResult);
  const log = createTrialLog("TRIAL_test");
  log.handleLine("TRIAL_test");
  for (const line of await page.evaluate(() => globalThis.trialLines)) log.handleLine(line);
  assert.equal(log.state.error, null);
  assert.equal(log.state.events.at(-1)?.name, "complete");
  assert.deepEqual(parseHarnessResult(log.state.resultText), result);
  assert.equal(errors.length, 0, `page errors: ${errors.join("; ")}`);
  assert.equal(result.error, null, `harness error: ${result.error}`);
  assert.equal(result.moduleCount, 600);
  assert.equal(result.culling.top.moduleRows, 600);
  assert.equal(result.culling.top.cullingModuleRows, 600);
  assert.equal(result.culling.top.skippedModuleRows > 400, true);
  assert.equal(result.search.queries, 16);
  assert.equal(result.search.rowsAfterRestore, 600);
  assert.equal(result.tabSwitch.samples.length, 18);
  assert.equal(result.frameStats.overall.frames > 0, true);
  console.log(JSON.stringify({
    note: "headless browser harness check, not Android RSS or frame jank",
    moduleListReadyMs: result.moduleListReadyMs,
    scrollP95Ms: result.scroll.p95Ms,
    searchMs: result.search.totalMs,
    searchRestoreMs: result.search.restoreMs,
    tabReturnReadyMs: result.tabSwitch.returnReadyMedianMs,
    frames: result.frameStats.overall.frames,
    frameP95Ms: result.frameStats.overall.p95Ms,
    skippedAtTop: result.culling.top.skippedModuleRows,
  }, null, 2));
} finally {
  await browser.close();
  server.close();
}
