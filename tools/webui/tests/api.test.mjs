import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { GENERAL_BUILD_PROPERTIES, isDetectorPackage } from "../../../webui/presets.js";
import { updatePolicyUid, validatePolicyUid } from "../../../webui/policy.js";

const apiUrl = new URL("../../../webui/api.js", import.meta.url);
const bridgeUrl = new URL("../../../webui/assets/kernelsu.js", import.meta.url);
let importCounter = 0;

afterEach(() => {
  delete globalThis.ksu;
  delete globalThis.location;
});

// Parse the POSIX quoting used by the actual bridge commands. In particular,
// adjacent quoted/unquoted segments must remain one argument for apostrophes.
function shellWords(command) {
  const words = [];
  let word = "", quote = "", started = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
      started = true;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\") {
      word += command[++i];
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  assert.equal(quote, "", "balanced shell quoting");
  if (started) words.push(word);
  return words;
}

function fixture() {
  const data = {
    config: { moduledir: "/data/adb/modules", debug: false, enable_hidexattr: true, custom: { keep: 1 } },
    modes: { visible: "auto", disabled: "magic" },
    bypasses: {}, hideBypasses: {}, applied: true,
    rules: { visible: [{ path: "/system/etc/old", mode: "overlay" }], disabled: [{ path: "/system/hidden", mode: "none" }] },
    saved: ["/system/saved"],
    evasion: { camo_rules: [{ uid: 0, orig_comm: "kagamid" }], property_rules: [], whiteouts: [] },
    active: [
      { type: "KASUMI", args: "Protocol: 17" },
      { type: "KASUMI", args: "Enabled: 1" },
      { type: "HIDE", path: "/system/active" },
      { type: "STEALTH", args: "enabled" },
    ],
    runtime: { state: "mounted", backend: "kasumi", reason: null, error: null },
    system: { kernel: "6.1-test", selinux: "Enforcing", kasumi_available: true, kasumi_status: 0, backends: [], mountStats: { total_mounts: 2, overlayfs_mounts: 1 } },
    recovery: { boot_attempts: 0, max_attempts: 3, mounting_disabled: false },
    lkm: { loaded: true, builtin: false, autoload: false, kmi_override: "", detected_kmi: "android14-6.1", asset: "/asset.ko", last_error: "", unload: { attempted: true, quiesce_supported: true, busy_mask: 4 } },
    commands: [],
    failures: new Map(),
  };
  data.run = (command) => {
    data.commands.push(command);
    if (command.includes("for p in /proc/[0-9]*"))
      return { stdout: data.processes ?? "1337 0 kagamid\n4242 10123 com.example.bro\n" };
    if (command.includes("pm list packages -U"))
      return { stdout: data.packages ?? "package:com.example.browser uid:10123\npackage:com.example.music uid:10142\n" };
    const args = shellWords(command);
    const action = args[0].endsWith("/kagamid") ? args.slice(1, 3).join(" ") : args[0];
    if (data.failures.has(action)) return data.failures.get(action);
    let value;
    switch (action) {
      case "config show": value = data.config; break;
      case "config merge-json": Object.assign(data.config, JSON.parse(args[3])); return { stdout: "" };
      case "config apply": return { stdout: "{}" };
      case "kasumi disable": return { stdout: "" };
      case "api meta": value = { module_id: "kagami_mount_lab", version: "v9.9-test", log_file: "/actual.log" }; break;
      case "api system": value = data.system; break;
      case "api feature-diagnostics": value = { available: true, installed_mask: 0x1e5, enabled_mask: 0x1e5, features: [
        { id: "safe_rule_retire", supported: true, configured: true, enabled: true, status: "ok", evidence: "active" },
        { id: "statfs_spoof", supported: true, configured: false, enabled: false, status: "disabled", evidence: "switched off in config" },
      ] }; break;
      case "api lkm": value = data.lkm; break;
      case "recovery status": value = data.recovery; break;
      case "recovery reset": data.recovery.boot_attempts = 0; data.recovery.mounting_disabled = false; value = { ok: true, action: "reset" }; break;
      case "api storage": value = { size: "2G", used: "1G", avail: "1G", percent: 50, mode: "tmpfs" }; break;
      case "kasumi version": value = { protocol_mismatch: false, active_modules: ["visible"] }; break;
      case "module list": value = { modules: data.modules || (data.includeDisabled ? ["visible", "disabled"] : ["visible"]).map(id => ({ id, mode: data.modes[id], bypass: data.bypasses[id] === true, strategy: "kasumi", runtime: data.runtime, rules: data.rules[id] })) }; break;
      case "module set-bypass": data.bypasses[args[3]] = args[4] === "on"; return { stdout: "" };
      case "module apply": value = { applied: data.applied }; break;
      case "module set-mode": data.modes[args[3]] = args[4]; return { stdout: "" };
      case "module set-mode-if":
        if (data.modes[args[3]] !== args[5]) return { errno: 1, stderr: "Module mode changed" };
        data.modes[args[3]] = args[4];
        return { stdout: "" };
      case "module add-rule": {
        const rules = data.rules[args[3]] ||= [];
        const existing = rules.find((rule) => rule.path === args[4]);
        if (existing) Object.assign(existing, { mode: args[5], bypass: args.includes("--bypass") });
        else rules.push({ path: args[4], mode: args[5], bypass: args.includes("--bypass") });
        return { stdout: "" };
      }
      case "module remove-rule": data.rules[args[3]] = (data.rules[args[3]] || []).filter((rule) => rule.path !== args[4]); return { stdout: "" };
      case "module check-conflicts": value = [{ file: "/system/etc/a", modules: ["visible", "disabled"] }]; break;
      case "api policy-check": value = { ok: true, errno: 0, err: 0, api_version: 1, uid: Number(args[3]),
        owner: "auto", effective_owner: "kernelsu", scope: "spoof", flags: { bitmask: 1 },
        enabled: true, in_allow: true, in_deny: false, provider_live: true, provider_result: 1 }; break;
      case "api policy": {
        const policy = data.config.policy || {};
        const allow = policy.allow_uids || [];
        const deny = policy.deny_uids || [];
        value = {
          ok: true, enabled: true, owner: policy.owner || "auto",
          effective_owner: policy.owner === "auto" || !policy.owner ? "kernelsu" : policy.owner,
          flags: { bitmask: (allow.length ? 1 : 0) | (deny.length ? 2 : 0) | (policy.include_isolated_uids ? 4 : 0),
            use_allow_uids: allow.length > 0, use_deny_uids: deny.length > 0,
            include_isolated_uids: policy.include_isolated_uids === true },
          detected_roots: { bitmask: 0, names: [] }, allow_count: allow.length, deny_count: deny.length,
          max_uid_count: 1024, allow_uids: allow, deny_uids: deny,
        };
        break;
      }
      case "hide suggest": value = data.hideSuggestions ?? ["/system/bin/daemonsu", "/system/framework/XposedBridge.jar"]; break;
      case "hide list": value = args.includes("--details") ? data.saved.map(path => ({ path, bypass: data.hideBypasses[path] === true })) : data.saved; break;
      case "hide add": if (!data.saved.includes(args[3])) data.saved.push(args[3]); data.hideBypasses[args[3]] = args.includes("--bypass"); return { stdout: "" };
      case "hide remove": data.saved = data.saved.filter((path) => path !== args[3]); return { stdout: "" };
      case "evasion show": value = data.evasion; break;
      case "evasion camo":
        if (args[3] === "add") {
          const rule = { uid: Number(args[4]), orig_comm: args[5], masked_comm: args[6] };
          const index = data.evasion.camo_rules.findIndex((item) => Number(item.uid) === rule.uid && item.orig_comm === rule.orig_comm);
          if (index === -1) data.evasion.camo_rules.push(rule);
          else data.evasion.camo_rules[index] = rule;
        } else {
          data.evasion.camo_rules = data.evasion.camo_rules.filter((item) =>
            !(Number(item.uid) === Number(args[4]) && item.orig_comm === args[5]));
        }
        return { stdout: "" };
      case "evasion property":
        if (args[3] === "preset") {
          for (const item of GENERAL_BUILD_PROPERTIES) {
            const index = data.evasion.property_rules.findIndex((entry) => entry.name === item.name);
            if (index === -1) data.evasion.property_rules.push({ ...item });
            else data.evasion.property_rules[index] = { ...item };
          }
          return { stdout: "" };
        }
        if (args[3] === "add") {
          const rule = { name: args[4], value: args[5] ?? "", flags: Number(args[6] || 0) };
          const index = data.evasion.property_rules.findIndex((item) => item.name === rule.name);
          if (index === -1) data.evasion.property_rules.push(rule);
          else data.evasion.property_rules[index] = rule;
        } else {
          data.evasion.property_rules = data.evasion.property_rules.filter((item) => item.name !== args[4]);
        }
        return { stdout: "" };
      case "evasion whiteout":
        if (args[3] === "add") {
          if (!data.evasion.whiteouts.includes(args[4])) data.evasion.whiteouts.push(args[4]);
        } else {
          data.evasion.whiteouts = data.evasion.whiteouts.filter((path) => path !== args[4]);
        }
        return { stdout: "" };
      case "kasumi list": value = data.active; break;
      case "config sync-partitions": return { stdout: args.includes("--json")
        ? JSON.stringify({ partitions: ["vendor_dlkm"], invalid: ["zygisk", "lkm"] })
        : "Added partition: vendor_dlkm\n" };
      case "tail": return { stdout: "a\nb\n" };
      case "dmesg": return { stdout: "other kernel line\nKasumi first\nKAGAMIFS second\n" };
      default: throw new Error(`Unexpected command: ${command}`);
    }
    return { stdout: JSON.stringify(value) };
  };
  return data;
}

