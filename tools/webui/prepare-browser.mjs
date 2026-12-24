/* SPDX-License-Identifier: Apache-2.0 */
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

// Use the pinned CLI and Playwright's versioned, persistent runner cache.
// These workflows only launch headless Chromium, never the full desktop build.
const install = (...args) => execFileSync("playwright-core", args, { stdio: "inherit" });
const executablePath = process.env.KAGAMI_BROWSER_EXECUTABLE_PATH;
if (!executablePath) install("install", "--only-shell", "chromium");

async function probe() {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage();
    await page.setContent("<p>Ready</p>");
    console.log("Chromium " + browser.version() + " is ready");
  } finally {
    await browser.close();
  }
}

try {
  await probe();
} catch (error) {
  // Never run a package manager for unrelated failures such as timeouts,
  // bad paths or sandbox errors. A failed repair must fail the job.
  if (!/missing dependencies|error while loading shared libraries|cannot open shared object file/i.test(error.message)) throw error;
  console.log("Missing Chromium system libraries. Installing Playwright dependencies.");
  install("install-deps", "chromium");
  await probe();
}
