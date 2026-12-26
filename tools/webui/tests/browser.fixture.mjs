/* SPDX-License-Identifier: Apache-2.0 */

// Runs in the browser before the app. Only the public WebUI X bridge is mocked.
// Commands that the fixture does not implement fail instead of silently passing.
export function installHostFixture(options = {}) {
  const config = {
    moduledir: "/data/adb/modules", tempdir: "", mountsource: "KSU", fs_type: "auto",
    debug: false, verbose: false, lkm_autoload: false, kasumi_enabled: true,
    disable_umount: false, enable_nuke: true, enable_kernel_debug: false,
    enable_stealth: true, enable_overlay_xattr_hide: false, enable_mount_hide: false,
    enable_maps_spoof: false, enable_statfs_spoof: false,
    enable_selinux_fix: false, kasumi_feature_config_version: 3,
    enable_kstat_spoof: true, enable_merge_dir: true, enable_managed_hide: true,
    enable_rule_bypass: true, enable_safe_rule_retire: true, enable_quiesce: true,
    enable_process_camo: false, enable_property_spoof: true, enable_uname_spoof: true,
    enable_cmdline_spoof: true, enable_whiteout: false, enable_statx_override: true,
    enable_dpath_clean: true,
    overlayfs_enabled: true, magic_mount_enabled: true, mount_backend: "auto",
    work_dir: "/dev/kagami_mount_lab", mirror_dir: "", mirror_img: "/data/adb/kagami_mount_lab/mirror.img",
    mirror_img_size_mb: 2048, overlay_writable: false, partitions: ["vendor_dlkm"],
    logfile: "/data/adb/kagami_mount_lab/daemon.log", tmpfs_xattr_supported: true,
    kasumi_available: true, policy: { owner: "manual", use_allow_uids: true, use_deny_uids: false, include_isolated_uids: false, allow_uids: [10234], deny_uids: [] },
    future_setting: { keep: true },
  };
  if (Array.isArray(options.partitions)) config.partitions = [...options.partitions];
  const modules = [
    { id: "alpha_fonts", name: "Alpha Fonts", version: "1.2", author: "Fixture", description: "System font replacement", mode: "auto", strategy: "overlay", runtime: { state: "mounted", backend: "overlay", reason: null, error: null }, path: "/data/adb/modules/alpha_fonts", rules: [{ path: "/system/fonts", mode: "overlay" }] },
    { id: "beta_audio", name: "Beta Audio", version: "2.0", author: "Fixture", description: "Audio configuration", mode: "kasumi", strategy: "kasumi", runtime: { state: "mounted", backend: "kasumi", reason: null, error: null }, path: "/data/adb/modules/beta_audio", rules: [] },
    { id: "long_module", name: "Long name with <script> markup and a considerably longer description", version: "3.0", author: "Fixture", description: "Long module description to verify wrapping on a narrow screen, with <img src=x onerror=alert(1)> treated as text.", mode: "magic", strategy: "magic", runtime: { state: "mounted", backend: "magic", reason: null, error: null }, path: "/data/adb/modules/long_module", rules: [] },
  ];
  if (Array.isArray(options.modules)) modules.splice(0, modules.length, ...options.modules);
  const fixture = {
    commands: [], unhandled: [], failures: { ...(options.failures || {}) }, config, modules,
    held: [...(options.holdCommands || [])], pending: [], execCalls: 0, spawnCalls: 0,
    hides: ["/data/local/tmp/fixture-hidden"], toasts: [],
    hideSuggestions: options.hideSuggestions || ["/system/bin/daemonsu", "/system/etc/init/install-recovery.sh", "/system/framework/XposedBridge.jar"],
    kasumiConflicts: options.kasumiConflicts || [],
    hosts: { mode: "off", domains: "", live: "not_prepared", prepared: "-", mounted: "-", ...options.hosts },
    dns: { profile: "off", custom: ["", ""], boot: "inactive", connection: "disconnected" },
    logs: "[INFO] Kagami fixture ready\n[WARN] Fixture warning\n[ERROR] Fixture failure detail\n",
    storage: { size: "2.0G", used: "256M", avail: "1.7G", percent: 13, mode: "ext4" },
    recovery: { boot_attempts: 0, max_attempts: 3, mounting_disabled: Boolean(options.mountingDisabled) },
    evasion: options.evasion ? JSON.parse(JSON.stringify(options.evasion)) : { camo_rules: [], property_rules: [], whiteouts: [] },
    lkm: { loaded: true, builtin: false, autoload: false, kmi_override: "", detected_kmi: "android14-6.1", asset: "kasumi-android14-6.1.ko", last_error: "", unload: { allowed: true, can_unload: true, reason: "" } },
    system: {
      kernel: "6.1.99-android14-fixture", selinux: "Enforcing", mount_base: "/dev/kagami_mount_lab/mirror",
      kasumi_available: true, kasumi_status: 0, hooks: "vfs_getattr: ready\niterate_dir: ready",
      features: { names: ["STEALTH", "MOUNT_HIDE", "MAPS_SPOOF", "mount_hide", "maps_spoof", "statfs_spoof", "selinux_fix", "overlay_xattr_hide", "kstat_spoof", "merge_dir", "managed_hide", "safe_rule_retire", "process_camo", "property_spoof", "uname_spoof", "cmdline_spoof", "whiteout", "statx_override", "dpath_clean", "quiesce", ...(options.noBypass ? [] : ["rule_bypass"])], mask: 7 },
      mountStats: { total_mounts: 12, successful_mounts: 12, failed_mounts: 0, files_mounted: 0, dirs_mounted: 0, symlinks_created: 0, overlayfs_mounts: 8, success_rate: 100, ...options.mountStats },
      bootMount: options.bootMount,
      detectedPartitions: [{ name: "system", mount_point: "/system", fs_type: "ext4", is_read_only: true }, { name: "vendor_dlkm", mount_point: "/vendor_dlkm", fs_type: "erofs", is_read_only: true }],
      backends: { overlay: { available: true }, magic: { available: true }, kasumi: { available: true } },
    },
  };
  if (options.builtin) Object.assign(fixture.lkm, { loaded: false, builtin: true });
  if (options.unavailable) fixture.system.kasumi_available = false;
  if (options.noLkm) Object.assign(fixture.lkm, { loaded: false, builtin: false });
  if (options.mismatch) fixture.system.kasumi_available = false;
  if (options.empty) fixture.modules.length = 0;
  globalThis.__kagamiFixture = fixture;
  if (!localStorage.getItem("kagami_static_language")) localStorage.setItem("kagami_static_language", options.language || "en");
  if (!localStorage.getItem("kagami_static_theme")) localStorage.setItem("kagami_static_theme", options.theme || "system");
  if (options.acknowledged !== false) localStorage.setItem("kagami_experimental_ack", "true");
  if (options.ciWelcomeSeen !== false) localStorage.setItem("kagami_ci_welcome_seen", "true");

  // The CLI arguments are single quoted by the adapter, using the standard
  // shell '\'' escape for embedded apostrophes. No shell or eval is involved.
  function shellWords(source) {
    return (source.match(/'(?:[^']|'\\'')*'|[^\s]+/g) || []).map((word) =>
      word.startsWith("'") ? word.slice(1, -1).replaceAll("'\\''", "'") : word);
  }
  const json = (value) => ({ errno: 0, stdout: JSON.stringify(value), stderr: "" });
  const ok = (text = "") => ({ errno: 0, stdout: text, stderr: "" });
  function execute(command) {
    const cli = command.replace(/^.*?\/kagamid\s+/, "");
    const fail = Object.entries(fixture.failures).find(([needle, count]) => count && cli.includes(needle));
    if (fail) {
      if (typeof fail[1] === "number") fixture.failures[fail[0]] -= 1;
      return { errno: 1, stdout: "", stderr: `Fixture failure: ${fail[0]}` };
    }
    const args = shellWords(cli);
    if (command.includes("for p in /proc/[0-9]*"))
      return ok(options.processes ?? "1337 0 kagamid\n4242 10123 com.example.bro\n");
    if (command.includes("pm list packages -U"))
      return ok(options.packages ?? "package:com.example.browser uid:10123\npackage:com.example.music uid:10142\n");
    if (args[1] === "/data/adb/modules/kagami_mount_lab/workspaces.sh") {
      if (args[2] === "list") return json(fixture.workspaces || []);
      const rows = fixture.workspaces ??= [];
      const alias = args[3];
      if (args[2] === "create") {
        const entry = { alias, package: args[4], user_id: 12, state: "created" };
        rows.push(entry);
        return json(entry);
      }
      const row = rows.find(item => item.alias === alias);
      if (!row) return { errno: 1, stdout: "", stderr: "Workspace not found." };
      if (args[2] === "register") { row.state = "registered"; return json(row); }
      if (args[2] === "launch" || args[2] === "select") { row.state = "active"; return json(row); }
      if (args[2] === "fixture") { row.fixture = args[4]; row.selected = true; return json(row); }
      if (args[2] === "remove" && args[4] === "--confirm-delete-user" && row.state !== "active") {
        rows.splice(rows.indexOf(row), 1);
        return json({ removed: true });
      }
      return { errno: 1, stdout: "", stderr: "Return to the owner before removing a workspace." };
    }
    if (args[1] === "/data/adb/modules/kagami_mount_lab/webui-appearance.sh") {
      const key = "fixture_device_appearance";
      const prefs = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (args[2] === "get") return json({ performance: prefs.performance ?? null, motion: prefs.motion ?? null });
      if (args[2] === "set" && ["performance", "motion"].includes(args[3]) && ["on", "off"].includes(args[4])) {
        prefs[args[3]] = args[4] === "on";
        localStorage.setItem(key, JSON.stringify(prefs));
        return ok(args[4]);
      }
      return { errno: 2, stdout: "", stderr: "Invalid appearance preference." };
    }
    if (args[1] === "/data/adb/modules/kagami_mount_lab/diagnostics.sh") {
      const marker = "fixture_diagnostic_logging";
      const state = () => localStorage.getItem(marker) ?? (options.diagnosticLogging ? "enabled" : "disabled");
      if (args[2] === "--logging-state") return ok(state());
      if (args[2] === "--set-logging" && ["enabled", "disabled"].includes(args[3])) {
        localStorage.setItem(marker, args[3]);
        return ok(state());
      }
      if ([5, 6].includes(args.length) && state() === "enabled")
        return ok("/sdcard/Download/kagami-diagnostics-20261213-120000-ABC123.txt");
      return { errno: 1, stdout: "", stderr: "Diagnostic logging is disabled." };
    }
    const verb = args.slice(0, 2).join(" ");
    if (verb === "api workspace-fixture") return json({ published: "off" });
    if (args[0] === "/system/bin/am" && args[1] === "start") {
      const url = args[args.indexOf("-d") + 1];
      if (url?.startsWith("https://github.com/") || url?.startsWith("https://git.anatdx.com/")) return ok("Starting: Intent");
      if (url === "tg://resolve?domain=tr1ckyscrappyworks")
        return ok("Error: Activity not started, unable to resolve Intent");
      if (["tg://resolve?domain=tr1ckyscrappylab", "https://t.me/tr1ckyscrappyworks"].includes(url))
        return ok("Starting: Intent");
    }
    if (args[0] === "/system/bin/sh" && args[1] === "/data/adb/modules/kagami_mount_lab/hosts-feeds.sh") {
      if (args[2] === "status") return ok(options.hostFeedStatus || "0\n0\n");
      if (args[2] === "list") return ok(fixture.sources || "");
      if (args[2] === "allow" && args.length === 3) return ok("allowed.fixture.test");
      if (args[2] === "save") { fixture.sources = args[3]; return ok(); }
      if (args[2] === "refresh" || args[2] === "retry") return ok();
    }
    if (args[0] === "/system/bin/sh" && args[1] === "/data/adb/modules/kagami_mount_lab/apks.sh") {
      if (["downloads", "pending"].includes(args[2])) return ok(options.apkFiles || "sample.apk\n");
      return ok();
    }
    if (args[0] === "/system/bin/sh" && args[1] === "/data/adb/modules/kagami_mount_lab/hosts.sh") {
      const hosts = fixture.hosts;
      if (args[2] === "read") return ok(`provider=\n${hosts.mode}\n${hosts.domains}\n`);
      if (args[2] === "status") return ok(`${hosts.live} ${hosts.prepared} ${hosts.mounted}\n`);
      if (args[2] === "load" || args[2] === "unload") {
        hosts.live = args[2] === "load" ? "loaded" : "unloaded";
        return ok();
      }
    }
    if (command.includes("gzip -dc /proc/config.gz") || command.includes("tail -n 800")) return ok();
    if (args[0] === "/system/bin/sh" && args[1] === "/data/adb/modules/kagami_mount_lab/dns.sh") {
      const dns = fixture.dns;
      if (args[2] === "read") return ok(`${dns.profile}\ncustom ${dns.custom.join(" ")}\n${dns.boot}\n`);
      if (args[2] === "connection") return ok(dns.connection);
      if (args[2] === "save") {
        dns.profile = args[3];
        if (dns.profile === "custom") dns.custom = args.slice(4, 6);
        return ok();
      }
    }

    if (verb === "config checkpoint-diff" && options.checkpoint) return json(options.checkpoint);
    if (verb === "config show") return json(config);
    if (verb === "kasumi conflicts") return json({ events: fixture.kasumiConflicts });
    if (verb === "kasumi ack-conflicts") {
      fixture.kasumiConflicts = fixture.kasumiConflicts.filter(event => BigInt(event.sequence) > BigInt(args[2]));
      return ok();
    }
    if (verb === "config merge-json") { Object.assign(config, JSON.parse(args[2])); return ok(); }
    if (verb === "config apply") return ok();
    if (verb === "module apply") return json({ applied: config.kasumi_enabled && modules.some(module => module.id === args[2] && module.runtime?.backend === "kasumi") });
    if (verb === "config sync-partitions") return args.includes("--json")
      ? json({ partitions: ["vendor_dlkm", "odm_dlkm"], invalid: options.invalidPartitions || [] })
      : ok("Added partition: vendor_dlkm\nAdded partition: odm_dlkm\n");
    if (verb === "api meta") return json({ selected_metamodule: "kagami_mount_lab", mount_stage_result: options.stageResult ?? "0", boot_timing_ms: options.bootTiming, module_id: "kagami_mount_lab", metamodule: true, version: "v9.8.7-fixture", data_dir: "/data/adb/kagami_mount_lab", modules_dir: config.moduledir, config_file: "/data/adb/kagami_mount_lab/config.json", log_file: config.logfile });
    if (verb === "api system") return json(fixture.system);
    if (verb === "api feature-diagnostics") {
      const defs = [
        ["safe_rule_retire", "enable_safe_rule_retire"], ["rule_bypass", "enable_rule_bypass"],
        ["managed_hide", "enable_managed_hide"], ["mount_hide", "enable_mount_hide"],
        ["maps_spoof", "enable_maps_spoof"], ["statfs_spoof", "enable_statfs_spoof"],
        ["kstat_spoof", "enable_kstat_spoof"], ["merge_dir", "enable_merge_dir"],
        ["overlay_xattr_hide", "enable_overlay_xattr_hide"], ["selinux_fix", "enable_selinux_fix"],
        ["process_camo", "enable_process_camo"], ["property_spoof", "enable_property_spoof"],
        ["uname_spoof", "enable_uname_spoof"], ["cmdline_spoof", "enable_cmdline_spoof"],
        ["whiteout", "enable_whiteout"], ["statx_override", "enable_statx_override"],
        ["dpath_clean", "enable_dpath_clean"],
        ["quiesce", "enable_quiesce"], ["stealth", "enable_stealth"],
      ];
      const evidenceFor = {
        managed_hide: "kernel rule list readable; hide_rules=0 applied",
        merge_dir: "kernel rule list readable; merge_rules=1 applied",
        kstat_spoof: "configured kstat_rules=0; kernel list has no runtime kstat count",
      };
      const features = defs.map(([id, key]) => {
        const supported = fixture.system.kasumi_available;
        const configured = config[key] !== false;
        return { id, supported, configured, enabled: supported && configured,
          status: !supported ? "unsupported" : configured ? "ok" : "disabled",
          evidence: !configured ? "switched off in config" : evidenceFor[id] || "Fixture feature check" };
      });
      return json({ available: fixture.system.kasumi_available, installed_mask: 0, enabled_mask: 0, features });
    }
    if (verb === "api storage") return json(fixture.storage);
    if (verb === "api lkm") return json(fixture.lkm);
    if (verb === "recovery status") return json(fixture.recovery);
    if (verb === "recovery reset") { fixture.recovery.boot_attempts = 0; fixture.recovery.mounting_disabled = false; return json({ ok: true, action: "reset" }); }
    if (verb === "kasumi version") return json({ kasumi_available: !options.kasumiVersionUnavailable && fixture.system.kasumi_available, protocol_version: 18, kernel_version: options.mismatch ? 17 : 18, protocol_mismatch: Boolean(options.mismatch), mismatch_message: options.mismatch ? "Kasumi Next protocol mismatch" : "", active_modules: options.mismatch ? [] : ["beta_audio"], mount_base: fixture.system.mount_base });
    if (verb === "kasumi list") return json([
      { type: "KASUMI", args: "Protocol: 18" },
      { type: "KASUMI", args: `Enabled: ${options.kasumiDisabled ? 0 : 1}` },
      ...(options.activeRules ?? [
        ...(options.hidesActive === false ? [] : fixture.hides.map((path) => ({ type: "HIDE", path }))),
        { type: "MERGE", target: "/system/etc/audio", source: "/data/adb/modules/beta_audio/system/etc/audio" },
      ]),
      { type: "STEALTH", args: "enabled" },
      { type: "MOUNT_HIDE", args: "enabled" },
    ]);
    if (verb === "kasumi disable") return ok();
    if (verb === "module list") return json({ modules: args.includes("--include-inactive") ? modules : modules.filter((item) => !item.inactive) });
    if (verb === "module preview-backends") return json({
      auto: { backend: "magic", reason: "direct_files" },
      overlay: { backend: "overlay", reason: "explicit" },
      magic: { backend: "magic", reason: "explicit" },
      none: { backend: "none", reason: "disabled" },
    });
    if (verb === "module check-conflicts") return json(fixture.moduleConflicts ?? [
      { file: "/system/etc/shared.xml", modules: ["alpha_fonts", "beta_audio"] },
      { file: "/system/etc/qa", modules: ["alpha_fonts"], descendants: [
        { file: "/system/etc/qa/<img data-preview-test>", modules: ["beta_audio"] },
      ] },
    ]);
    if (verb === "module set-bypass") { modules.find(item => item.id === args[2]).bypass = args[3] === "on"; return ok(); }
    if (verb === "module set-mode") { modules.find((item) => item.id === args[2]).mode = args[3]; return ok(); }
    if (verb === "module set-mode-if") {
      const module = modules.find(item => item.id === args[2]);
      if (!module || module.mode !== args[4]) return { errno: 1, stdout: "", stderr: "Module mode changed" };
      module.mode = args[3]; return ok();
    }
    if (verb === "module add-rule") {
      const module = modules.find((item) => item.id === args[2]);
      const old = module.rules.find((rule) => rule.path === args[3]);
      if (old) { old.mode = args[4]; old.bypass = args.includes("--bypass"); } else module.rules.push({ path: args[3], mode: args[4], bypass: args.includes("--bypass") });
      return ok();
    }
    if (verb === "module remove-rule") { const module = modules.find((item) => item.id === args[2]); module.rules = module.rules.filter((rule) => rule.path !== args[3]); return ok(); }
    if (verb === "api policy") {
      const policy = config.policy || {};
      const allow = Array.isArray(policy.allow_uids) ? policy.allow_uids : [];
      const deny = Array.isArray(policy.deny_uids) ? policy.deny_uids : [];
      const useAllow = policy.use_allow_uids === true || allow.length > 0;
      const useDeny = policy.use_deny_uids === true || deny.length > 0;
      const isolated = policy.include_isolated_uids === true;
      return json({
        ok: true, enabled: true, owner: policy.owner || "auto",
        effective_owner: policy.owner === "auto" || !policy.owner ? "kernelsu" : policy.owner,
        flags: { bitmask: (useAllow ? 1 : 0) | (useDeny ? 2 : 0) | (isolated ? 4 : 0), use_allow_uids: useAllow, use_deny_uids: useDeny, include_isolated_uids: isolated },
        detected_roots: { bitmask: 0, names: [] }, allow_count: allow.length, deny_count: deny.length,
        max_uid_count: 1024, allow_uids: allow, deny_uids: deny,
      });
    }
    if (verb === "api policy-check") {
      const uid = Number(args[2]);
      if (!Number.isInteger(uid) || uid < 1 || uid > 2147483647) return { errno: 2, stdout: "", stderr: "UID must be a whole number from 1 to 2147483647." };
      const policy = config.policy || {};
      const allow = Array.isArray(policy.allow_uids) ? policy.allow_uids : [];
      const deny = Array.isArray(policy.deny_uids) ? policy.deny_uids : [];
      const useAllow = policy.use_allow_uids === true || allow.length > 0;
      const useDeny = policy.use_deny_uids === true || deny.length > 0;
      const owner = policy.owner || "auto";
      const effective = owner === "auto" ? "kernelsu" : owner;
      const appid = uid % 100000;
      const app = appid >= 10000 && appid <= 19999;
      const isolated = appid >= 90000 && appid <= 99999;
      const enabled = config.kasumi_enabled !== false;
      const providerLive = app && !isolated && (effective === "kernelsu" || effective === "apatch");
      const providerYes = (fixture.kernelsuUnmountUids || [10142]).includes(uid);
      const providerResult = providerLive ? (providerYes ? 1 : 0) : -1;
      let scope = "none";
      if (enabled) {
        if (!app && !isolated) scope = "view";
        else if (isolated) scope = "spoof";
        else {
          if (effective === "kernelsu" || effective === "apatch") scope = providerYes ? "spoof" : "view";
          else if (effective === "manual") scope = useAllow ? "spoof" : "none";
          const allowGate = effective === "manual" && !useAllow ? false : useAllow ? allow.includes(uid) : true;
          if (!allowGate || (useDeny && deny.includes(uid))) scope = "none";
        }
      }
      return json({
        ok: true, errno: 0, err: 0, api_version: 1, uid, owner, effective_owner: effective, scope,
        flags: { bitmask: (useAllow ? 1 : 0) | (useDeny ? 2 : 0) | (policy.include_isolated_uids ? 4 : 0),
          use_allow_uids: useAllow, use_deny_uids: useDeny, include_isolated_uids: policy.include_isolated_uids === true },
        enabled, in_allow: useAllow && allow.includes(uid), in_deny: useDeny && deny.includes(uid),
        provider_live: providerLive, provider_result: providerResult,
      });
    }
    if (verb === "hide suggest") return json(fixture.hideSuggestions);
    if (verb === "hide list") return json(args.includes("--details") ? fixture.hides.map(path => ({ path, bypass: fixture.hideBypasses?.[path] === true })) : fixture.hides);
    if (verb === "hide add") { fixture.hideBypasses ??= {}; fixture.hideBypasses[args[2]] = args.includes("--bypass"); if (!fixture.hides.includes(args[2])) fixture.hides.push(args[2]); return ok(); }
    if (verb === "hide remove") { fixture.hides = fixture.hides.filter((path) => path !== args[2]); return ok(); }
    if (args[0] === "evasion") {
      const action = args[1];
      if (action === "show") return json(fixture.evasion);
      const verb = args[2];
      if (action === "camo" && verb === "add") {
        const rule = { uid: Number(args[3]), orig_comm: args[4], masked_comm: args[5] };
        const list = fixture.evasion.camo_rules;
        const index = list.findIndex((item) => Number(item.uid) === rule.uid && item.orig_comm === rule.orig_comm);
        if (index === -1) list.push(rule);
        else list[index] = rule;
        return ok();
      }
      if (action === "camo" && verb === "del") {
        fixture.evasion.camo_rules = fixture.evasion.camo_rules.filter((item) =>
          !(Number(item.uid) === Number(args[3]) && item.orig_comm === args[4]));
        return ok();
      }
      if (action === "property" && verb === "add") {
        const rule = { name: args[3], value: args[4] ?? "", flags: Number(args[5] || 0) };
        const list = fixture.evasion.property_rules;
        const index = list.findIndex((item) => item.name === rule.name);
        if (index === -1) list.push(rule);
        else list[index] = rule;
        return ok();
      }
      if (action === "property" && verb === "del") {
        fixture.evasion.property_rules = fixture.evasion.property_rules.filter((item) => item.name !== args[3]);
        return ok();
      }
      if (action === "property" && verb === "preset") {
        const preset = [
          ["ro.debuggable", "0"], ["ro.secure", "1"], ["ro.build.type", "user"], ["ro.build.tags", "release-keys"],
          ["ro.boot.vbmeta.device_state", "locked"], ["ro.boot.verifiedbootstate", "green"], ["ro.boot.flash.locked", "1"],
          ["ro.boot.veritymode", "enforcing"], ["ro.adb.secure", "1"], ["ro.crypto.state", "encrypted"],
          ["ro.force.debuggable", "0"], ["ro.kernel.qemu", ""], ["ro.secureboot.lockstate", "locked"], ["ro.is_ever_orange", "0"],
          ["ro.bootmode", "normal"], ["ro.bootimage.build.tags", "release-keys"], ["vendor.boot.vbmeta.device_state", "locked"],
          ["vendor.boot.verifiedbootstate", "green"], ["ro.boot.realme.lockstate", "1"], ["ro.boot.realmebootstate", "green"],
          ["ro.boot.verifiedbooterror", ""], ["ro.boot.veritymode.managed", "yes"], ["ro.boot.vbmeta.hash_alg", "sha256"],
          ["ro.boot.vbmeta.avb_version", "1.3"], ["ro.boot.vbmeta.invalidate_on_error", "yes"], ["sys.oem_unlock_allowed", "0"],
          ["ro.vendor.boot.warranty_bit", "0"], ["ro.vendor.warranty_bit", "0"], ["ro.boot.warranty_bit", "0"], ["ro.warranty_bit", "0"],
        ];
        const list = fixture.evasion.property_rules;
        for (const [name, value] of preset) {
          const rule = { name, value, flags: 0 };
          const index = list.findIndex((item) => item.name === name);
          if (index === -1) list.push(rule); else list[index] = rule;
        }
        return ok();
      }
      if (action === "whiteout" && verb === "add") {
        if (!fixture.evasion.whiteouts.includes(args[3])) fixture.evasion.whiteouts.push(args[3]);
        return ok();
      }
      if (action === "whiteout" && verb === "del") {
        fixture.evasion.whiteouts = fixture.evasion.whiteouts.filter((path) => path !== args[3]);
        return ok();
      }
    }
    if (verb === "lkm set-autoload") { fixture.lkm.autoload = args[2] === "on"; config.lkm_autoload = fixture.lkm.autoload; return ok(); }
    if (verb === "lkm set-kmi") { fixture.lkm.kmi_override = args[2]; return ok(); }
    if (verb === "lkm clear-kmi") { fixture.lkm.kmi_override = ""; return ok(); }
    if (verb === "lkm load" && options.loadError) {
      fixture.lkm.last_error = options.loadError;
      return { errno: 1, stdout: "", stderr: "failed to load Kasumi Next LKM: " + options.loadError };
    }
    if (verb === "lkm load") { fixture.lkm.loaded = true; return ok(); }
    if (verb === "lkm unload") { fixture.lkm.loaded = false; return ok(); }
    if (command.includes("dmesg")) return ok("[0.1] other kernel message\n[1.0] kasumi: fixture initialized\n");
    if (command.includes("tail -n")) return ok(fixture.logs);
    if (command.includes("echo -n") || command.includes("truncate") || command.startsWith(": >") || command.startsWith("printf '' >")) { fixture.logs = ""; return ok(); }
    fixture.unhandled.push(command);
    return { errno: 127, stdout: "", stderr: `Unhandled fixture command: ${command}` };
  }
  // The native viewer injects this bridge; index.html uses it to tell the
  // viewer page apart from a root manager WebUI launcher page.
  globalThis.kagamiStore ??= { collect() {}, takeMigration() { return "{}"; }, finished() {} };
  globalThis.ksu = {
    exec(command, _options, callbackName) {
      fixture.execCalls++;
      if (!options.legacyExec) throw new Error("KernelSU exec blocks the WebView; use spawn");
      fixture.commands.push(command);
      setTimeout(() => {
        let result;
        try { result = execute(command); }
        catch (error) { result = { errno: 1, stdout: "", stderr: `Fixture command error: ${error.message}` }; }
        globalThis[callbackName]?.(result.errno, result.stdout, result.stderr);
      }, options.delayMs || 8);
    },
    toast(message) { fixture.toasts.push(String(message)); },
    enableEdgeToEdge() {}, enableInsets() {}, fullScreen() {},
  };
  if (!options.legacyExec) globalThis.ksu.spawn = (command, args, _options, reference) => {
    fixture.spawnCalls++;
    if (JSON.stringify(JSON.parse(args)) !== "[]") throw new Error("The bridge must preserve the complete quoted shell command");
    fixture.commands.push(command);
    // The host evaluates this app-generated callback reference for every event.
    // execute() above interprets fixture commands without executing shell input.
    const callback = () => Function(`return ${reference}`)();
    const respond = () => {
      let result;
      try { result = execute(command); }
      catch (error) { result = { errno: 1, stdout: "", stderr: `Fixture command error: ${error.message}` }; }
      for (const stream of ["stdout", "stderr"]) {
        if (result[stream]) for (const line of result[stream].split("\n")) callback()[stream].emit("data", line);
      }
      callback().emit("exit", result.errno);
      if (result.errno) callback().emit("error", { exitCode: result.errno, message: result.stderr });
    };
    if (fixture.held.some(needle => command.includes(needle))) fixture.pending.push(respond);
    else setTimeout(respond, options.delayMs || 8);
  };
  fixture.release = () => { fixture.held.length = 0; fixture.pending.splice(0).forEach(respond => respond()); };
}