async function loadApi(handler, search = "") {
  globalThis.location = { search };
  if (handler) {
    globalThis.ksu = { exec(command, options, callback) {
      assert.deepEqual(JSON.parse(options), {});
      Promise.resolve().then(() => handler(command)).then((result) => {
        globalThis[callback]?.(result.errno ?? 0, result.stdout ?? "", result.stderr ?? "");
      }, (error) => globalThis[callback]?.(1, "", error.message));
    } };
  } else delete globalThis.ksu;
  return import(`${apiUrl.href}?case=${++importCounter}`);
}

test("configuration reads migrate legacy features without replacing unrelated saved keys", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  const config = await api.loadConfig();
  assert.equal(config.enable_mount_hide, true);
  assert.equal(config.enable_maps_spoof, true);
  assert.equal(config.kasumi_feature_config_version, 3);
  assert.equal(config.enable_hidexattr, undefined);
  assert.deepEqual(config.custom, { keep: 1 });
  assert.equal(config.__lkmAutoloadPresent, false);
  await api.saveConfig({ debug: true, lkm_autoload: true, kasumi_available: false });
  const merge = data.commands.find((command) => command.includes("config merge-json"));
  assert.deepEqual(JSON.parse(shellWords(merge)[3]), { debug: true });
  assert.deepEqual(data.config.custom, { keep: 1 });
});

test("feature diagnostics validate per-feature runtime rows", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  const diagnostics = await api.featureDiagnostics();
  assert.equal(diagnostics.available, true);
  assert.equal(diagnostics.features.length, 2);
  assert.deepEqual(diagnostics.features[0], { id: "safe_rule_retire", supported: true,
    configured: true, enabled: true, status: "ok", evidence: "active" });
  data.failures.set("api feature-diagnostics", { stdout: "{\"features\":[{\"id\":\"x\"}]}" });
  await assert.rejects(api.featureDiagnostics(), /Invalid feature diagnostics response/);
});

test("configuration persistence and runtime apply failure remain distinct", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  data.failures.set("config apply", { errno: 1, stderr: "kernel rejected apply" });
  await assert.rejects(api.saveConfig({ enable_mount_hide: true }), (error) => error.configPersisted === true && /kernel rejected/.test(error.message));
  assert.equal(data.config.enable_mount_hide, true);
  assert.equal(data.config.kasumi_feature_config_version, 3);
  assert.match(data.commands.at(-1), /kasumi disable$/);
  data.failures.set("config merge-json", { errno: 1, stderr: "read-only filesystem" });
  await assert.rejects(api.saveConfig({ debug: true }), (error) => !error.configPersisted && /read-only/.test(error.message));
});

