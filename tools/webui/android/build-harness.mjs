/* SPDX-License-Identifier: Apache-2.0 */
// Builds the Android WebView test APK with the current WebUI source, the
// deterministic browser fixture and android-runner.mjs inside its assets.
// Requires Android SDK platform/build-tools and a JDK; no Gradle or network.
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const cli = process.argv.slice(2);
const assetsOnly = cli.includes("--assets-only");
const option = (name, fallback = "") => {
  const index = cli.indexOf(name);
  return index >= 0 && cli[index + 1] ? cli[index + 1] : fallback;
};
const buildDir = path.resolve(here, option("--out", "build"));
const assetsDir = path.join(buildDir, "assets");
const webuiAssets = path.join(assetsDir, "webui");
const sdkOption = option("--sdk", process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "");
const exe = name => process.platform === "win32" ? `${name}.exe` : name;

async function latestDir(parent, prefix) {
  if (!existsSync(parent)) return null;
  const entries = (await readdir(parent, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.startsWith(prefix));
  const sorted = entries.map(entry => entry.name).sort((a, b) => {
    const na = Number((a.match(/\d+(?:\.\d+)*/) || ["0"])[0].replace(/\./g, ""));
    const nb = Number((b.match(/\d+(?:\.\d+)*/) || ["0"])[0].replace(/\./g, ""));
    return nb - na || b.localeCompare(a);
  });
  return sorted.length ? path.join(parent, sorted[0]) : null;
}

async function discoverSdk() {
  const candidates = [
    sdkOption,
    path.join(root, "build/android-sdk"),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Android/Sdk") : "",
    path.join(os.homedir(), "Android/Sdk"),
    "/opt/android-sdk",
    "/usr/lib/android-sdk",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const platform = await latestDir(path.join(candidate, "platforms"), "android-");
    const buildTools = await latestDir(path.join(candidate, "build-tools"), "");
    if (platform && buildTools && existsSync(path.join(platform, "android.jar"))) {
      return { sdk: candidate, platform, buildTools, androidJar: path.join(platform, "android.jar") };
    }
  }
  throw new Error(`Android SDK platform and build-tools were not found. Set ANDROID_HOME or pass --sdk. Checked: ${candidates.join(", ")}`);
}

async function prepareAssets() {
  await rm(webuiAssets, { recursive: true, force: true });
  await mkdir(path.join(webuiAssets, "tests"), { recursive: true });
  await cp(path.join(root, "webui"), webuiAssets, {
    recursive: true,
    filter: source => !/[\\/](node_modules|dist|preview\.sh)([\\/]|$)/.test(source),
  });
  await cp(path.join(root, "tools/webui/tests/browser.fixture.mjs"), path.join(webuiAssets, "tests/browser.fixture.mjs"));
  await cp(path.join(here, "android-runner.mjs"), path.join(webuiAssets, "android-runner.mjs"));
  const indexFile = path.join(webuiAssets, "index.html");
  const original = await readFile(indexFile, "utf8");
  const scriptTag = '<script type="module" src="./index.js"></script>';
  const bootstrap = `<script type="module">
import { installHostFixture } from "./tests/browser.fixture.mjs";
const parameters = new URLSearchParams(location.search);
const count = Math.max(1, Number.parseInt(parameters.get("modules") || "600", 10) || 600);
const modules = Array.from({ length: count }, (_, index) => ({
  id: "sample_" + index,
  name: (index % 2 ? "Effect " : "Driver ") + index,
  version: "1.0",
  description: "Sample fixture module",
  mode: "auto",
  strategy: "overlay",
  rules: [],
  runtime: { state: index % 3 ? "mounted" : "unmounted", backend: "overlay", reason: null, error: null },
}));
installHostFixture({ modules, language: "en", theme: "light", ciWelcomeSeen: true, acknowledged: true });
globalThis.__kagamiAndroidFixture = { modules: count, parameters: Object.fromEntries(parameters) };
await import("./index.js");
const { runAndroidPerf } = await import("./android-runner.mjs");
await runAndroidPerf({ modules: count });
</script>`;
  if (!original.includes(scriptTag)) throw new Error("webui/index.html does not contain the expected module script tag");
  await writeFile(indexFile, original.replace(scriptTag, bootstrap), "utf8");
  const files = await walk(webuiAssets);
  console.log(`Prepared ${files.length} WebUI asset files in ${path.relative(root, webuiAssets)}`);
}

async function walk(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await walk(full));
    else result.push(full);
  }
  return result;
}

