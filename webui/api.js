import { validateBootHistory } from "./boot-history.js";
import { normalizeEvasionProfile, normalizeRulePath, parsePackageList, parseProcessList, validateCamoRule, validateComm, validatePropertyRule, validateUid, validateWhiteoutPath } from './evasion.js';
import { GENERAL_BUILD_PROPERTIES } from './presets.js';
import { evaluateMockPolicyUid, POLICY_SCOPES, validatePolicyUid } from './policy.js';
import { dnsProfileArgs, parseDnsStatus } from './dns.js';
import { protocolVersion, detectedKmi, androidVersion } from './kernel-diagnostics.js';
import { rememberMountPreferences } from './mount-health.js';
import { fixturePresets, validateWorkspace, workspaceList } from './workspaces.js';
import { sessionLog, frameSummary, hitchSummary } from './session-log.js';
import { isAboutLink } from './about-links.js';
import { backendPreviewModes, validateBackendPreviews } from './mount-review.js';
import { exec, hasAsyncExec, hasKernelSU } from "./assets/kernelsu.js";

export const PATHS = {
  BINARY: "/data/adb/modules/kagami_mount_lab/kagamid",
  CONFIG: "/data/adb/kagami_mount_lab/config.json",
  MODE_CONFIG: "/data/adb/kagami_mount_lab/module_mode.json",
  RULES_CONFIG: "/data/adb/kagami_mount_lab/module_rules.json",
  DEFAULT_LOG: "/data/adb/kagami_mount_lab/daemon.log",
};

export const KASUMI_FEATURE_CONFIG_VERSION = 3;

export const DEFAULT_CONFIG = {
  moduledir: "/data/adb/modules",
  tempdir: "",
  mountsource: "KSU",
  logfile: PATHS.DEFAULT_LOG,
  debug: false,
  verbose: false,
  lkm_autoload: true,
  fs_type: "auto",
  work_dir: "/dev/kagami_mount_lab",
  mirror_dir: "",
  mirror_img: "/data/adb/kagami_mount_lab/mirror.img",
  mirror_img_size_mb: 2048,
  overlay_writable: false,
  disable_umount: false,
  enable_nuke: true,
  enable_kernel_debug: false,
  enable_stealth: true,
  kasumi_feature_config_version: KASUMI_FEATURE_CONFIG_VERSION,
  enable_overlay_xattr_hide: false,
  enable_mount_hide: true,
  enable_maps_spoof: true,
  enable_statfs_spoof: false,
  enable_selinux_fix: true,
  enable_kstat_spoof: true,
  enable_merge_dir: true,
  enable_managed_hide: true,
  enable_rule_bypass: true,
  enable_safe_rule_retire: true,
  enable_quiesce: true,
  enable_process_camo: false,
  enable_whiteout: false,
  enable_statx_override: true,
  enable_dpath_clean: true,
  enable_property_spoof: true,
  enable_uname_spoof: true,
  enable_cmdline_spoof: true,
  kasumi_enabled: true,
  overlayfs_enabled: true,
  magic_mount_enabled: true,
  mount_backend: "auto",
  policy: {
    owner: "auto",
    use_allow_uids: false,
    use_deny_uids: false,
    include_isolated_uids: false,
    allow_uids: [],
    deny_uids: [],
  },
  partitions: [],
  kasumi_available: false,
  tmpfs_xattr_supported: false,
};

export const BUILTIN_PARTITIONS = [
  "system",
  "vendor",
  "product",
  "system_ext",
  "odm",
  "oem",
];

export const MODULE_META = {
  name: "Kagami Mount Lab",
  version: "",
  author: "Anatdx & tr1ckyv2",
};

const urlParams = new URLSearchParams(globalThis.location?.search || "");
const forceMock = urlParams.get("mock") === "1";
const runtimeMode = forceMock || !hasKernelSU() ? "mock" : "live";

export function getRuntimeMode() {
  return runtimeMode;
}

function apiOutput(result) {
  return String((result && (result.stderr || result.stdout)) || "").trim();
}

function shellEscape(value) {
  return String(value ?? "").replace(/'/g, "'\\''");
}

function configPersistedError(message) {
  const error = new Error(message);
  error.configPersisted = true;
  return error;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

const POLICY_OWNERS = ["auto", "kernelsu", "apatch", "manual", "magisk", "disabled"];
function normalizePolicyUids(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((uid) => Number.isInteger(uid) && uid >= 1 && uid <= 2147483647))];
}
function normalizePolicy(raw) {
  const policy = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const allow_uids = normalizePolicyUids(policy.allow_uids);
  const deny_uids = normalizePolicyUids(policy.deny_uids);
  return {
    owner: POLICY_OWNERS.includes(policy.owner) ? policy.owner : "auto",
    use_allow_uids: policy.use_allow_uids === true || allow_uids.length > 0,
    use_deny_uids: policy.use_deny_uids === true || deny_uids.length > 0,
    include_isolated_uids: policy.include_isolated_uids === true,
    allow_uids,
    deny_uids,
  };
}
function normalizePolicyForSave(raw) {
  const policy = objectResponse(raw);
  if (!POLICY_OWNERS.includes(policy.owner)) throw new Error("Invalid policy owner");
  const uids = (value, label) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error(`Invalid ${label} UID list`);
    const out = [];
    for (const uid of value) {
      if (!Number.isInteger(uid) || uid < 1 || uid > 2147483647) {
        throw new Error("Policy UIDs must be whole numbers from 1 to 2147483647");
      }
      if (!out.includes(uid)) out.push(uid);
    }
    return out;
  };
  const allow_uids = uids(policy.allow_uids, "allow");
  const deny_uids = uids(policy.deny_uids, "deny");
  return {
    owner: policy.owner,
    use_allow_uids: allow_uids.length > 0,
    use_deny_uids: deny_uids.length > 0,
    include_isolated_uids: policy.include_isolated_uids === true,
    allow_uids,
    deny_uids,
  };
}

function normalizeConfig(rawConfig) {
  const raw = rawConfig && typeof rawConfig === "object" ? clone(rawConfig) : {};
  delete raw.mount_hide_mode;
  raw.policy = normalizePolicy(raw.policy);
  const splitKeys = [
    "enable_overlay_xattr_hide",
    "enable_mount_hide",
    "enable_maps_spoof",
    "enable_statfs_spoof",
  ];
  const hasSplitFeatures =
    Number(raw.kasumi_feature_config_version || 0) >= 2 ||
    splitKeys.some((key) => hasOwn(raw, key));

  if (hasSplitFeatures) {
    raw.kasumi_feature_config_version = KASUMI_FEATURE_CONFIG_VERSION;
    delete raw.enable_hidexattr;
    return raw;
  }

  const legacy = raw.enable_hidexattr === true;
  const normalized = {
    ...raw,
    kasumi_feature_config_version: KASUMI_FEATURE_CONFIG_VERSION,
    enable_overlay_xattr_hide: legacy,
    enable_mount_hide: legacy,
    enable_maps_spoof: legacy,
    enable_statfs_spoof: legacy,
    enable_selinux_fix: legacy || raw.enable_selinux_fix === true,
    enable_stealth: Boolean(raw.enable_stealth ?? DEFAULT_CONFIG.enable_stealth) || legacy,
  };
  delete normalized.enable_hidexattr;
  return normalized;
}

// The running kernel configuration is immutable for the lifetime of the WebUI.
let nomountSetting;
async function readNomountSetting() {
  if (nomountSetting) return nomountSetting;
  const result = await exec(`config=$(gzip -dc /proc/config.gz 2>/dev/null) || exit 1
case "
$config
" in
  *'
CONFIG_NOMOUNT=y
'*) echo y ;;
  *'
CONFIG_NOMOUNT=m
'*) echo m ;;
  *) echo n ;;
esac`);
  const value = result.stdout?.trim();
  if (result.errno === 0 && ['y', 'm', 'n'].includes(value)) nomountSetting = value;
  return nomountSetting;
}

async function checkedExec(command, timeoutMs) {
  const result = await exec(command, {}, timeoutMs);
  if (result.errno !== 0) {
    const error = new Error(apiOutput(result) || `Command failed (${result.errno})`);
    error.errno = result.errno;
    throw error;
  }
  return result;
}

async function execJson(command, timeoutMs) {
  const result = await checkedExec(command, timeoutMs);
  try {
    return JSON.parse(result.stdout);
  } catch (_error) {
    throw new Error("The command returned an invalid JSON response");
  }
}

function objectResponse(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The command returned an invalid object response");
  }
  return value;
}

function arrayResponse(value) {
  if (!Array.isArray(value)) throw new Error("The command returned an invalid list response");
  return value;
}

function conflictSequence(value) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new Error("Invalid conflict sequence");
  }
  return value;
}