test("invalid runtime read after a successful save reports persisted state", async () => {
  const data = fixture();
  data.failures.set("api system", { stdout: "{}" });
  const { api } = await loadApi(data.run);
  await assert.rejects(api.saveConfig({ debug: true }), (error) => error.configPersisted === true);
});

test("read failures and malformed data never become default configuration, empty lists, or unloaded status", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  for (const [action, method] of [["config show", "loadConfig"], ["module list", "scanModules"], ["module check-conflicts", "checkConflicts"], ["api lkm", "getLkmStatus"], ["hide list", "getUserHideRules"], ["api system", "getSystemInfo"]]) {
    data.failures.set(action, { errno: 13, stderr: "permission denied" });
    await assert.rejects(api[method](), /permission denied/, method);
    data.failures.set(action, { stdout: "not-json" });
    await assert.rejects(api[method](), /invalid/i, method);
    data.failures.delete(action);
  }
  data.failures.set("module list", { stdout: "{}" });
  await assert.rejects(api.scanModules(), /invalid/i);
});

test("conflict preview accepts existing rows and rejects malformed descendant groups", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.checkConflicts(), [{ file: "/system/etc/a", modules: ["visible", "disabled"] }]);
  const row = { file: "/system/etc/a", modules: ["alpha"] };
  const child = { file: "/system/etc/a/test", modules: ["beta"] };
  const set = descendants => data.failures.set("module check-conflicts", {
    stdout: JSON.stringify([{ ...row, descendants }]),
  });
  set([child]);
  assert.deepEqual(await api.checkConflicts(), [{ ...row, descendants: [child] }]);
  for (const invalid of [null, [], [null], [{ ...child, file: "/system/etc/alias/test" }],
                         [{ ...child, modules: [4] }]]) {
    set(invalid);
    await assert.rejects(api.checkConflicts(), /Invalid conflict response/);
  }
});

test("incremental module commands retain invisible modules and preserve quoted path arguments", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  const path = "/system/etc/a'b $(touch /bad); `other`";
  assert.equal((await api.scanModules()).length, 1);
  await api.setModuleMode("visible", "magic");
  await api.addModuleRule("visible", path, "hide");
  await api.addModuleRule("visible", path, "none");
  assert.equal(data.rules.visible.filter((rule) => rule.path === path).length, 1);
  assert.equal(data.rules.visible.at(-1).mode, "none");
  await api.removeModuleRule("visible", path);
  assert.deepEqual(data.rules.disabled, [{ path: "/system/hidden", mode: "none" }]);
  assert.equal(data.modes.disabled, "magic");
  assert.ok(data.commands.every((command) => !command.includes(" > ")));
  const add = shellWords(data.commands.find((command) => command.includes("module add-rule")));
  assert.equal(add.length, 6);
  assert.equal(add[4], path);
});

test("module runtime retains every backend and state independently of configured mode", async () => {
  const data = fixture();
  data.modules = ["overlay", "magic", "kasumi"].flatMap((backend) => ["mounted", "unmounted", "partial"].map((state) => ({
    id: `${backend}_${state}`, mode: "none", strategy: "none", runtime: { state, backend, reason: null, error: null },
  })));
  data.modules.push({ id: "disabled", mode: "kasumi", runtime: { state: "unmounted", backend: "none", reason: "disabled", error: null } });
  const { api } = await loadApi(data.run);
  const modules = await api.scanModules();
  assert.deepEqual(modules.map((item) => item.runtime), data.modules.map((item) => item.runtime));
  assert.equal(modules.at(-1).id, "disabled");
  assert.deepEqual(shellWords(data.commands.at(-1)).slice(1), ["module", "list", "--include-inactive"]);
  data.modules = undefined;
  await api.setModuleMode("visible", "magic");
  const changed = (await api.scanModules())[0];
  assert.equal(changed.mode, "magic");
  assert.deepEqual(changed.runtime, data.runtime, "A saved next-boot mode cannot replace current runtime evidence");
});

test("legacy module metadata and failed runtime reads cannot imply a mounted module", async () => {
  const data = fixture();
  const readError = { code: "READ_FAILED", message: "Cannot read mountinfo" };
  data.modules = [
    { id: "visible", mode: "kasumi", strategy: "kasumi" },
    { id: "missing", mode: "magic", runtime: { state: "unknown", backend: null, reason: "missing_snapshot", error: null } },
    { id: "failed", mode: "overlay", runtime: { state: "mounted", backend: "overlay", reason: null, error: readError } },
  ];
  const { api } = await loadApi(data.run);
  const [legacy, missing, failed] = await api.scanModules();
  assert.deepEqual(legacy.runtime, { state: "unknown", backend: null, reason: null, error: null });
  assert.equal(missing.runtime.state, "unknown");
  assert.equal(missing.runtime.error, null);
  assert.equal(failed.runtime.state, "unknown");
  assert.deepEqual(failed.runtime.error, readError);
  assert.equal(data.commands.some((command) => command.includes("kasumi version")), false, "Kasumi membership is not module runtime evidence");
  for (const runtime of [false, [], { state: "mounted", backend: "auto" }, { state: "yes", backend: "overlay" }, { state: "unknown", error: "bad" }]) {
    data.modules = [{ id: "invalid", runtime }];
    await assert.rejects(api.scanModules(), /invalid/i);
  }
});

test("native payload classification cannot manufacture mount evidence", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  const native = { state: "mounted", backend: "native", reason: "managed_by_root_provider" };
  data.modules = [
    { id: "native", native_only: true, mode: "overlay", runtime: native },
    { id: "disabled", native_only: true, mode: "none" },
    { id: "legacy", strategy: "native" },
    { id: "mixed", native_only: false, runtime: native },
    { id: "empty", runtime: { state: "partial", backend: "none" } },
    { id: "no_backend", runtime: { state: "mounted" } },
    { id: "transition", native_only: true, runtime: { state: "mounted", backend: "overlay" } },
  ];
  const modules = await api.scanModules();
  assert.deepEqual(modules.map(item => item.nativeOnly), [true, true, true, false, false, false, true]);
  assert.deepEqual(modules.map(item => item.runtime.state), [...Array(6).fill("unknown"), "mounted"]);
  assert.equal(modules[0].mode, "overlay");
  assert.equal(modules[0].runtime.reason, "managed_by_root_provider");
  data.modules = [{ id: "bad_type", native_only: "true" }];
  await assert.rejects(api.scanModules(), /invalid module payload classification/i);
});

