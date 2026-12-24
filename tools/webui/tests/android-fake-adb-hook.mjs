/* SPDX-License-Identifier: Apache-2.0 */
// Preload hook that turns node into a fake adb for measure-android.mjs.
// measure-android.mjs runs with ADB=<node executable> and NODE_OPTIONS
// pointing at this file. Every spawned adb command starts node, this hook
// runs first, and it exits with the fake adb result instead of loading the
// adb command name as a script. The measure script itself is left untouched.
import path from "node:path";

const entry = process.argv[1] ? path.basename(process.argv[1]) : "";
if (entry !== "measure-android.mjs") {
  const { main } = await import("./android-fake-adb.mjs");
  const code = await main([entry, ...process.argv.slice(2)]);
  // Exit before node tries to load the adb command name as a script, but
  // wait for buffered stdout/stderr writes to drain first.
  const flush = stream => new Promise(resolve => stream.write("", resolve));
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
  process.exit(code);
}