function validModuleId(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_.-]+$/.test(id) || id === "." || id === "..") {
    throw new Error("Invalid module ID");
  }
}

function validPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || /[\0\r\n]/.test(path)) {
    throw new Error("The path must be absolute and contain no line breaks");
  }
}

function validMode(mode, rule = false) {
  const modes = rule ? ["kasumi", "overlay", "magic", "none", "hide"] : ["auto", "kasumi", "overlay", "magic", "none"];
  if (!modes.includes(mode)) throw new Error("Invalid mount mode");
}

function moduleRuntime(value) {
  // Older controllers expose a configured strategy but no runtime evidence.
  if (value == null) return { state: "unknown", backend: null, reason: null, error: null };
  objectResponse(value);
  const { state, backend = null, reason = null, error = null } = value;
  if (!["mounted", "unmounted", "partial", "unknown"].includes(state)
      || !["overlay", "magic", "kasumi", "native", "none", null].includes(backend)
      || (reason !== null && typeof reason !== "string")
      || (error !== null && (typeof error !== "object" || Array.isArray(error)
        || typeof error.code !== "string" || typeof error.message !== "string"))) {
    throw new Error("Invalid module runtime response");
  }
  const claimsMount = state === "mounted" || state === "partial";
  const hasMountBackend = ["overlay", "magic", "kasumi"].includes(backend);
  const external = value.external_mounts;
  const observed = backend === "native" && !error && external && typeof external.namespace_id === "string"
    && /^\d+:\d+$/.test(external.namespace_id) && Array.isArray(external.targets)
    && external.targets.length > 0 && external.targets.every(path => typeof path === "string" && path.startsWith("/"));
  return { state: error || backend === "native" || (claimsMount && !hasMountBackend) ? "unknown" : state, backend, reason, error, ...(observed ? { externalMounts: external } : {}) };
}

function configPatch(updates) {
  const patch = clone(objectResponse(updates || {}));
  if (hasOwn(patch, "policy")) patch.policy = normalizePolicyForSave(patch.policy);
  for (const key of ["lkm_autoload", "__lkmAutoloadPresent", "kasumi_available", "tmpfs_xattr_supported"]) delete patch[key];
  if (Object.keys(patch).some((key) => (key.startsWith("enable_") && key !== "enable_nuke"))) {
    patch.kasumi_feature_config_version = KASUMI_FEATURE_CONFIG_VERSION;
  }
  return patch;
}

// Native mode/rule commands read and rewrite shared maps. Serialize all edits,
// including edits to different modules, without blocking later retries on failure.
let moduleWriteQueue = Promise.resolve();
function queueModuleWrite(task) {
  const result = moduleWriteQueue.then(task);
  moduleWriteQueue = result.catch(() => undefined);
  return result;
}

const mockState = {
  config: {
    ...clone(DEFAULT_CONFIG),
    tempdir: "/data/adb/kagami_mount_lab/img_mnt",
    kasumi_available: true,
    tmpfs_xattr_supported: true,
    partitions: ["system", "vendor", "product"],
    enable_overlay_xattr_hide: true,
    enable_mount_hide: true,
    enable_maps_spoof: true,
    enable_statfs_spoof: true,
    enable_selinux_fix: true,
    enable_kstat_spoof: true,
    enable_merge_dir: true,
    enable_managed_hide: true,
    enable_rule_bypass: true,
    enable_safe_rule_retire: true,
    enable_quiesce: true,
  },
  modules: [
    {
      id: "zygisk_next",
      name: "Zygisk Next",
      version: "1.2.6",
      author: "Dr-TSNG",
      description: "Inject zygisk into the current runtime.",
      mode: "overlay",
      strategy: "overlay",
      runtime: { state: "mounted", backend: "overlay", reason: null, error: null },
      path: "/data/adb/modules/zygisk_next",
      rules: [{ path: "/system/bin/app_process64", mode: "overlay" }],
    },
    {
      id: "playintegrityfix",
      name: "PlayIntegrityFix",
      version: "17.4",
      author: "chiteroman",
      description: "Spoof a safer device profile and properties.",
      mode: "kasumi",
      strategy: "kasumi",
      runtime: { state: "mounted", backend: "kasumi", reason: null, error: null },
      path: "/data/adb/modules/playintegrityfix",
      rules: [
        { path: "/system/etc/security", mode: "kasumi" },
        { path: "/system/bin/keystore2", mode: "kasumi" },
      ],
    },
  ],
  storage: {
    size: "768M",
    used: "183M",
    avail: "585M",
    percent: 23.8,
    mode: "tmpfs",
  },
  evasion: { camo: [], property: [], whiteouts: [] },
  hideSuggestions: ["/system/bin/daemonsu", "/system/etc/init/install-recovery.sh"],
  systemInfo: {
    kernel: "6.1.89-android14-gki",
    selinux: "Permissive",
    mountBase: "/mnt/ab12cd34ef567890",
    kasumiAvailable: true,
    kasumiStatus: 0,
    kasumiModules: ["playintegrityfix"],
    kasumiMismatch: false,
    hooks:
      "GET_FD: tracepoint(sys_enter/sys_exit)\npath: tracepoint(sys_enter)\nvfs_getattr,d_path,iterate_dir,vfs_getxattr: ftrace+kretprobe",
    features: {
      bitmask: 0x1c1e5,
      names: [
        "safe_rule_retire",
        "rule_bypass",
        "managed_hide",
        "mount_hide",
        "maps_spoof",
        "statfs_spoof",
        "kstat_spoof",
        "merge_dir",
        "overlay_xattr_hide",
        "selinux_fix",
        "quiesce",
      ],
    },
    mountStats: {
      total_mounts: 58,
      kasumi_mapped_paths: 12,
      successful_mounts: 58,
      tmpfs_mounts: 4,
      files_mounted: 29,
      dirs_mounted: 29,
      unclassified_mounts: 0,
      overlayfs_mounts: 5,
    },
    bootMount: {
      backends: { magic: { state: 'ok', module_symlinks_created: 11 }, overlay: { state: 'failed' }, kasumi: { state: 'ok' } },
      observed_backends: 3,
      failed_backends: 1,
    },
    detectedPartitions: [
      { name: "system", mount_point: "/system", fs_type: "erofs", is_read_only: true, exists_as_symlink: false },
      { name: "vendor", mount_point: "/vendor", fs_type: "erofs", is_read_only: true, exists_as_symlink: true },
      { name: "product", mount_point: "/product", fs_type: "erofs", is_read_only: true, exists_as_symlink: true },
      { name: "system_ext", mount_point: "/system_ext", fs_type: "erofs", is_read_only: true, exists_as_symlink: false },
    ],
  },
  userHideRules: ["/data/adb/magisk", "/sdcard/Download/advanced", "/system/app/EdXposed"],
  allRules: [
    { type: "HIDE", path: "/data/adb/magisk", isUserDefined: true },
    { type: "HIDE", path: "/sdcard/Download/advanced", isUserDefined: true },
    { type: "MERGE", path: "/system/etc", source: "/data/adb/modules/playintegrityfix/system/etc", isUserDefined: false },
    { type: "ADD", path: "/system/bin/keystore2", source: "/data/adb/modules/playintegrityfix/system/bin/keystore2", isUserDefined: false },
  ],
  lkmStatus: {
    loaded: true,
    builtin: false,
    autoload: true,
    kmi_override: "",
    detected_kmi: "android14-6.1",
    asset: "/data/adb/modules/kagami_mount_lab/kasumi/android14-6.1_arm64_kasumi_next_lkm.ko",
    last_error: "",
    unload: { attempted: false, quiesce_supported: true },
  },
  recovery: {
    boot_attempts: 0,
    max_attempts: 3,
    mounting_disabled: false,
  },
  logs: {
    system: `[INFO] Kagami daemon initialized\n[INFO] tmpfs backend selected\n[DEBUG] active modules: zygisk_next, playintegrityfix`,
    kernel: `[KAGAMIFS] protocol=14 feature_mask=0x1e5\n[KAGAMIFS] tracepoint hooks ready\n[KAGAMIFS] add hide rule /data/adb/magisk`,
  },
};