test("module edits serialize across modules and a failure does not poison later edits", async () => {
  const data = fixture();
  data.includeDisabled = true;
  let running = 0, maxRunning = 0;
  const { api } = await loadApi(async (command) => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    return data.run(command);
  });
  data.failures.set("module set-mode", { errno: 1, stderr: "save failed" });
  const first = api.setModuleMode("visible", "magic");
  const second = api.addModuleRule("disabled", "/system/new", "none");
  await assert.rejects(first, /save failed/);
  await second;
  assert.equal(maxRunning, 1);
  assert.equal(data.rules.disabled.at(-1).path, "/system/new");
});

test("invalid module identifiers and rule input never reach the root bridge", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  await assert.rejects(api.setModuleMode("../escape", "magic"), /Invalid/);
  await assert.rejects(api.addModuleRule("visible", "relative", "hide"), /absolute/);
  await assert.rejects(api.addModuleRule("visible", "/system/file\nother", "hide"), /line breaks/);
  await assert.rejects(api.addModuleRule("visible", "/system/file", "auto"), /Invalid/);
  assert.equal(data.commands.length, 0);
});

test("saved hide rules and observed active rules remain separate", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.addUserHideRule("/system/pending"), { persisted: true });
  assert.ok((await api.loadUserHideRules()).includes("/system/pending"));
  const active = await api.loadAllRules();
  assert.equal(active.length, 1);
  assert.equal(active[0].path, "/system/active");
  assert.equal(active[0].active, true);
  assert.equal(active[0].isUserDefined, false);
  data.system.kasumi_available = false;
  await assert.rejects(api.getAllRules(), /unavailable/);
  assert.ok((await api.getUserHideRules()).includes("/system/pending"));
});

test("native rule responses separate path rules from protocol and feature metadata", async () => {
  const data = fixture();
  data.active.push(
    { type: "ADD", target: "/system/etc/config", source: "/custom/modules/example/system/etc/config" },
    { type: "MERGE", target: "/system/fonts", source: "/custom/modules/example/system/fonts" },
    { type: "HIDE", path: "/system/saved" },
    { type: "INJECT", args: "/custom/modules/example" },
    { type: "MOUNT_HIDE", args: "enabled mode=normal" },
    { type: "MAPS_SPOOF", args: "enabled" },
    { type: "STATFS_SPOOF", args: "enabled" },
    { type: "SELINUX_FIX", args: "enabled" },
    { type: "HIDE_XATTR_SB", args: "000000001234abcd" },
  );
  const { api } = await loadApi(data.run);
  const active = await api.getAllRules();
  assert.deepEqual(active.map(({ type, path, isUserDefined }) => ({ type, path, isUserDefined })), [
    { type: "HIDE", path: "/system/active", isUserDefined: false },
    { type: "ADD", path: "/system/etc/config", isUserDefined: false },
    { type: "MERGE", path: "/system/fonts", isUserDefined: false },
    { type: "HIDE", path: "/system/saved", isUserDefined: true },
  ]);
  assert.ok(active.every((rule) => rule.active));
  assert.equal(active[1].source, "/custom/modules/example/system/etc/config");
  data.active = data.active.filter(({ type }) => !["HIDE", "ADD", "MERGE"].includes(type));
  assert.deepEqual(await api.getAllRules(), [], "Metadata alone is a successful empty rule list");
});

test("disabled Kasumi rules are not active and headerless responses remain compatible", async () => {
  const data = fixture();
  data.active[1].args = "Enabled: 0";
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.getAllRules(), [], "Disabled kernels may retain their rule table");
  data.active = [{ type: "HIDE", path: "/system/active" }];
  assert.equal((await api.getAllRules())[0].active, true);
});

test("malformed path rules remain read failures instead of successful empty results", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  for (const rule of [
    { type: "HIDE" },
    { type: "HIDE", path: "relative" },
    { type: "ADD", target: "/system/file" },
    { type: "MERGE", target: 42, source: "/custom/modules/example" },
    { path: "/system/file" },
    null,
  ]) {
    data.active = [{ type: "KASUMI", args: "Protocol: 17" }, rule];
    await assert.rejects(api.getAllRules(), /invalid/i);
  }
});

test("LKM native fields and installed metadata are retained", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.getLkmStatus(), { ...data.lkm, valid: true, available: null, nomount: null });
  assert.equal((await api.getMeta()).version, "v9.9-test");
  data.lkm = { builtin: true, available: true, external_management: false };
  const builtin = await api.getLkmStatus();
  assert.equal(builtin.external_management, false);
  assert.equal(builtin.loaded, null);
  const system = await api.getSystemInfo();
  assert.equal(system.kernel, "6.1-test");
  assert.equal(system.selinux, "Enforcing");
});

test("log and partition failures propagate while successful empty results stay empty", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.equal(await api.readLogs("kernel", 1), "KAGAMIFS second");
  for (const [action, read] of [["dmesg", () => api.readLogs("kernel")], ["tail", () => api.readLogs("system")], ["config sync-partitions", () => api.scanPartitionsFromModules()]]) {
    data.failures.set(action, { errno: 1, stderr: "read failed" });
    await assert.rejects(read(), /read failed/);
    data.failures.set(action, { stdout: "" });
    assert.deepEqual(await read(), action === "config sync-partitions" ? [] : "");
  }
  await assert.rejects(api.readLogs("system", "1; id"), /Invalid/);
});

test("partition cleanup requires a complete validated scan response", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.getPartitionScan(), { partitions: ["vendor_dlkm"], invalid: ["zygisk", "lkm"] });
  for (const response of [{}, { partitions: [], invalid: null }, { partitions: ["../data"], invalid: [] }, { partitions: [], invalid: [7] }]) {
    data.failures.set("config sync-partitions", { stdout: JSON.stringify(response) });
    await assert.rejects(api.getPartitionScan(), /invalid/i);
  }
  data.failures.set("config sync-partitions", { stdout: JSON.stringify({ partitions: [], invalid: [] }) });
  assert.deepEqual(await api.getPartitionScan(), { partitions: [], invalid: [] });
  data.failures.set("config sync-partitions", { errno: 1, stderr: "mount table unreadable" });
  await assert.rejects(api.getPartitionScan(), /mount table unreadable/);
});

