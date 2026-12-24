/* SPDX-License-Identifier: Apache-2.0 */
// Builds the standalone Kagami WebUI viewer APK. The viewer reads the installed
// module's webroot through su at launch, so it does not package WebUI assets.
// Requires Android SDK platform/build-tools and a JDK; no Gradle or network.
import { spawnSync } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const cli = process.argv.slice(2);
const option = (name, fallback = "") => {
  const index = cli.indexOf(name);
  return index >= 0 && cli[index + 1] ? cli[index + 1] : fallback;
};
const buildDir = path.resolve(here, option("--out", "build"));
const viewerDir = path.join(buildDir, "viewer");
const sourceDir = path.join(here, "viewer");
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
  const classesDir = path.join(viewerDir, "classes");
  const dexDir = path.join(viewerDir, "dex");
  await rm(classesDir, { recursive: true, force: true });
  await rm(dexDir, { recursive: true, force: true });
  await mkdir(classesDir, { recursive: true });
  await mkdir(dexDir, { recursive: true });
  const sources = (await walk(path.join(sourceDir, "src"))).filter(file => file.endsWith(".java"));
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

  const unsignedApk = path.join(viewerDir, "viewer-unsigned.apk");
  const alignedApk = path.join(viewerDir, "viewer-aligned.apk");
  const compiledRes = path.join(viewerDir, "viewer-res.zip");
  const finalApk = path.join(buildDir, "kagami-webui-viewer.apk");
  const keystore = path.join(buildDir, "debug.keystore");
  const resDir = path.join(sourceDir, "res");
  await rm(finalApk, { force: true });
  await rm(alignedApk, { force: true });
  await rm(compiledRes, { force: true });
  const linkArgs = ["link", "-o", unsignedApk, "-I", androidJar, "--manifest", path.join(sourceDir, "AndroidManifest.xml")];
  if (existsSync(resDir)) {
    run(aapt2, ["compile", "--dir", resDir, "-o", compiledRes]);
    linkArgs.push(compiledRes);
  }
  run(aapt2, linkArgs);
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

await buildApk();