let mockCheckpoint = null;
let mockCheckpointVersion = 0;
function checkpointStatus(value) {
  objectResponse(value);
  if (typeof value.available !== "boolean" || !Array.isArray(value.changed_keys)
      || value.changed_keys.some(key => typeof key !== "string")
      || typeof value.revision !== "string"
      || (value.available ? !/^\d+:\d+$/.test(value.revision) : value.revision !== "" || value.changed_keys.length)) {
    throw new Error("Invalid configuration checkpoint response");
  }
  if (value.changes !== undefined && (!Array.isArray(value.changes)
      || value.changes.length !== value.changed_keys.length
      || value.changes.some((item, i) => !item || item.key !== value.changed_keys[i]
        || (item.current === undefined && item.saved === undefined)
        || [item.current, item.saved].some(v => v !== undefined && typeof v !== "string")))) {
    throw new Error("Invalid checkpoint value comparison");
  }
  return { ...(value.changes && { changes: value.changes }), available: value.available, changed_keys: value.changed_keys, revision: value.revision };
}
let previewSources = 'https://adaway.org/hosts.txt\nhttps://raw.githubusercontent.com/r-a-y/mobile-hosts/master/AdguardDNS.txt\nhttps://raw.githubusercontent.com/StevenBlack/hosts/master/hosts\nhttps://raw.githubusercontent.com/hagezi/dns-blocklists-legacy/main/hosts/pro.txt\nhttps://raw.githubusercontent.com/hagezi/dns-blocklists/main/rpz/tif.mini.txt';
const previewRules = { allow: "", deny: "" };
let previewHours = 24;
let previewDns = { profile: 'off', custom: ['', ''], applied: null, state: 'inactive' };
let previewHosts = { conflict: "", mode: "off", domains: "" };
function hostsLookupDomain(input) {
  const domain = String(input ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (domain.length > 253 || !domain.includes(".") || /^[.0-9]+$/.test(domain) ||
      !domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error("Enter a valid domain.");
  }
  return domain;
}

const mockApi = {
  async diagnosticLogging() { return false; },
  async inspectHostsDomain(input) { hostsLookupDomain(input); return { status: "not_ready", addresses: [] }; },
  async explainHostsDomain(input) { hostsLookupDomain(input); return null; },
  async openObscuraSettings() { throw new Error("Obscura settings require a supported Android ROM."); },
  async apkFiles() { return []; },

  async listWorkspaces() { return []; },
  async workspaceFixtureStatus() { return 'unverified'; },
  async listLaunchablePackages() { return ["com.example.browser"]; },
  async launchPackage() { throw new Error("Opening apps requires an Android device."); },
  async dnsStatus() { return previewDns; },
  async saveDnsProfile(profile, primary, secondary) {
    const args = dnsProfileArgs(profile, primary, secondary);
    previewDns = { ...previewDns, profile: args[0], custom: args[0] === 'custom' ? args.slice(1) : previewDns.custom };
  },
  async liveHosts() {},
  async hostsStatus() { return { conflict: previewHosts.conflict, mode: previewHosts.mode, live: "not_prepared", count: null, hours: previewHours, feeds: previewSources.split("\n").filter(Boolean).map(url => ({ url, stamp: 0 })) }; },
  async hostsHours(value) { previewHours = Number(value); },
  async hostsRules(kind, value) { if (value !== undefined) previewRules[kind] = value; return previewRules[kind]; },
  async readSources() { return previewSources; },
  async saveSources(value) { previewSources = value; },
  async refreshSources() {},
  async retrySource() {},
  async readHosts() { return previewHosts; },
  async saveHosts(mode, domains) { previewHosts = { conflict: "", mode, domains }; },
  async createCheckpoint() { mockCheckpoint = clone(mockState.config); mockCheckpointVersion++; },
  async inspectCheckpoint() {
    if (!mockCheckpoint) return { available: false, changed_keys: [], revision: "" };
    const keys = new Set([...Object.keys(mockCheckpoint), ...Object.keys(mockState.config)]);
    const changed_keys = [...keys].filter(key =>
      JSON.stringify(mockCheckpoint[key]) !== JSON.stringify(mockState.config[key])).sort();
    return { available: true, revision: `${mockCheckpointVersion}:${JSON.stringify(mockState.config)}`,
      changed_keys, changes: changed_keys.map(key => ({ key, current: JSON.stringify(mockState.config[key]),
        saved: JSON.stringify(mockCheckpoint[key]) })) };
  },
  async restoreCheckpoint(revision) {
    if (!mockCheckpoint || (await mockApi.inspectCheckpoint()).revision !== revision) throw new Error("No configuration checkpoint");
    mockState.config = clone(mockCheckpoint);
  },
  async getKasumiConflicts() { return { events: [] }; },
  async ackKasumiConflicts(sequence) { conflictSequence(sequence); },
  async getMeta() {
    return { ...MODULE_META, version: "Preview", module_id: "kagami_mount_lab", config_file: PATHS.CONFIG, log_file: PATHS.DEFAULT_LOG };
  },

  async loadConfig() {
    return { ...clone(mockState.config), __lkmAutoloadPresent: true };
  },

  async saveConfig(updates) {
    mockState.config = normalizeConfig({ ...normalizeConfig(mockState.config), ...configPatch(updates) });
    return { persisted: true, runtimeApplied: mockState.systemInfo.kasumiAvailable };
  },

  async getKasumiPolicy() {
    if (!mockState.systemInfo.kasumiAvailable) throw new Error("Kasumi Next is unavailable");
    const policy = normalizePolicy(mockState.config.policy);
    const flags = (policy.use_allow_uids ? 1 : 0) | (policy.use_deny_uids ? 2 : 0) |
      (policy.include_isolated_uids ? 4 : 0);
    return {
      enabled: true, owner: policy.owner,
      effective_owner: policy.owner === "auto" ? "kernelsu" : policy.owner,
      flags, use_allow_uids: policy.use_allow_uids, use_deny_uids: policy.use_deny_uids,
      include_isolated_uids: policy.include_isolated_uids,
      allow_uids: [...policy.allow_uids], deny_uids: [...policy.deny_uids],
      allow_count: policy.allow_uids.length, deny_count: policy.deny_uids.length,
      max_uid_count: 1024,
    };
  },

  async checkPolicyUid(uid) {
    if (!mockState.systemInfo.kasumiAvailable) throw new Error("Kasumi Next is unavailable");
    return evaluateMockPolicyUid(mockState.config.policy, uid, true, mockState.config.kasumi_enabled !== false);
  },

  async getHideSuggestions() {
    return [...new Set(clone(mockState.hideSuggestions || []))];
  },

  async scanModules() {
    return clone(mockState.modules);
  },

  async previewModuleBackends(id) {
    validModuleId(id);
    return Object.fromEntries(backendPreviewModes.map(mode => [
      mode, { backend: 'unknown', reason: 'config_unavailable' },
    ]));
  },

  async setModuleMode(id, mode, expected) {
    validModuleId(id);
    validMode(mode);
    const module = mockState.modules.find((item) => item.id === id);
    if (!module) throw new Error("Module not found");
    if (expected !== undefined && module.mode !== expected)
      throw new Error("Module mode changed. Refresh before saving.");
    module.mode = mode;
  },

  async setModuleBypass(id, bypass) {
    validModuleId(id);
    const module = mockState.modules.find(item => item.id === id);
    if (!module) throw new Error("Module not found");
    module.bypass = bypass;
  },

  async addModuleRule(id, path, mode, bypass = false) {
    validModuleId(id);
    validPath(path);
    validMode(mode, true);
    const module = mockState.modules.find((item) => item.id === id);
    if (!module) throw new Error("Module not found");
    const rule = module.rules.find((item) => item.path === path);
    if (rule) { rule.mode = mode; rule.bypass = bypass; }
    else module.rules.push({ path, mode, bypass });
  },

  async removeModuleRule(id, path) {
    validModuleId(id);
    validPath(path);
    const module = mockState.modules.find((item) => item.id === id);
    if (module) module.rules = module.rules.filter((item) => item.path !== path);
  },

  async checkConflicts() {
    return [];
  },

  async applyModuleRules(id) {
    validModuleId(id);
    const module = mockState.modules.find(item => item.id === id);
    return { applied: mockState.config.kasumi_enabled && module?.runtime?.backend === "kasumi" };
  },

  async syncPartitions() {
    return "sync completed";
  },

  async scanPartitionsFromModules() {
    return ["product", "system_ext", "vendor_dlkm"];
  },

  async getPartitionScan() {
    return { partitions: await this.scanPartitionsFromModules(), invalid: [] };
  },

  async readLogs(logPath = "system", lines = 1000) {
    if (!Number.isInteger(lines) || lines < 1 || lines > 10000) throw new Error("Invalid log line count");
    return (logPath === "kernel" ? mockState.logs.kernel : mockState.logs.system).split("\n").slice(-lines).join("\n");
  },

  async clearLogs() {
    mockState.logs.system = "";
  },

  async getStorageUsage() {
    return clone(mockState.storage);
  },

  async getSystemInfo() {
    return { ...clone(mockState.systemInfo), kasumiApiReachable: mockState.systemInfo.kasumiAvailable };
  },

  async featureDiagnostics() {
    const defs = [
      ['safe_rule_retire', 'enable_safe_rule_retire'], ['rule_bypass', 'enable_rule_bypass'],
      ['managed_hide', 'enable_managed_hide'], ['mount_hide', 'enable_mount_hide'],
      ['maps_spoof', 'enable_maps_spoof'], ['statfs_spoof', 'enable_statfs_spoof'],
      ['kstat_spoof', 'enable_kstat_spoof'], ['merge_dir', 'enable_merge_dir'],
      ['overlay_xattr_hide', 'enable_overlay_xattr_hide'], ['selinux_fix', 'enable_selinux_fix'],
      ['process_camo', 'enable_process_camo'], ['property_spoof', 'enable_property_spoof'],
      ['uname_spoof', 'enable_uname_spoof'], ['cmdline_spoof', 'enable_cmdline_spoof'],
      ['whiteout', 'enable_whiteout'], ['statx_override', 'enable_statx_override'],
      ['dpath_clean', 'enable_dpath_clean'],
      ['quiesce', 'enable_quiesce'], ['stealth', 'enable_stealth'],
    ];
    const available = mockState.systemInfo.kasumiAvailable;
    return {
      available,
      installed_mask: mockState.systemInfo.features.bitmask,
      enabled_mask: mockState.systemInfo.features.bitmask,
      features: defs.map(([id, key]) => {
        const configured = mockState.config[key] !== false;
        return { id, supported: available, configured, enabled: available && configured,
          status: !available ? 'unsupported' : configured ? 'ok' : 'disabled',
          evidence: 'Preview feature check' };
      }),
    };
  },

  async getEvasionProfile() {
    return clone(mockState.evasion);
  },

  async addCamoRule(uid, origComm, maskedComm) {
    const rule = validateCamoRule({ uid, origComm, maskedComm });
    const rules = mockState.evasion.camo;
    const index = rules.findIndex((item) => item.uid === rule.uid && item.origComm === rule.origComm);
    if (index === -1) rules.push(rule);
    else rules[index] = rule;
  },

  async removeCamoRule(uid, origComm) {
    const cleanUid = validateUid(uid);
    const cleanOrig = validateComm(origComm, 'Original comm');
    const index = mockState.evasion.camo.findIndex((item) => item.uid === cleanUid && item.origComm === cleanOrig);
    if (index === -1) throw new Error('Camouflage rule not found');
    mockState.evasion.camo.splice(index, 1);
  },

  async addPropertyRule(name, value, flags = 0) {
    const rule = validatePropertyRule({ name, value, flags });
    const rules = mockState.evasion.property;
    const index = rules.findIndex((item) => item.name === rule.name);
    if (index === -1) rules.push(rule);
    else rules[index] = rule;
  },

  async removePropertyRule(name) {
    const rules = mockState.evasion.property;
    const index = rules.findIndex((item) => item.name === name);
    if (index === -1) throw new Error('Property rule not found');
    rules.splice(index, 1);
  },

  async addWhiteoutRule(path) {
    const cleanPath = validateWhiteoutPath(normalizeRulePath(path, 255));
    if (!mockState.evasion.whiteouts.includes(cleanPath)) mockState.evasion.whiteouts.push(cleanPath);
  },

  async applyPropertyPreset() {
    for (const item of GENERAL_BUILD_PROPERTIES) {
      const rule = validatePropertyRule(item);
      const index = mockState.evasion.property.findIndex((entry) => entry.name === rule.name);
      if (index === -1) mockState.evasion.property.push(rule);
      else mockState.evasion.property[index] = rule;
    }
  },

  async removeWhiteoutRule(path) {
    const cleanPath = validateWhiteoutPath(path);
    const index = mockState.evasion.whiteouts.indexOf(cleanPath);
    if (index === -1) throw new Error('Whiteout rule not found');
    mockState.evasion.whiteouts.splice(index, 1);
  },

  async listRunningProcesses() {
    return [
      { pid: 1337, uid: 0, comm: "kagamid" },
      { pid: 4242, uid: 10123, comm: "com.example.bro" },
    ];
  },

  async listInstalledPackages() {
    return [
      { package: "com.example.browser", uid: 10123 },
      { package: "com.example.music", uid: 10142 },
    ];
  },

  async hotMount(moduleId) {
    if (!mockState.systemInfo.kasumiModules.includes(moduleId)) {
      mockState.systemInfo.kasumiModules.push(moduleId);
    }
  },

  async hotUnmount(moduleId) {
    mockState.systemInfo.kasumiModules = mockState.systemInfo.kasumiModules.filter((item) => item !== moduleId);
  },

  async getUserHideRules(details = false) {
    return details ? mockState.userHideRules.map(path => ({ path, bypass: mockState.hideBypasses?.[path] === true })) : clone(mockState.userHideRules);
  },

  async getAllRules() {
    if (!mockState.systemInfo.kasumiAvailable) throw new Error("Active rules are unavailable while Kasumi Next cannot be queried");
    const userSet = new Set(mockState.userHideRules);
    return clone(mockState.allRules).map((rule) => ({ ...rule, active: true, isUserDefined: rule.type === "HIDE" && userSet.has(rule.path) }));
  },

  async addUserHideRule(path, bypass = false) {
    const cleanPath = normalizeRulePath(path, 4095);
    mockState.hideBypasses ??= {};
    mockState.hideBypasses[cleanPath] = bypass;
    if (!mockState.userHideRules.includes(cleanPath)) {
      mockState.userHideRules.unshift(cleanPath);
      if (mockState.systemInfo.kasumiAvailable) mockState.allRules.unshift({ type: "HIDE", path: cleanPath, isUserDefined: true });
    }
    return { persisted: true };
  },

  async removeUserHideRule(path) {
    const cleanPath = normalizeRulePath(path, 4095);
    mockState.userHideRules = mockState.userHideRules.filter((item) => item !== cleanPath);
    if (mockState.systemInfo.kasumiAvailable) mockState.allRules = mockState.allRules.filter((item) => !(item.type === "HIDE" && item.path === cleanPath && item.isUserDefined));
    return { persisted: true };
  },

  async getLkmStatus() {
    return { valid: true, ...clone(mockState.lkmStatus) };
  },

  async lkmSetKmi(kmi) {
    if (typeof kmi !== "string" || !/^android\d+-\d+\.\d+$/.test(kmi)) throw new Error("Invalid KMI; expected android14-6.1 format");
    mockState.lkmStatus.kmi_override = kmi;
  },

  async lkmClearKmi() {
    mockState.lkmStatus.kmi_override = "";
  },

  async lkmLoad() {
    mockState.lkmStatus.loaded = true;
    mockState.systemInfo.kasumiAvailable = true;
    mockState.config.kasumi_available = true;
  },

  async lkmUnload() {
    mockState.lkmStatus.loaded = false;
    mockState.systemInfo.kasumiAvailable = false;
    mockState.config.kasumi_available = false;
    mockState.allRules = [];
  },

  async lkmSetAutoload(on) {
    if (typeof on !== "boolean") throw new Error("Autoload must be a boolean");
    mockState.lkmStatus.autoload = Boolean(on);
    mockState.config.lkm_autoload = on;
  },

  async getRecoveryStatus() {
    return clone(mockState.recovery);
  },

  async compareSuccessfulBoot() {
    return { schema: 1, status: "no_baseline" };
  },

  async resetRecovery() {
    mockState.recovery.boot_attempts = 0;
    mockState.recovery.mounting_disabled = false;
  },
};

const hostsCommand = "/system/bin/sh /data/adb/modules/kagami_mount_lab/hosts.sh";
const feedCommand = "/system/bin/sh /data/adb/modules/kagami_mount_lab/hosts-feeds.sh";
const workspaceCommand = "/system/bin/sh /data/adb/modules/kagami_mount_lab/workspaces.sh";
const dnsCommand = "/system/bin/sh /data/adb/modules/kagami_mount_lab/dns.sh";
const androidPackage = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/;
const launcherIntent = "-a android.intent.action.MAIN -c android.intent.category.LAUNCHER";
const apkCommand = "/system/bin/sh /data/adb/modules/kagami_mount_lab/apks.sh";
async function launchAndroidLinks(urls) {
  for (const url of urls) {
    try {
      const result = await exec(`/system/bin/am start --user current -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${shellEscape(url)}'`);
      const output = `${result.stdout}\n${result.stderr}`;
      // am can report an unresolved Activity while returning zero.
      if (result.errno === 0 && !/^\s*(?:Error\b|Exception\b|SecurityException\b)/im.test(output))
        return true;
    } catch (error) {
      // A timed-out launch can still succeed. Don't open a second Activity.
      if (error.outcomeUnknown) throw error;
    }
  }
  return false;
}

const realApi = {
  async inspectHostsDomain(input) {
    const domain = hostsLookupDomain(input);
    const { stdout } = await checkedExec(`${hostsCommand} inspect-domain '${domain}'`);
    const [status, ...addresses] = stdout.trim().split(/\r?\n/);
    if (!["not_ready", "not_listed", "blocked", "redirected", "mixed"].includes(status) ||
        addresses.length > 8 || addresses.some(ip => !/^[0-9a-f:.]{1,45}$/i.test(ip))) {
      throw new Error("Unexpected Hosts lookup result.");
    }
    return { status, addresses };
  },
  async explainHostsDomain(input) {
    const domain = hostsLookupDomain(input);
    const { stdout } = await checkedExec(`${hostsCommand} inspect-domain-why '${domain}'`, 10000);
    const [first, ...rows] = stdout.trim().split(/\r?\n/);
    if (["not_ready", "unverified"].includes(first) && !rows.length) return null;
    const reason = /^reason (allow|deny|manual|feed|none)$/.exec(first)?.[1];
    if (!reason || rows.length > 17) throw new Error("Invalid Hosts rule evidence");
    const sources = [];
    let stock = false;
    for (const row of rows) {
      if (row === "stock" && !stock) { stock = true; continue; }
      const match = /^feed (1[0-6]|[1-9]) ([A-Za-z0-9.-]{1,253})$/.exec(row);
      if (!match || sources.some(source => source.index === Number(match[1]))) throw new Error("Invalid Hosts feed evidence");
      sources.push({ index: Number(match[1]), host: match[2] });
    }
    return { reason, stock, sources };
  },
  async getAppearancePreferences() {
    const { stdout } = await checkedExec("/system/bin/sh /data/adb/modules/kagami_mount_lab/webui-appearance.sh get", 3000);
    const value = objectResponse(JSON.parse(stdout));
    for (const key of ["performance", "motion"]) {
      if (value[key] !== null && typeof value[key] !== "boolean") throw new Error("Invalid appearance preference.");
    }
    return { performance: value.performance, motion: value.motion };
  },
  async setAppearancePreference(key, value) {
    if (!["performance", "motion"].includes(key) || typeof value !== "boolean") {
      throw new Error("Invalid appearance preference.");
    }
    const flag = value ? "on" : "off";
    const { stdout } = await checkedExec(`/system/bin/sh /data/adb/modules/kagami_mount_lab/webui-appearance.sh set ${key} ${flag}`, 3000);
    if (stdout.trim() !== flag) throw new Error("Appearance preference was not saved.");
  },
  async diagnosticLogging(enabled) {
    const command = "/system/bin/sh /data/adb/modules/kagami_mount_lab/diagnostics.sh";
    if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("Invalid diagnostic logging setting.");
    const { stdout } = await checkedExec(enabled === undefined
      ? `${command} --logging-state` : `${command} --set-logging ${enabled ? "enabled" : "disabled"}`);
    const state = stdout.trim();
    if (!["enabled", "disabled"].includes(state) || (enabled !== undefined && (state === "enabled") !== enabled))
      throw new Error("Could not verify diagnostic logging status.");
    return state === "enabled";
  },
  async exportDiagnostics(summary = "") {
    const { stdout } = await checkedExec(`/system/bin/sh /data/adb/modules/kagami_mount_lab/diagnostics.sh '${shellEscape(sessionLog())}' '${frameSummary()}' '${shellEscape(hitchSummary())}' '${shellEscape(summary)}'`);
    const path = stdout.trim();
    const match = /^\/sdcard\/Download\/(kagami-diagnostics-\d{8}-\d{6}-[A-Za-z0-9]{6}\.txt)$/.exec(path);
    if (!match) throw new Error("The saved diagnostics file could not be verified.");
    return match[1];
  },
  async openObscuraSettings() {
    const service = await checkedExec("/system/bin/service check obscura");
    if (!/^Service obscura: found$/m.test(service.stdout.trim())) {
      throw new Error("This ROM does not expose the Obscura service.");
    }
    const result = await checkedExec("/system/bin/am start -W --user current -n com.android.settings/.SubSettings --es :settings:show_fragment com.android.settings.custom.obscura.ObscuraAppSettings");
    if (!/^Status: ok$/m.test(result.stdout) || /^Error:/m.test(result.stdout)) {
      throw new Error("Open Settings → System → Obscura on this ROM.");
    }
  },
  async apkFiles(pending) {
    const { stdout } = await checkedExec(`${apkCommand} ${pending ? "pending" : "downloads"}`);
    return stdout.split("\n").filter(Boolean);
  },
  async stageApk(name, remove) {
    await checkedExec(`${apkCommand} ${remove ? "remove" : "add"} '${shellEscape(name)}'`);
  },
  async listWorkspaces() { return workspaceList(await execJson(workspaceCommand + " list")); },
  async workspaceFixtureStatus() {
    const data = await execJson(PATHS.BINARY + " api workspace-fixture");
    return fixturePresets.includes(data?.published) ? data.published : 'unverified';
  },
  async workspaceAction(verb, alias, pkg) {
    if (!["create", "register", "select", "launch", "remove", "fixture"].includes(verb)) throw new Error("Unknown workspace action.");
    if (verb === "create" && typeof pkg !== "string") throw new Error("Enter the installed package name.");
    validateWorkspace(alias, verb === "create" ? pkg : undefined);
    const args = [verb, alias];
    if (verb === "create") args.push(pkg);
    if (verb === "remove") args.push("--confirm-delete-user");
    if (verb === "fixture") {
      if (!fixturePresets.includes(pkg)) throw new Error("Unknown fixture preset.");
      args.push(pkg);
    }
    if (!hasAsyncExec()) throw new Error("Workspace changes require a WebUI host with asynchronous execution.");
    const result = await exec(workspaceCommand + " " + args.map(arg => "'" + shellEscape(arg) + "'").join(" "), {}, 45000);
    if (result.errno !== 0) throw new Error(apiOutput(result) || "Android could not apply the workspace change.");
    return objectResponse(JSON.parse(result.stdout));
  },
  async listLaunchablePackages() {
    const { stdout } = await checkedExec(`cmd package query-activities --components --user current ${launcherIntent}`);
    const packages = stdout.split(/\r?\n/).map(line => line.trim().split("/"))
      .filter(parts => parts.length === 2 && androidPackage.test(parts[0])).map(parts => parts[0]);
    return [...new Set(packages)].sort();
  },
  async launchPackage(name) {
    if (typeof name !== "string" || !androidPackage.test(name) || name.trim() !== name) {
      throw new Error("Enter a valid Android package name.");
    }
    const result = await checkedExec(`am start -W --user current ${launcherIntent} -p '${name}'`);
    if (!/^Status: ok$/m.test(result.stdout.trim()) || /^Error:/m.test(result.stdout)) {
      throw new Error("Android could not open this app. Check its launcher and profile settings.");
    }
  },
  async openTelegram(username) {
    // Only the two project links may reach the native command bridge.
    if (!["tr1ckyscrappylab", "tr1ckyscrappyworks"].includes(username))
      throw new Error("Unknown Telegram link");
    const urls = [`tg://resolve?domain=${username}`, `https://t.me/${username}`];
    return launchAndroidLinks(urls);
  },
  async openAboutLink(url) {
    if (!isAboutLink(url)) throw new Error("Unknown project link");
    return launchAndroidLinks([url]);
  },
  async dnsStatus() {
    const { stdout } = await checkedExec(`${dnsCommand} read`);
    const status = parseDnsStatus(stdout);
    if (!status.applied) return status;
    const connection = await checkedExec(`${dnsCommand} connection`);
    return parseDnsStatus(stdout, connection.stdout);
  },
  async saveDnsProfile(profile, primary, secondary) {
    const args = dnsProfileArgs(profile, primary, secondary);
    await checkedExec(`${dnsCommand} save ${args.map(arg => "'" + shellEscape(arg) + "'").join(' ')}`);
  },
  async hostsStatus() {
    const feeds = () => checkedExec(`${feedCommand} status health-v3`);
    const settings = () => realApi.readHosts();
    const active = () => exec(`${hostsCommand} status`);
    // None of these reads depends on another. Wait for all three even on
    // failure so a queued save cannot overtake an outstanding read.
    const [feedInfo, { mode, conflict }, runtime] = hasAsyncExec()
      ? (await Promise.allSettled([feeds(), settings(), active()])).map(result => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        })
      : [await feeds(), await settings(), await active()];
    const [count, hours, ...rows] = feedInfo.stdout.trim().split("\n");
    const [reported, prepared, mounted] = (runtime.stdout || "").trim().split(/\s+/);
    const states = ["loaded", "unloaded", "interrupted", "not_prepared", "not_mounted", "unverified", "conflict", "busy"];
    const backend = value => ["overlay", "magic", "kasumi"].includes(value) ? value : null;
    const activeState = ["loaded", "unloaded", "interrupted"].includes(reported);
    const hasMount = backend(prepared) && backend(mounted);
    const live = runtime.errno === 0 && states.includes(reported) && (!activeState || hasMount)
      ? reported : "unverified";
    return { mode, conflict, live, prepared: backend(prepared), mounted: backend(mounted), count: /^\d+$/.test(count) ? Number(count) : null, hours: Number(hours), feeds: rows.flatMap(line => {
      const match = /^(\d+) (?:(\d+) (\d+) )?(?:(updated|unchanged|failed|unknown) (?:(timeout|network|http|invalid|disk|unknown) )?)?(https:\/\/[^\s]+)$/.exec(line);
      if (!match) return [];
      const [, timestamp, checked, succeeded, outcome, reason, url] = match;
      const time = value => {
        const parsed = Number(value);
        return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 8_640_000_000_000 ? parsed : 0;
      };
      return [{ stamp: time(timestamp), ...(checked && { checked: time(checked), succeeded: time(succeeded) }),
        url, ...(outcome && { outcome }), ...(outcome === "failed" && reason && { reason }) }];
    }) };
  },
  async liveHosts(action) {
    if (!["load", "unload"].includes(action)) throw new Error("Invalid live hosts action");
    await checkedExec(`${hostsCommand} ${action}`);
  },
  async hostsHours(value) { await checkedExec(`${feedCommand} schedule '${shellEscape(value)}'`); },
  async hostsRules(kind, value) {
    if (!["allow", "deny"].includes(kind)) throw new Error("Invalid domain list");
    return (await checkedExec(`${feedCommand} ${kind}${value === undefined ? "" : " '" + shellEscape(value) + "'"}`)).stdout.trim();
  },
  async readSources() { return (await checkedExec(`${feedCommand} list`)).stdout.trim(); },
  async saveSources(value) { await checkedExec(`${feedCommand} save '${shellEscape(value)}'`); },
  async refreshSources() { await checkedExec(`${feedCommand} refresh`); },
  async retrySource(url) { await checkedExec(`${feedCommand} retry '${shellEscape(url)}'`); },
  async readHosts() {
    const { stdout } = await checkedExec(`${hostsCommand} read`);
    const [header, mode, ...lines] = stdout.trimEnd().split("\n");
    if (!header.startsWith("provider=") || !["off", "overlay", "magic", "kasumi"].includes(mode)) throw new Error("Invalid hosts settings");
    return { conflict: header.slice(9), mode, domains: lines.join("\n") };
  },
  async saveHosts(mode, domains) {
    await checkedExec(`${hostsCommand} save '${shellEscape(mode)}' '${shellEscape(domains)}'`);
  },
  async createCheckpoint() { await checkedExec(`${PATHS.BINARY} config checkpoint`); },
  async inspectCheckpoint() {
    return checkpointStatus(await execJson(`${PATHS.BINARY} config checkpoint-diff`));
  },
  async restoreCheckpoint(revision) {
    if (typeof revision !== "string" || !/^\d+:\d+$/.test(revision)) throw new Error("Invalid checkpoint revision");
    await checkedExec(`${PATHS.BINARY} config restore-checkpoint ${revision}`);
  },
  async getKasumiConflicts() {
    const snapshot = objectResponse(await execJson(`${PATHS.BINARY} kasumi conflicts`));
    const events = arrayResponse(snapshot.events);
    if (events.length > 16) throw new Error("Invalid conflict snapshot");
    for (const event of events) {
      objectResponse(event);
      if (conflictSequence(event.sequence) === "0" || !Number.isInteger(event.kind) || typeof event.target !== "string") {
        throw new Error("Invalid conflict event");
      }
    }
    return { events };
  },
  async ackKasumiConflicts(sequence) {
    await checkedExec(`${PATHS.BINARY} kasumi ack-conflicts ${conflictSequence(sequence)}`);
  },
  async getMeta() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} api meta`));
    if (typeof data.version !== "string" || !data.version) throw new Error("The module version is unavailable");
    return { ...MODULE_META, ...data };
  },

  async loadConfig() {
    const raw = objectResponse(await execJson(`${PATHS.BINARY} config show`));
    return rememberMountPreferences({
      ...clone(DEFAULT_CONFIG),
      ...normalizeConfig(raw),
      __lkmAutoloadPresent: hasOwn(raw, "lkm_autoload"),
    }, raw);
  },

  async saveConfig(updates) {
    const patch = configPatch(updates);
    await checkedExec(`${PATHS.BINARY} config merge-json '${shellEscape(JSON.stringify(patch))}'`);
    try {
      const system = objectResponse(await execJson(`${PATHS.BINARY} api system`));
      if (typeof system.kasumi_available !== "boolean") throw new Error("The runtime availability response is invalid");
      if (system.kasumi_available) {
        try {
          await checkedExec(`${PATHS.BINARY} config apply`);
        } catch (error) {
          // Preserve the existing fail-closed control path, including when a
          // bridge timeout leaves the apply result unknown.
          try { await checkedExec(`${PATHS.BINARY} kasumi disable`); } catch (_cleanupError) { /* original error wins */ }
          throw error;
        }
      }
      return { persisted: true, runtimeApplied: system.kasumi_available };
    } catch (cause) {
      const error = configPersistedError(cause.message || "Configuration saved, but runtime application could not be confirmed");
      if (cause.outcomeUnknown) error.outcomeUnknown = true;
      throw error;
    }
  },

  async scanModules() {
    const data = await execJson(`${PATHS.BINARY} module list --include-inactive`);
    const modules = arrayResponse(Array.isArray(data) ? data : objectResponse(data).modules);
    return modules.map((item) => {
      objectResponse(item);
      validModuleId(item.id);
      const rules = arrayResponse(item.rules ?? []).map((rule) => {
        objectResponse(rule);
        if (typeof rule.path !== "string" || typeof rule.mode !== "string") throw new Error("Invalid module rule response");
        return { path: rule.path, mode: rule.mode, bypass: rule.bypass === true };
      });
      const runtime = moduleRuntime(item.runtime);
      if (item.native_only !== undefined && typeof item.native_only !== "boolean") {
        throw new Error("Invalid module payload classification");
      }
      return {
        id: item.id,
        name: item.name || item.id,
        version: item.version || "",
        author: item.author || "",
        description: item.description || "",
        mode: item.mode || "auto",
        pending: item.pending === true,
        ...(typeof item.disabled === "boolean" ? { disabled: item.disabled } : {}),
        skipMount: item.skip_mount === true,
        bypass: item.bypass === true,
        strategy: item.strategy || "unknown",
        runtime,
        nativeOnly: item.native_only ?? (runtime.backend === "native" || item.strategy === "native"),
        path: item.path || "",
        rules,
      };
    });
  },

  async previewModuleBackends(id) {
    validModuleId(id);
    return validateBackendPreviews(await execJson(
      `${PATHS.BINARY} module preview-backends '${shellEscape(id)}'`));
  },

  async setModuleMode(id, mode, expected) {
    validModuleId(id);
    validMode(mode);
    if (expected !== undefined) validMode(expected);
    await queueModuleWrite(async () => {
      const tail = expected === undefined ? "" : ` '${shellEscape(expected)}'`;
      const command = expected === undefined ? "set-mode" : "set-mode-if";
      await checkedExec(`${PATHS.BINARY} module ${command} '${shellEscape(id)}' '${shellEscape(mode)}'${tail}`);
      await this.verifyModule(id, module => module.mode === mode);
    });
  },

  async setModuleBypass(id, bypass) {
    validModuleId(id);
    await queueModuleWrite(async () => {
      await checkedExec(`${PATHS.BINARY} module set-bypass '${shellEscape(id)}' ${bypass ? 'on' : 'off'}`);
      await this.verifyModule(id, module => module.bypass === bypass);
    });
  },

  async addModuleRule(id, path, mode, bypass = false) {
    validModuleId(id);
    validPath(path);
    validMode(mode, true);
    await queueModuleWrite(async () => {
      await checkedExec(`${PATHS.BINARY} module add-rule '${shellEscape(id)}' '${shellEscape(path)}' '${shellEscape(mode)}'${bypass ? ' --bypass' : ''}`);
      await this.verifyModule(id, module => module.rules.some(rule => rule.path === path && rule.mode === mode && rule.bypass === bypass));
    });
  },

  async removeModuleRule(id, path) {
    validModuleId(id);
    validPath(path);
    await queueModuleWrite(async () => {
      await checkedExec(`${PATHS.BINARY} module remove-rule '${shellEscape(id)}' '${shellEscape(path)}'`);
      await this.verifyModule(id, module => module.rules.every(rule => rule.path !== path));
    });
  },

  async verifyModule(id, matches) {
    const module = (await this.scanModules()).find(item => item.id === id);
    if (!module || !matches(module)) throw new Error("Saved module settings do not match the requested change");
  },

  async applyModuleRules(id) {
    validModuleId(id);
    return queueModuleWrite(async () => {
      try {
        const result = objectResponse(await execJson(`${PATHS.BINARY} module apply '${shellEscape(id)}'`));
        if (typeof result.applied !== "boolean") throw new Error("Invalid module apply response");
        return result;
      } catch (error) {
        if (error.outcomeUnknown) {
          error.configPersisted = true;
          throw error;
        }
        throw configPersistedError(error.message);
      }
    });
  },

  async checkConflicts() {
    const validRow = item => item && typeof item.file === "string" &&
      Array.isArray(item.modules) && item.modules.length > 0 &&
      item.modules.every(id => typeof id === "string");
    let response;
    try {
      response = await execJson(`${PATHS.BINARY} module check-conflicts`, 10_000);
    } catch (error) {
      if (error.code === "BRIDGE_TIMEOUT") throw new Error("Conflict scan timed out after 10 seconds");
      throw error;
    }
    return arrayResponse(response).map((item) => {
      if (!validRow(item) || (item.descendants !== undefined &&
          (!Array.isArray(item.descendants) || !item.descendants.length ||
           item.descendants.some(child => !validRow(child) ||
             !child.file.startsWith(`${item.file}/`))))) {
        throw new Error("Invalid conflict response");
      }
      return item;
    });
  },

  async syncPartitions() {
    return (await checkedExec(`${PATHS.BINARY} config sync-partitions`)).stdout;
  },

  async scanPartitionsFromModules() {
    const output = await this.syncPartitions();
    const partitions = new Set();
    for (const line of output.split("\n")) {
      const match = line.match(/^Added partition:\s*(\S+)\s*$/);
      if (match) partitions.add(match[1]);
    }
    return [...partitions];
  },

  async getPartitionScan() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} config sync-partitions --json`));
    const partitions = arrayResponse(data.partitions), invalid = arrayResponse(data.invalid);
    if (partitions.some(name => typeof name !== "string" || !/^[A-Za-z0-9_.-]+$/.test(name) || name === "." || name === "..")
        || invalid.some(name => typeof name !== "string")) {
      throw new Error("Invalid partition scan response");
    }
    return { partitions: [...new Set(partitions)], invalid: [...new Set(invalid)] };
  },

  async readLogs(logPath = "system", lines = 1000) {
    if (!Number.isInteger(lines) || lines < 1 || lines > 10000) throw new Error("Invalid log line count");
    if (logPath === "kernel") {
      // Filtering on the JS side preserves dmesg's exit status; a shell
      // grep/tail pipeline used to turn permission failures into empty logs.
      const result = await checkedExec("dmesg");
      return result.stdout.split("\n").filter((line) => /kasumi|kagamifs/i.test(line)).slice(-lines).join("\n");
    }
    const target = !logPath || logPath === "system" ? PATHS.DEFAULT_LOG : logPath;
    validPath(target);
    return (await checkedExec(`tail -n ${lines} '${shellEscape(target)}'`)).stdout;
  },

  async clearLogs() {
    await checkedExec(`printf '' > '${shellEscape(PATHS.DEFAULT_LOG)}'`);
  },

  async getStorageUsage() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} api storage`));
    if (data.error) throw new Error(String(data.error));
    return {
      ...data,
      size: data.size || "-",
      used: data.used || "-",
      avail: data.avail || "-",
      percent: typeof data.percent === "number" ? data.percent : null,
      mode: data.mode || null,
    };
  },

  async featureDiagnostics() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} api feature-diagnostics`));
    if (typeof data.available !== 'boolean' || !Array.isArray(data.features)) {
      throw new Error('Invalid feature diagnostics response');
    }
    const features = data.features.map(item => {
      objectResponse(item);
      if (typeof item.id !== 'string' || typeof item.supported !== 'boolean' ||
          typeof item.configured !== 'boolean' || typeof item.enabled !== 'boolean' ||
          typeof item.status !== 'string' || typeof item.evidence !== 'string' ||
          !['ok', 'disabled', 'unsupported', 'unknown'].includes(item.status)) {
        throw new Error('Invalid feature diagnostics response');
      }
      return { id: item.id, supported: item.supported, configured: item.configured,
        enabled: item.enabled, status: item.status, evidence: item.evidence };
    });
    return { available: data.available, features };
  },

  async getSystemInfo() {
    const [systemData, mountData] = await Promise.all([
      execJson(`${PATHS.BINARY} api system`).then(objectResponse),
      execJson(`${PATHS.BINARY} kasumi version`).then(objectResponse),
    ]);
    if (typeof systemData.kasumi_available !== "boolean" || typeof mountData.protocol_mismatch !== "boolean") {
      throw new Error("Invalid Kasumi Next availability response");
    }
    const modules = arrayResponse(mountData.active_modules);
    if (modules.some((id) => typeof id !== "string")) throw new Error("Invalid active module response");
    return {
      kernel: typeof systemData.kernel === "string" ? systemData.kernel : "",
      androidVersion: androidVersion(systemData.android_version),
      selinux: systemData.selinux || "",
      mountBase: systemData.mount_base || mountData.mount_base || "",
      kasumiAvailable: systemData.kasumi_available,
      kasumiStatus: systemData.kasumi_status,
      kasumiModules: modules,
      kasumiMismatch: mountData.protocol_mismatch,
      kasumiApiReachable: typeof mountData.kasumi_available === "boolean" ? mountData.kasumi_available : null,
      kasumiExpectedApi: protocolVersion(mountData.protocol_version),
      kasumiKernelApi: protocolVersion(mountData.kernel_version),
      mismatchMessage: mountData.mismatch_message || "",
      hooks: systemData.hooks || "",
      features: systemData.features,
      mountStats: systemData.mountStats,
      bootMount: systemData.bootMount,
      detectedPartitions: systemData.detectedPartitions,
      backends: systemData.backends,
    };
  },

  async getKasumiPolicy() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} api policy`));
    if (data.ok === false) throw new Error(typeof data.err === "string" && data.err ? data.err : "Kasumi Next policy is unavailable");
    if (!POLICY_OWNERS.includes(data.owner) || typeof data.effective_owner !== "string") {
      throw new Error("Invalid Kasumi Next policy response");
    }
    const flags = objectResponse(data.flags || {});
    const uids = (value) => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.some((uid) => !Number.isInteger(uid) || uid < 1 || uid > 2147483647)) {
        throw new Error("Invalid Kasumi Next policy UID list");
      }
      return value;
    };
    const allow_uids = uids(data.allow_uids);
    const deny_uids = uids(data.deny_uids);
    return {
      enabled: data.enabled === true,
      owner: data.owner,
      effective_owner: data.effective_owner,
      flags: Number.isInteger(flags.bitmask) && flags.bitmask >= 0 ? flags.bitmask : 0,
      use_allow_uids: flags.use_allow_uids === true,
      use_deny_uids: flags.use_deny_uids === true,
      include_isolated_uids: flags.include_isolated_uids === true,
      allow_uids, deny_uids,
      allow_count: allow_uids.length, deny_count: deny_uids.length,
      max_uid_count: Number.isInteger(data.max_uid_count) && data.max_uid_count >= 0 ? data.max_uid_count : null,
    };
  },

  async checkPolicyUid(uid) {
    const cleanUid = validatePolicyUid(uid);
    const data = objectResponse(await execJson(`${PATHS.BINARY} api policy-check ${cleanUid}`));
    if (data.ok !== true) throw new Error("Kasumi Next live policy check is unavailable");
    if (data.uid !== cleanUid || !POLICY_SCOPES.includes(data.scope) ||
        !POLICY_OWNERS.includes(data.owner) || !POLICY_OWNERS.includes(data.effective_owner) ||
        typeof data.enabled !== "boolean" || typeof data.in_allow !== "boolean" ||
        typeof data.in_deny !== "boolean" || typeof data.provider_live !== "boolean" ||
        !Number.isInteger(data.provider_result) || data.provider_result < -1 || data.provider_result > 1) {
      throw new Error("Invalid Kasumi Next policy check response");
    }
    const flags = objectResponse(data.flags || {});
    return {
      uid: cleanUid, scope: data.scope, owner: data.owner, effective_owner: data.effective_owner,
      flags: Number.isInteger(flags.bitmask) && flags.bitmask >= 0 ? flags.bitmask : 0,
      enabled: data.enabled, in_allow: data.in_allow, in_deny: data.in_deny,
      provider_live: data.provider_live, provider_result: data.provider_result,
    };
  },

  async getHideSuggestions() {
    const values = arrayResponse(await execJson(`${PATHS.BINARY} hide suggest`));
    if (values.some((path) => typeof path !== "string" || !path.startsWith("/") || /[\0\r\n]/.test(path))) {
      throw new Error("Invalid hide suggestions response");
    }
    return [...new Set(values)];
  },

  async getEvasionProfile() {
    return normalizeEvasionProfile(objectResponse(await execJson(`${PATHS.BINARY} evasion show`)));
  },

  async addCamoRule(uid, origComm, maskedComm) {
    const rule = validateCamoRule({ uid, origComm, maskedComm });
    await checkedExec(`${PATHS.BINARY} evasion camo add ${rule.uid} '${shellEscape(rule.origComm)}' '${shellEscape(rule.maskedComm)}'`);
  },

  async removeCamoRule(uid, origComm) {
    const cleanUid = validateUid(uid);
    const cleanOrig = validateComm(origComm, 'Original comm');
    await checkedExec(`${PATHS.BINARY} evasion camo del ${cleanUid} '${shellEscape(cleanOrig)}'`);
  },

  async addPropertyRule(name, value, flags = 0) {
    const rule = validatePropertyRule({ name, value, flags });
    await checkedExec(`${PATHS.BINARY} evasion property add '${shellEscape(rule.name)}' '${shellEscape(rule.value)}' ${rule.flags}`);
  },

  async removePropertyRule(name) {
    const rule = validatePropertyRule({ name, value: '', flags: 0 });
    await checkedExec(`${PATHS.BINARY} evasion property del '${shellEscape(rule.name)}'`);
  },

  async addWhiteoutRule(path) {
    const cleanPath = validateWhiteoutPath(normalizeRulePath(path, 255));
    await checkedExec(`${PATHS.BINARY} evasion whiteout add '${shellEscape(cleanPath)}'`);
  },

  async removeWhiteoutRule(path) {
    const cleanPath = validateWhiteoutPath(path);
    await checkedExec(`${PATHS.BINARY} evasion whiteout del '${shellEscape(cleanPath)}'`);
  },

  async applyPropertyPreset() {
    await checkedExec(`${PATHS.BINARY} evasion property preset general`);
  },

  async listRunningProcesses() {
    const command = `for p in /proc/[0-9]*; do pid=\${p#/proc/}; comm=$(cat "$p/comm" 2>/dev/null) || continue; uid=$(stat -c %u "$p" 2>/dev/null) || continue; printf '%s %s %s\\n' "$pid" "$uid" "$comm"; done`;
    const result = await checkedExec(command, 10000);
    return parseProcessList(result.stdout);
  },

  async listInstalledPackages() {
    const result = await checkedExec('/system/bin/pm list packages -U', 10000);
    return parsePackageList(result.stdout);
  },

  async hotMount(moduleId) {
    validModuleId(moduleId);
    await checkedExec(`${PATHS.BINARY} module hot-mount '${shellEscape(moduleId)}'`);
  },

  async hotUnmount(moduleId) {
    validModuleId(moduleId);
    await checkedExec(`${PATHS.BINARY} module hot-unmount '${shellEscape(moduleId)}'`);
  },

  async getUserHideRules(details = false) {
    if (details) {
      return arrayResponse(await execJson(`${PATHS.BINARY} hide list --details`)).map(value => {
        const rule = typeof value === "string" ? { path: value, bypass: false } : objectResponse(value);
        validPath(rule.path);
        if (typeof rule.bypass !== "boolean") throw new Error("Invalid hide bypass flag");
        return { path: rule.path, bypass: rule.bypass };
      });
    }
    const paths = arrayResponse(await execJson(`${PATHS.BINARY} hide list`));
    if (paths.some((path) => typeof path !== "string" || !path.startsWith("/"))) throw new Error("Invalid saved hide rule response");
    return paths;
  },

  async getAllRules() {
    const status = objectResponse(await execJson(`${PATHS.BINARY} api system`));
    if (status.kasumi_available !== true) throw new Error("Active rules are unavailable while Kasumi Next cannot be queried");
    const [userRules, data] = await Promise.all([
      this.getUserHideRules(),
      execJson(`${PATHS.BINARY} kasumi list`),
    ]);
    const userSet = new Set(userRules);
    const rules = [];
    let enabled = true;
    for (const value of arrayResponse(data)) {
      const rule = objectResponse(value);
      if (typeof rule.type !== "string") throw new Error("Invalid active rule response");
      // The native CLI also returns protocol, enablement and feature metadata.
      // A disabled kernel can retain rules without applying them.
      if (rule.type === "KASUMI") {
        const state = /^Enabled:\s*([01])$/.exec(rule.args);
        if (state) enabled = state[1] === "1";
        continue;
      }
      if (!["ADD", "MERGE", "HIDE"].includes(rule.type)) continue;
      const path = rule.path ?? rule.target;
      if (typeof path !== "string" || !path.startsWith("/") ||
          (rule.type !== "HIDE" && (typeof rule.source !== "string" || !rule.source.startsWith("/")))) {
        throw new Error("Invalid active rule response");
      }
      rules.push({ ...rule, path, isUserDefined: rule.type === "HIDE" && userSet.has(path), active: true });
    }
    return enabled ? rules : [];
  },

  async addUserHideRule(path, bypass = false) {
    const cleanPath = normalizeRulePath(path, 4095);
    await checkedExec(`${PATHS.BINARY} hide add '${shellEscape(cleanPath)}'${bypass ? ' --bypass' : ''}`);
    if (!(await this.getUserHideRules(true)).some(rule => rule.path === cleanPath && rule.bypass === bypass)) {
      throw new Error("Saved hide rule does not match the requested change");
    }
    return { persisted: true };
  },

  async removeUserHideRule(path) {
    const cleanPath = normalizeRulePath(path, 4095);
    await checkedExec(`${PATHS.BINARY} hide remove '${shellEscape(cleanPath)}'`);
    if ((await this.getUserHideRules()).includes(cleanPath)) {
      throw new Error("Hide rule is still saved after removal");
    }
    return { persisted: true };
  },

  async getLkmStatus() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} api lkm`));
    if (typeof data.loaded !== "boolean" && data.builtin !== true) throw new Error("Invalid LKM status response");
    if (!data.loaded && (!data.builtin || data.available === false)) {
      data.nomount = await readNomountSetting();
      if (!data.last_error) {
        const log = await exec(`tail -n 800 '${PATHS.DEFAULT_LOG}' 2>/dev/null | awk '
          /\\[lkm\\] load requested/ { reason="" }
          /^loader: finit_module/ { reason=$0 }
          /\\[ERROR\\] \\[lkm\\]/ && !reason { reason=$0 }
          END { print substr(reason, 1, 400) }'`);
        data.last_error = log.stdout?.trim();
      }
    }
    return { ...data, valid: true,
      loaded: typeof data.loaded === "boolean" ? data.loaded : null,
      builtin: typeof data.builtin === "boolean" ? data.builtin : null,
      available: typeof data.available === "boolean" ? data.available : null,
      autoload: typeof data.autoload === "boolean" ? data.autoload : null,
      detected_kmi: detectedKmi(data.detected_kmi) || "",
      nomount: ["y", "m", "n"].includes(data.nomount) ? data.nomount : null,
      last_error: typeof data.last_error === "string" ? data.last_error.slice(0, 400) : "",
    };
  },

  async lkmSetKmi(kmi) {
    if (typeof kmi !== "string" || !/^android\d+-\d+\.\d+$/.test(kmi)) throw new Error("Invalid KMI; expected android14-6.1 format");
    await checkedExec(`${PATHS.BINARY} lkm set-kmi '${shellEscape(kmi)}'`);
  },

  async lkmClearKmi() {
    await checkedExec(`${PATHS.BINARY} lkm clear-kmi`);
  },

  async lkmLoad() {
    await checkedExec(`${PATHS.BINARY} lkm load`);
  },

  async lkmUnload() {
    await checkedExec(`${PATHS.BINARY} lkm unload`);
  },

  async lkmSetAutoload(on) {
    if (typeof on !== "boolean") throw new Error("Autoload must be a boolean");
    await checkedExec(`${PATHS.BINARY} lkm set-autoload ${on ? "on" : "off"}`);
  },

  async getRecoveryStatus() {
    const data = objectResponse(await execJson(`${PATHS.BINARY} recovery status`));
    if (typeof data.mounting_disabled !== "boolean" ||
        !Number.isInteger(data.boot_attempts) ||
        !Number.isInteger(data.max_attempts)) {
      throw new Error("Invalid recovery status response");
    }
    return {
      boot_attempts: data.boot_attempts,
      max_attempts: data.max_attempts,
      mounting_disabled: data.mounting_disabled,
    };
  },

  async compareSuccessfulBoot() {
    const cmd = "/system/bin/sh /data/adb/modules/kagami_mount_lab/boot-history.sh compare";
    return validateBootHistory(await execJson(cmd, 10000));
  },

  async resetRecovery() {
    await checkedExec(`${PATHS.BINARY} recovery reset`);
  },
};

for (const implementation of [mockApi, realApi]) {
  implementation.loadUserHideRules = implementation.getUserHideRules;
  implementation.loadAllRules = implementation.getAllRules;
}

export const api = runtimeMode === "mock" ? mockApi : realApi;