test("bridge failure, invalid status and timeouts reject and clean up callbacks", async () => {
  const { exec } = await import(bridgeUrl.href);
  delete globalThis.ksu;
  await assert.rejects(exec("command"), /unavailable/);
  let callbackName;
  for (const status of ["bad", "", null, undefined]) {
    globalThis.ksu = { exec(_command, _options, callback) { callbackName = callback; globalThis[callback](status, "", ""); } };
    await assert.rejects(exec("command"), /invalid exit status/);
    assert.equal(globalThis[callbackName], undefined);
  }
  globalThis.ksu = { exec(_command, _options, callback) { callbackName = callback; } };
  await assert.rejects(exec("command", {}, 5), (error) => error.code === "BRIDGE_TIMEOUT" && error.outcomeUnknown === true);
  assert.equal(globalThis[callbackName], undefined);
});

// KernelSU's three-argument exec still runs Shell.Job.exec synchronously.
// Only spawn enqueues the job before returning to the WebView's JS thread.
test("bridge uses asynchronous spawn and preserves command, lines and exit status", async () => {
  const { exec } = await import(bridgeUrl.href);
  let callback;
  globalThis.ksu = {
    exec() { throw new Error("synchronous exec must not run"); },
    spawn(command, args, options, reference) {
      assert.equal(command, "printf '%s' 'a; b' && false");
      assert.deepEqual(JSON.parse(args), []);
      assert.deepEqual(JSON.parse(options), { cwd: "/data/local/tmp" });
      callback = () => Function(`return ${reference}`)();
    },
  };
  const pending = exec("printf '%s' 'a; b' && false", { cwd: "/data/local/tmp" });
  assert.equal(typeof callback, "function");
  callback().stdout.emit("data", "line one");
  callback().stdout.emit("data", "");
  callback().stdout.emit("data", "line three");
  callback().stderr.emit("data", "failure");
  callback().emit("exit", 7);
  assert.deepEqual(await pending, { errno: 7, stdout: "line one\n\nline three", stderr: "failure" });
  // Official hosts emit error after a nonzero exit, in a later JS dispatch.
  assert.doesNotThrow(() => callback().emit("error", { exitCode: 7, message: "failure" }));
});

test("spawn timeout releases the UI and safely ignores late host events", async () => {
  const { exec } = await import(bridgeUrl.href);
  let callback;
  const before = Object.keys(globalThis).filter(key => key.startsWith("exec_callback_"));
  globalThis.ksu = { spawn(_command, _args, _options, reference) { callback = () => Function(`return ${reference}`)(); } };
  await assert.rejects(exec("slow query", {}, 5), error => error.code === "BRIDGE_TIMEOUT" && error.outcomeUnknown);
  assert.doesNotThrow(() => { callback().stdout.emit("data", "late"); callback().emit("exit", 0); });
  assert.deepEqual(Object.keys(globalThis).filter(key => key.startsWith("exec_callback_")), before);
});

test("mock implements incremental editing, metadata and persisted versus active hide state", async () => {
  const { api, getRuntimeMode } = await loadApi(undefined, "?mock=1");
  assert.equal(getRuntimeMode(), "mock");
  const modules = await api.scanModules();
  assert.deepEqual(modules[0].runtime, { state: "mounted", backend: "overlay", reason: null, error: null });
  await api.setModuleMode(modules[0].id, "magic");
  assert.deepEqual((await api.scanModules())[0].runtime, modules[0].runtime);
  await api.addModuleRule(modules[0].id, "/system/new", "hide");
  await api.addModuleRule(modules[0].id, "/system/new", "none");
  assert.equal((await api.scanModules())[0].rules.filter((rule) => rule.path === "/system/new").length, 1);
  assert.equal((await api.getMeta()).version, "Preview");
  await api.lkmUnload();
  assert.deepEqual(await api.addUserHideRule("/system/pending"), { persisted: true });
  assert.ok((await api.getUserHideRules()).includes("/system/pending"));
  await assert.rejects(api.getAllRules(), /unavailable/);
});

test("evasion profile reads, mutations, validation and process/package lists", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.getEvasionProfile(), {
    camo: [{ uid: 0, origComm: "kagamid", maskedComm: "kworker/0:2" }],
    property: [], whiteouts: [],
  });
  const before = data.commands.length;
  await assert.rejects(api.addCamoRule(10123, "com.example.bro", "kworker/0:2".repeat(2)), /15 bytes/);
  await assert.rejects(api.addCamoRule(1.5, "com.example.bro", "kworker/0:2"), /UID/);
  await assert.rejects(api.addCamoRule(10123, "com.example.bro", "kworker\n/0:2"), /line breaks/);
  await assert.rejects(api.addPropertyRule("ro.test", "x".repeat(92), 0), /91 bytes/);
  await assert.rejects(api.addPropertyRule("", "0", 0), /required/);
  await assert.rejects(api.addPropertyRule("ro.test", "1", 3), /0 or 2/);
  await assert.rejects(api.addWhiteoutRule("relative/path"), /absolute/);
  assert.equal(data.commands.length, before);

  await api.addCamoRule(10123, "com.example.bro", "kworker/0:7");
  assert.match(data.commands.at(-1), /evasion camo add 10123 'com\.example\.bro' 'kworker\/0:7'$/);
  await api.addCamoRule(10123, "com.example.bro", "kworker/0:8");
  assert.equal(data.evasion.camo_rules.filter((item) => item.uid === 10123).length, 1);
  await api.addPropertyRule("ro.debuggable", "0", 0);
  await api.addPropertyRule("ro.build.", "test", 2);
  await api.addWhiteoutRule("/system/etc/hosts");
  assert.match(data.commands.at(-1), /evasion whiteout add '\/system\/etc\/hosts'$/);
  const profile = await api.getEvasionProfile();
  assert.deepEqual(profile.camo.find((rule) => rule.uid === 10123), { uid: 10123, origComm: "com.example.bro", maskedComm: "kworker/0:8" });
  assert.deepEqual(profile.property.find((rule) => rule.name === "ro.build."), { name: "ro.build.", value: "test", flags: 2 });
  assert.deepEqual(profile.whiteouts, ["/system/etc/hosts"]);

  await api.removeCamoRule(10123, "com.example.bro");
  assert.match(data.commands.at(-1), /evasion camo del 10123 'com\.example\.bro'$/);
  await api.removePropertyRule("ro.debuggable");
  await api.removeWhiteoutRule("/system/etc/hosts");
  assert.equal((await api.getEvasionProfile()).camo.some((rule) => rule.uid === 10123), false);
  assert.equal((await api.getEvasionProfile()).whiteouts.length, 0);

  assert.deepEqual(await api.listRunningProcesses(), [
    { pid: 1337, uid: 0, comm: "kagamid" },
    { pid: 4242, uid: 10123, comm: "com.example.bro" },
  ]);
  assert.deepEqual(await api.listInstalledPackages(), [
    { package: "com.example.browser", uid: 10123 },
    { package: "com.example.music", uid: 10142 },
  ]);
  data.processes = "4242 10123 com.example.bro\nmalformed line\n";
  data.packages = "package:com.example.music uid:10142\nnoise\n";
  assert.deepEqual(await api.listRunningProcesses(), [{ pid: 4242, uid: 10123, comm: "com.example.bro" }]);
  assert.deepEqual(await api.listInstalledPackages(), [{ package: "com.example.music", uid: 10142 }]);

  data.failures.set("evasion show", { stdout: '{"camo_rules":{}}' });
  await assert.rejects(api.getEvasionProfile(), /Invalid evasion profile response/);
  data.failures.delete("evasion show");
  data.failures.set("evasion camo", { errno: 1, stderr: "evasion: set_camo_rule failed" });
  await assert.rejects(api.addCamoRule(10123, "com.example.bro", "kworker/0:7"), /set_camo_rule failed/);
});