function quoteCmd(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function run(command, args, options = {}) {
  const spawnOptions = { stdio: "pipe", encoding: "utf8", ...options, maxBuffer: 32 * 1024 * 1024 };
  let result;
  if (process.platform === "win32" && /\.(?:bat|cmd)$/i.test(command)) {
    const line = `"${command}" ${args.map(quoteCmd).join(" ")}`;
    result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], spawnOptions);
  } else {
    result = spawnSync(command, args, spawnOptions);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} failed (${result.status}):\n${result.stdout || ""}\n${result.stderr || ""}`);
  }
  return result;
}

function toolPath(directory, name) {
  if (process.platform === "win32") {
    for (const suffix of [".exe", ".bat", ".cmd", ""]) {
      const candidate = path.join(directory, name + suffix);
      if (existsSync(candidate)) return candidate;
    }
    return path.join(directory, name + ".bat");
  }
  return path.join(directory, name);
}

async function findTool(sdk, name) {
  const fromPath = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", exe(name)) : "";
  if (fromPath && existsSync(fromPath)) return fromPath;
  return exe(name);
}

async function buildApk() {
  const { sdk, platform, buildTools, androidJar } = await discoverSdk();
  const javaSourceDir = path.join(here, "src");
  const classesDir = path.join(buildDir, "classes");
  const dexDir = path.join(buildDir, "dex");
  await rm(classesDir, { recursive: true, force: true });
  await rm(dexDir, { recursive: true, force: true });
  await mkdir(classesDir, { recursive: true });
  await mkdir(dexDir, { recursive: true });
  const sources = (await walk(javaSourceDir)).filter(file => file.endsWith(".java"));
  const javac = await findTool(sdk, "javac");
  const keytool = await findTool(sdk, "keytool");
  const jar = await findTool(sdk, "jar");
  const java = await findTool(sdk, "java");
  const aapt2 = toolPath(buildTools, "aapt2");
  const zipalign = toolPath(buildTools, "zipalign");
  const d8Jar = path.join(buildTools, "lib", "d8.jar");
  const apksignerJar = path.join(buildTools, "lib", "apksigner.jar");

  run(javac, ["-encoding", "UTF-8", "-source", "11", "-target", "11", "-Xlint:-options", "-classpath", androidJar, "-d", classesDir, ...sources]);
  const classFiles = (await walk(classesDir)).filter(file => file.endsWith(".class"));
  run(java, ["-Xmx1024M", "-cp", d8Jar, "com.android.tools.r8.D8", "--lib", androidJar, "--min-api", "26", "--output", dexDir, ...classFiles]);

  const unsignedApk = path.join(buildDir, "harness-unsigned.apk");
  const alignedApk = path.join(buildDir, "harness-aligned.apk");
  const finalApk = path.join(buildDir, "kagami-webview-perf.apk");
  const keystore = path.join(buildDir, "debug.keystore");
  await rm(finalApk, { force: true });
  await rm(alignedApk, { force: true });
  run(aapt2, ["link", "-o", unsignedApk, "-I", androidJar, "--manifest", path.join(here, "AndroidManifest.xml")]);
  // aapt2 -A writes backslash asset paths on Windows, which Android cannot open.
  run(jar, ["ufM", unsignedApk, "-C", buildDir, "assets"]);
  run(jar, ["uf", unsignedApk, "-C", dexDir, "classes.dex"]);
  run(zipalign, ["-f", "4", unsignedApk, alignedApk]);
  await rm(unsignedApk, { force: true });
  if (!existsSync(keystore)) {
    run(keytool, ["-genkeypair", "-keystore", keystore, "-storepass", "android", "-keypass", "android",
      "-alias", "androiddebugkey", "-dname", "CN=Android Debug,O=Android,C=US", "-keyalg", "RSA", "-keysize", "2048",
      "-validity", "10000", "-noprompt"]);
  }
  run(java, ["-jar", apksignerJar, "sign", "--ks", keystore, "--ks-pass", "pass:android", "--key-pass", "pass:android", "--out", finalApk, alignedApk]);
  run(java, ["-jar", apksignerJar, "verify", "--print-certs", finalApk]);
  const info = await stat(finalApk);
  console.log(`Built ${path.relative(root, finalApk)} (${(info.size / 1024).toFixed(1)} KiB)`);
  console.log(`SDK: ${sdk}`);
  console.log(`Platform: ${path.basename(platform)}`);
  console.log(`Build tools: ${path.basename(buildTools)}`);
}

await prepareAssets();
if (!assetsOnly) await buildApk();