test("mock stores evasion rules and validates inputs", async () => {
  const { api } = await loadApi(undefined, "?mock=1");
  assert.deepEqual(await api.getEvasionProfile(), { camo: [], property: [], whiteouts: [] });
  await api.addCamoRule(10123, "com.example.bro", "kworker/0:7");
  await api.addCamoRule(10123, "com.example.bro", "kworker/0:8");
  assert.deepEqual((await api.getEvasionProfile()).camo, [{ uid: 10123, origComm: "com.example.bro", maskedComm: "kworker/0:8" }]);
  await api.addPropertyRule("ro.debuggable", "0", 2);
  await api.addWhiteoutRule("/system/etc/hosts");
  assert.equal((await api.getEvasionProfile()).property[0].flags, 2);
  assert.deepEqual((await api.getEvasionProfile()).whiteouts, ["/system/etc/hosts"]);
  assert.deepEqual(await api.listRunningProcesses(), [
    { pid: 1337, uid: 0, comm: "kagamid" },
    { pid: 4242, uid: 10123, comm: "com.example.bro" },
  ]);
  await api.removeCamoRule(10123, "com.example.bro");
  await api.removePropertyRule("ro.debuggable");
  await api.removeWhiteoutRule("/system/etc/hosts");
  assert.deepEqual(await api.getEvasionProfile(), { camo: [], property: [], whiteouts: [] });
  await assert.rejects(api.removeWhiteoutRule("/missing"), /not found/);
});

test("bypass is opt-in and reaches each native command", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  await api.setModuleBypass("visible", true);
  await api.setModuleBypass("visible", false);
  await api.addModuleRule("visible", "/system/ordinary", "kasumi");
  await api.addModuleRule("visible", "/system/global", "kasumi", true);
  await api.addUserHideRule("/system/hide");
  await api.addUserHideRule("/system/global-hide", true);
  assert.deepEqual(data.commands.filter(command => !command.includes(" list")).map(command => shellWords(command).slice(1)), [
    ["module", "set-bypass", "visible", "on"], ["module", "set-bypass", "visible", "off"],
    ["module", "add-rule", "visible", "/system/ordinary", "kasumi"],
    ["module", "add-rule", "visible", "/system/global", "kasumi", "--bypass"],
    ["hide", "add", "/system/hide"], ["hide", "add", "/system/global-hide", "--bypass"],
  ]);
  const reopened = (await loadApi(data.run)).api;
  assert.equal((await reopened.scanModules())[0].rules.find(rule => rule.path === "/system/global").bypass, true);
  assert.equal((await reopened.getUserHideRules(true)).find(rule => rule.path === "/system/global-hide").bypass, true);
});

test("successful exit cannot conceal discarded module or hide bypass settings", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  data.failures.set("module set-bypass", { stdout: "" });
  await assert.rejects(api.setModuleBypass("visible", true), /do not match/);
  data.failures.set("module add-rule", { stdout: "" });
  await assert.rejects(api.addModuleRule("visible", "/system/global", "kasumi", true), /do not match/);
  data.failures.set("hide list", { stdout: JSON.stringify(["/system/global"]) });
  await assert.rejects(api.addUserHideRule("/system/global", true), /does not match/);
  assert.equal(data.commands.some(command => command.includes("module apply")), false);
});

test("module apply distinguishes live application, reboot pending, and a persisted failure", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  await api.setModuleBypass("visible", true);
  assert.deepEqual(await api.applyModuleRules("visible"), { applied: true });
  assert.match(data.commands.at(-2), /module list --include-inactive$/);
  data.applied = false;
  assert.deepEqual(await api.applyModuleRules("visible"), { applied: false });
  data.failures.set("module apply", { errno: 1, stderr: "replay failed" });
  await assert.rejects(api.applyModuleRules("visible"), error => error.configPersisted && /replay failed/.test(error.message));
  assert.equal((await api.scanModules())[0].bypass, true);
  data.failures.set("module apply", { stdout: "{}" });
  await assert.rejects(api.applyModuleRules("visible"), error => error.configPersisted && /Invalid/.test(error.message));
});

test("recovery status validates fields and reset clears bootloop state", async () => {
  const data = fixture();
  data.recovery = { boot_attempts: 3, max_attempts: 3, mounting_disabled: true };
  const { api } = await loadApi(data.run);
  assert.deepEqual(await api.getRecoveryStatus(), { boot_attempts: 3, max_attempts: 3, mounting_disabled: true });
  await api.resetRecovery();
  assert.deepEqual(await api.getRecoveryStatus(), { boot_attempts: 0, max_attempts: 3, mounting_disabled: false });
  data.failures.set("recovery status", { stdout: "{}" });
  await assert.rejects(api.getRecoveryStatus(), /Invalid/);
});

test("checkpoint review and restore never apply configuration live", async () => {
  const data = fixture();
  const { api } = await loadApi(command => {
    data.commands.push(command);
    if (command.endsWith("config checkpoint-diff")) return { stdout: JSON.stringify({
      available: true, changed_keys: ["debug"], revision: "12:34",
    }) };
    if (command.endsWith("config checkpoint") || command.endsWith("config restore-checkpoint 12:34"))
      return { stdout: "" };
    throw new Error("unexpected command");
  });
  await api.createCheckpoint();
  const status = await api.inspectCheckpoint();
  assert.deepEqual(status.changed_keys, ["debug"]);
  await api.restoreCheckpoint(status.revision);
  await assert.rejects(api.restoreCheckpoint("12:34;unexpected"), /Invalid checkpoint revision/);
  assert.equal(data.commands.length, 3);
  assert.ok(!data.commands.some(command => command.includes("config apply")));
});

test("malformed checkpoint response is rejected", async () => {
  const { api } = await loadApi(() => ({ stdout: '{"available":true,"changed_keys":[1],"revision":"1:2"}' }));
  await assert.rejects(api.inspectCheckpoint(), /Invalid configuration checkpoint response/);
});

test("Obscura settings require a service on the current ROM", async () => {
  let present = false;
  const launches = [];
  const { api } = await loadApi(command => {
    if (command.endsWith("service check obscura")) return { stdout: present ? "Service obscura: found" : "Service obscura: not found" };
    launches.push(command);
    return { stdout: "Status: ok" };
  });
  await assert.rejects(api.openObscuraSettings(), /Obscura service/);
  assert.equal(launches.length, 0);
  present = true;
  await api.openObscuraSettings();
  assert.match(launches[0], /--user current .*ObscuraAppSettings$/);
});

test("async Hosts status starts all independent reads and joins their results", async () => {
  const { api } = await loadApi(() => { throw new Error("legacy exec should not run"); });
  const pending = new Map();
  globalThis.ksu = { spawn(command, _args, _options, reference) {
    const key = command.endsWith("hosts-feeds.sh status health-v3") ? "feeds" :
      command.endsWith("hosts.sh read") ? "settings" : command.endsWith("hosts.sh status") ? "runtime" : command;
    pending.set(key, (status, lines = []) => {
      const callback = Function(`return ${reference}`)();
      for (const line of lines) callback.stdout.emit("data", line);
      callback.emit("exit", status);
    });
  } };
  const result = api.hostsStatus();
  assert.deepEqual([...pending.keys()], ["feeds", "settings", "runtime"]);
  pending.get("runtime")(0, ["loaded kasumi kasumi"]);
  pending.get("feeds")(0, ["305441", "24", "12 30 29 unchanged unknown https://example.test/hosts",
    "20 failed timeout https://other.test/hosts", "0 failed https://empty.test/hosts", "4 invalid https://bad.test/hosts"]);
  pending.get("settings")(0, ["provider=", "kasumi"]);
  assert.deepEqual(await result, {
    mode: "kasumi", conflict: "", live: "loaded", prepared: "kasumi", mounted: "kasumi",
    count: 305441, hours: 24, feeds: [{stamp: 12, checked: 30, succeeded: 29, outcome: "unchanged", url: "https://example.test/hosts"},
      {stamp: 20, outcome: "failed", reason: "timeout", url: "https://other.test/hosts"},
      {stamp: 0, outcome: "failed", url: "https://empty.test/hosts"}],
  });

  pending.clear();
  let failed = false;
  const report = api.hostsStatus().then(() => assert.fail("expected failed feed read"), () => { failed = true; });
  pending.get("feeds")(1);
  pending.get("settings")(0, ["provider=", "off"]);
  await new Promise(setImmediate);
  assert.equal(failed, false);
  pending.get("runtime")(0, ["not_prepared - -"]);
  await report;
  assert.equal(failed, true);
});

test("ordinary backend saves reject a stale expected mode", async () => {
  const data = fixture();
  data.modes.visible = "overlay";
  const { api } = await loadApi(data.run);
  await assert.rejects(api.setModuleMode("visible", "none", "auto"), /module mode changed/i);
  assert.equal(data.modes.visible, "overlay");
  await api.setModuleMode("visible", "none", "overlay");
  assert.equal(data.modes.visible, "none");
});

test("Hosts origin is on demand and accepts only bounded sanitized rows", async () => {
  let response = "reason allow\nstock\nfeed 2 data.example";
  const { api } = await loadApi(command => {
    assert.match(command, /hosts\.sh inspect-domain-why 'domain\.example'$/);
    return { stdout: response };
  });
  assert.deepEqual(await api.explainHostsDomain("domain.example"), {
    reason: "allow", stock: true, sources: [{ index: 2, host: "data.example" }],
  });
  response = "reason feed\nfeed 3 https://example.test/token";
  await assert.rejects(api.explainHostsDomain("domain.example"), /invalid hosts feed/i);
});

test("hide rules normalize paths and root trace suggestions load", async () => {
  const data = fixture();
  data.saved = [];
  const { api } = await loadApi(data.run);
  const added = await api.addUserHideRule("/data/adb//magisk/./app/", true);
  assert.deepEqual(added, { persisted: true });
  assert.ok(data.commands.some((command) => /hide add '\/data\/adb\/magisk\/app' --bypass$/.test(command)));
  assert.deepEqual(await api.getUserHideRules(true), [{ path: "/data/adb/magisk/app", bypass: true }]);
  await assert.rejects(api.addUserHideRule("/data/adb/../etc"), /cannot contain "\.\."/);
  await assert.rejects(api.addUserHideRule("/"), /root directory/);
  await assert.rejects(api.removeUserHideRule("/system/.."), /cannot contain "\.\."/);
  await api.removeUserHideRule("/data/adb//magisk/app/");
  assert.deepEqual(data.saved, []);
  assert.deepEqual(await api.getHideSuggestions(), ["/system/bin/daemonsu", "/system/framework/XposedBridge.jar"]);
  data.failures.set("hide suggest", { stdout: '["relative"]' });
  await assert.rejects(api.getHideSuggestions(), /Invalid hide suggestions response/);
});

test("evasion whiteout normalization and property preset command", async () => {
  const data = fixture();
  const { api } = await loadApi(data.run);
  await api.addWhiteoutRule("/system//etc/./hosts/");
  assert.match(data.commands.at(-1), /evasion whiteout add '\/system\/etc\/hosts'$/);
  assert.deepEqual(await api.getEvasionProfile().then((profile) => profile.whiteouts), ["/system/etc/hosts"]);
  await assert.rejects(api.addWhiteoutRule("/system/../etc/hosts"), /cannot contain "\.\."/);
  await assert.rejects(api.addWhiteoutRule("/"), /root directory/);
  await api.applyPropertyPreset();
  assert.match(data.commands.at(-1), /evasion property preset general$/);
  assert.equal(data.evasion.property_rules.length, GENERAL_BUILD_PROPERTIES.length);
  assert.equal(data.evasion.property_rules.find((rule) => rule.name === "ro.build.tags").value, "release-keys");
  await api.removeWhiteoutRule("/system/etc/hosts");

  const mock = await loadApi(undefined, "?mock=1");
  await mock.api.addWhiteoutRule("/system//etc/./hosts/");
  assert.deepEqual((await mock.api.getEvasionProfile()).whiteouts, ["/system/etc/hosts"]);
  await mock.api.applyPropertyPreset();
  assert.equal((await mock.api.getEvasionProfile()).property.length, GENERAL_BUILD_PROPERTIES.length);
});

test("Kasumi policy validation, presets and mock app lists", async () => {
  assert.equal(GENERAL_BUILD_PROPERTIES.length, 30);
  assert.equal(isDetectorPackage("me.garfieldhan.holmes"), true);
  assert.equal(isDetectorPackage("com.example.duckdetector"), true);
  assert.equal(isDetectorPackage("com.google.android.gms"), false);
  assert.equal(isDetectorPackage("com.reveny.nativecheck"), true);
  assert.equal(validatePolicyUid("10123"), 10123);
  for (const invalid of ["", "0", "-1", "1.5", "10123x", 0, -5, 1.5, null]) {
    assert.throws(() => validatePolicyUid(invalid), /whole number/);
  }
  let policy = { owner: "manual", allow_uids: [], deny_uids: [], include_isolated_uids: false };
  policy = updatePolicyUid(policy, "allow", 10123, true);
  policy = updatePolicyUid(policy, "allow", 10123, true);
  policy = updatePolicyUid(policy, "deny", 10142, true);
  assert.deepEqual(policy, { owner: "manual", include_isolated_uids: false,
    allow_uids: [10123], deny_uids: [10142], use_allow_uids: true, use_deny_uids: true });
  policy = updatePolicyUid(policy, "deny", 10142, false);
  assert.deepEqual(policy.deny_uids, []);
  assert.equal(policy.use_deny_uids, false);

  const data = fixture();
  const { api } = await loadApi(data.run);
  const initialPolicy = await api.getKasumiPolicy();
  assert.equal(initialPolicy.owner, "auto");
  assert.equal(initialPolicy.effective_owner, "kernelsu");
  assert.deepEqual(initialPolicy.allow_uids, []);
  await api.saveConfig({ policy: { owner: "manual", allow_uids: [10123, 10123, 10142], deny_uids: [10142], include_isolated_uids: true, extra: "drop" } });
  const merge = data.commands.filter((command) => command.includes("config merge-json")).at(-1);
  assert.deepEqual(JSON.parse(shellWords(merge)[3]).policy, {
    owner: "manual", use_allow_uids: true, use_deny_uids: true, include_isolated_uids: true,
    allow_uids: [10123, 10142], deny_uids: [10142],
  });
  const savedPolicy = await api.getKasumiPolicy();
  assert.equal(savedPolicy.owner, "manual");
  assert.deepEqual(savedPolicy.allow_uids, [10123, 10142]);
  assert.equal(savedPolicy.use_allow_uids, true);
  assert.equal(savedPolicy.use_deny_uids, true);
  await assert.rejects(api.saveConfig({ policy: { owner: "manual", allow_uids: [0] } }), /whole numbers/);
  await assert.rejects(api.saveConfig({ policy: { owner: "bogus", allow_uids: [] } }), /Invalid policy owner/);
  data.failures.set("api policy", { stdout: '{"ok":true,"owner":"auto","effective_owner":"kernelsu","flags":{},"allow_uids":[0]}' });
  await assert.rejects(api.getKasumiPolicy(), /Invalid Kasumi Next policy UID list/);
  const check = await api.checkPolicyUid(10123);
  assert.equal(check.scope, "spoof");
  assert.equal(check.provider_live, true);
  assert.equal(check.provider_result, 1);
  assert.equal(check.in_allow, true);
  await assert.rejects(api.checkPolicyUid(0), /whole number/);
  data.failures.set("api policy-check", { stdout: '{"ok":true,"uid":10123,"scope":"bogus"}' });
  await assert.rejects(api.checkPolicyUid(10123), /Invalid Kasumi Next policy check response/);
  data.failures.delete("api policy-check");

  const mock = await loadApi(undefined, "?mock=1");
  assert.equal((await mock.api.getHideSuggestions())[0], "/system/bin/daemonsu");
  const mockConfig = await mock.api.loadConfig();
  assert.equal(mockConfig.policy.owner, "auto");
  await mock.api.saveConfig({ policy: { owner: "manual", allow_uids: [10123], deny_uids: [], include_isolated_uids: false } });
  const mockPolicy = await mock.api.getKasumiPolicy();
  assert.equal(mockPolicy.owner, "manual");
  assert.deepEqual(mockPolicy.allow_uids, [10123]);
  assert.equal(mockPolicy.use_allow_uids, true);
  assert.equal((await mock.api.checkPolicyUid(10123)).scope, "spoof");
  assert.equal((await mock.api.checkPolicyUid(10142)).scope, "none");
  await mock.api.addUserHideRule("/data/adb//magisk/");
  assert.equal((await mock.api.getUserHideRules()).includes("/data/adb/magisk"), true);
});
