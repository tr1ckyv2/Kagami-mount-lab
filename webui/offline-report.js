/* SPDX-License-Identifier: MIT */
export const MAX_REPORT_LENGTH = 1_000_000;
const inventoryKeys = ['modules', 'files', 'conflicts', 'skipped_symlinks', 'errors'];
const statuses = ['pass', 'fail', 'unmeasured'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const clean = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
const elapsed = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const invalid = () => { throw new Error('Invalid offline report'); };
const takeCounts = (value, keys) => {
  if (!object(value) || !keys.every(key => count(value[key]))) return invalid();
  return Object.fromEntries(keys.map(key => [key, value[key]]));
};

const RRO_KIND = 'kagami-rro-preflight';
function rroSummary(input) {
  const { declaration, observed, expected } = input;
  if (!['declared_rro', 'not_rro', 'invalid'].includes(declaration) ||
      !['enabled', 'disabled', 'unavailable', 'different_target', 'not_listed', 'unmeasured'].includes(observed) ||
      ![null, 'enabled', 'disabled'].includes(expected) ||
      (declaration !== 'declared_rro' && observed !== 'unmeasured')) return invalid();
  const comparable = expected !== null && !['unmeasured', 'not_listed'].includes(observed);
  const summary = { schema_version: 1, kind: RRO_KIND, declaration, observed, expected,
    comparison: comparable ? (expected === observed ? 'matches' : 'differs') : 'unmeasured' };
  if (declaration === 'declared_rro') {
    if (typeof input.target_name_declared !== 'boolean' || typeof input.resources_map_declared !== 'boolean') return invalid();
    summary.target_name_declared = input.target_name_declared;
    summary.resources_map_declared = input.resources_map_declared;
  }
  return summary;
}

export const KASUMI_SUPPORT_KIND = 'kasumi-next-support-summary';
export const KASUMI_PLAN_KIND = 'kasumi-next-plan-summary';
const kmiStatuses = ['candidate_found', 'asset_missing', 'ambiguous_asset', 'invalid_elf_header',
  'asset_size_limit', 'asset_integrity_failed', 'asset_unreadable'];
const deviceStatuses = [...kmiStatuses, 'unrecognized_kernel_release', 'unsupported_architecture',
  'unsupported_kmi_target', 'package_sha256_size_limit', 'package_sha256_mismatch'];
const reportStates = ['passed', 'failed', 'unmeasured'];
const qemuChecks = ['guest_init', 'fixture_read', 'guest_end', 'clean_shutdown', 'kernel_fault_scan'];
const packageChecks = ['package_sha256_check', 'vermagic_check'];
const arrayCount = (value, max) => Array.isArray(value) && value.length <= max ? value.length : invalid();
const boundedCount = (value, max) => count(value) && value <= max ? value : invalid();
const fixedChecks = (value, keys) => {
  if (!object(value) || !keys.every(key => reportStates.includes(value[key]))) return invalid();
  return Object.fromEntries(keys.map(key => [key, value[key]]));
};

const kmiLabel = /^android[0-9]{1,3}-[0-9]{1,3}\.[0-9]{1,3}$/;
const kmiProblems = kmiStatuses.slice(1);

function matrixAttention(rows, counts, total) {
  if (!Array.isArray(rows) || rows.length !== total - counts.candidate_found) return invalid();
  const remaining = {...counts};
  const seen = new Set();
  return rows.map(row => {
    if (!object(row) || typeof row.kmi !== 'string' || !kmiLabel.test(row.kmi) ||
        !kmiProblems.includes(row.status) || seen.has(row.kmi) || remaining[row.status] < 1) return invalid();
    remaining[row.status]--;
    seen.add(row.kmi);
    return { kmi: row.kmi, status: row.status };
  }).sort((a, b) => a.kmi.localeCompare(b.kmi));
}

const packageDiffKind = 'kasumi-kmi-package-diff';
const diffStates = ['unchanged', 'changed', 'added', 'removed', 'absent_both', 'unmeasured'];
const memberStates = ['verified_bytes', 'missing', 'ambiguous', 'size_limit', 'invalid_elf_header',
  'integrity_failed', 'unreadable'];

function kasumiPackageDiff(input) {
  if (input.schema !== 1 || input.runtime_load !== 'unmeasured' ||
      !Array.isArray(input.targets) || !input.targets.length || input.targets.length > 256) return invalid();
  const totals = Object.fromEntries(diffStates.map(key => [key, 0]));
  const seen = new Set();
  let regressed_targets = 0;
  const targets = input.targets.map(row => {
    const kmi = row?.kernel_kmi;
    const before = row?.before?.status, after = row?.after?.status;
    if (typeof kmi !== 'string' || !kmiLabel.test(kmi) || seen.has(kmi) ||
        !memberStates.includes(before) || !memberStates.includes(after)) return invalid();
    seen.add(kmi);
    const verifiable = status => status === 'verified_bytes' || status === 'missing';
    let allowed;
    if (!verifiable(before) || !verifiable(after)) allowed = ['unmeasured'];
    else if (before === 'missing') allowed = [after === 'missing' ? 'absent_both' : 'added'];
    else if (after === 'missing') allowed = ['removed'];
    else allowed = ['unchanged', 'changed'];
    if (!allowed.includes(row.difference)) return invalid();
    const regressed = before === 'verified_bytes' && after !== 'verified_bytes';
    if (Object.hasOwn(row, 'regressed') && row.regressed !== regressed) return invalid();
    totals[row.difference]++;
    regressed_targets += Number(regressed);
    return {kernel_kmi: kmi, difference: row.difference, before: {status: before},
      after: {status: after}, regressed};
  }).sort((a, b) => a.kernel_kmi.localeCompare(b.kernel_kmi));
  const counts = takeCounts(input.counts, diffStates);
  if (diffStates.some(key => counts[key] !== totals[key]) ||
      (Object.hasOwn(input, 'regressed_targets') && input.regressed_targets !== regressed_targets)) return invalid();
  return {schema: 1, kind: packageDiffKind, runtime_load: 'unmeasured', counts, targets, regressed_targets};
}

function kasumiSupportSummary(input) {
  if (input.schema !== 1 || input.evidence !== 'supplied_offline_reports' ||
      input.kasumi_runtime !== 'unmeasured' || input.android_device_compatibility !== 'unmeasured' ||
      (input.package === null && input.stock_arm64_qemu === null)) return invalid();
  let pkg = null, qemu = null;
  if (input.package !== null) {
    const p = input.package;
    if (!object(p)) return invalid();
    if (p.scope === 'matrix') {
      const counts = takeCounts(p.counts, kmiStatuses);
      const total = Object.values(counts).reduce((n, value) => n + value, 0);
      if (total < 1 || total > 256 || p.status !==
          (counts.candidate_found === total ? 'matrix_complete' : 'matrix_incomplete')) return invalid();
      pkg = { scope: 'matrix', status: p.status, counts, checks: fixedChecks(p.checks, packageChecks) };
      if (Object.hasOwn(p, 'attention')) pkg.attention = matrixAttention(p.attention, counts, total);
    } else if (p.scope === 'device_label') {
      if (!deviceStatuses.includes(p.status) || (p.kmi !== null &&
          (typeof p.kmi !== 'string' || !kmiLabel.test(p.kmi)))) return invalid();
      const checks = fixedChecks(p.checks, [...packageChecks, 'label_match', 'elf_header', 'crc_integrity']);
      if (p.status === 'candidate_found' &&
          (p.kmi === null || checks.label_match !== 'passed' || checks.elf_header !== 'passed')) return invalid();
      pkg = { scope: 'device_label', status: p.status, kmi: p.kmi, checks };
    } else return invalid();
  }
  if (input.stock_arm64_qemu !== null) {
    const q = input.stock_arm64_qemu;
    if (!object(q) || !['passed', 'failed'].includes(q.status)) return invalid();
    const checks = fixedChecks(q.checks, qemuChecks);
    if (q.status === 'passed' && Object.values(checks).some(value => value !== 'passed')) return invalid();
    qemu = { status: q.status, checks };
  }
  return { schema: 1, kind: KASUMI_SUPPORT_KIND, evidence: 'supplied_offline_reports',
    package: pkg, stock_arm64_qemu: qemu, kasumi_runtime: 'unmeasured', android_device_compatibility: 'unmeasured' };
}

function kasumiPlanSummary(input) {
  if (input.schema !== 1 || input.live_mounts !== 'not_inspected') return invalid();
  const operation_count = boundedCount(input.operation_count, 10000);
  const normalized = input.kind === KASUMI_PLAN_KIND;
  const sizes = normalized ? boundedCount : arrayCount;
  const exact = sizes(input.exact_conflicts, operation_count);
  const ancestors = sizes(input.file_ancestor_conflicts, operation_count);
  const status = exact || ancestors ? 'conflicts_found' : 'no_declared_conflicts';
  if (input.status !== status) return invalid();
  let comparison = null;
  if (input.comparison !== undefined && input.comparison !== null) {
    const c = input.comparison;
    if (!object(c)) return invalid();
    comparison = { new: sizes(c.new, operation_count), changed: sizes(c.changed, operation_count),
      resolved: sizes(c.resolved, 20000), unchanged: boundedCount(c.unchanged, 20000) };
  }
  const regressions = input.regressions == null ? null : sizes(input.regressions, exact + ancestors);
  let declaration_delta;
  if (Object.hasOwn(input, 'declaration_delta')) {
    const delta = input.declaration_delta;
    if (!object(delta) || comparison === null) return invalid();
    const added = boundedCount(delta.added, operation_count);
    const removed = boundedCount(delta.removed, 10000);
    if (delta.equal !== (added === 0 && removed === 0)) return invalid();
    declaration_delta = { added, removed, equal: delta.equal };
  }
  return { schema: 1, kind: KASUMI_PLAN_KIND, status, operation_count,
    exact_conflicts: exact, file_ancestor_conflicts: ancestors, comparison, regressions,
    ...(declaration_delta ? { declaration_delta } : {}),
    live_mounts: 'not_inspected' };
}

export function parseOfflineReport(text) {
  if (typeof text !== 'string' || text.length > MAX_REPORT_LENGTH) return invalid();
  const input = JSON.parse(text);
  if (!object(input)) return invalid();
  if (input.kind === packageDiffKind) return kasumiPackageDiff(input);
  if (input.evidence === 'supplied_offline_reports' || input.kind === KASUMI_SUPPORT_KIND) {
    return kasumiSupportSummary(input);
  }
  if (input.kind === KASUMI_PLAN_KIND || (input.kind === undefined && input.live_mounts === 'not_inspected')) {
    return kasumiPlanSummary(input);
  }
  if (input.schema_version !== 1) return invalid();
  if (input.kind === RRO_KIND) return rroSummary(input);
  if (!elapsed(input.elapsed_ms)) return invalid();
  const base = { schema_version: 1, elapsed_ms: input.elapsed_ms };
  if (input.kind === 'kagami-module-inventory') {
    const counts = takeCounts(input.counts, inventoryKeys);
    if (typeof input.complete !== 'boolean' || typeof input.details_truncated !== 'boolean' ||
        (input.complete && counts.errors) || !Array.isArray(input.conflicts) ||
        input.conflicts.length > 200 || input.conflicts.length > counts.conflicts) return invalid();
    const seen = new Set();
    const conflicts = input.conflicts.map(entry => {
      if (!object(entry) || !clean(entry.target, 1536) || !entry.target.startsWith('/') || seen.has(entry.target) ||
          !Array.isArray(entry.modules) || entry.modules.length < 2 ||
          entry.modules.length > Math.min(counts.modules, 32) ||
          !entry.modules.every(name => typeof name === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(name)) ||
          new Set(entry.modules).size !== entry.modules.length) return invalid();
      seen.add(entry.target);
      return { target: entry.target, modules: entry.modules.slice() };
    });
    return { ...base, kind: input.kind, counts, complete: input.complete, details_truncated: input.details_truncated, conflicts };
  }
  const kind = 'kagami-source-health-summary';
  if (input.kind === kind) return { ...base, kind, counts: takeCounts(input.counts, statuses) };
  if (input.kind !== undefined || !Array.isArray(input.checks) || input.checks.length > 1000) return invalid();
  const counts = Object.fromEntries(statuses.map(key => [key, 0]));
  for (const check of input.checks) {
    if (!object(check) || !statuses.includes(check.status)) return invalid();
    counts[check.status]++;
  }
  return { ...base, kind, counts };
}

export function redactOfflineReport(report) {
  if (report.kind === RRO_KIND) return rroSummary(report);
  if (report.kind === packageDiffKind) return kasumiPackageDiff(report);
  if (report.kind === KASUMI_SUPPORT_KIND) return kasumiSupportSummary(report);
  if (report.kind === KASUMI_PLAN_KIND) return kasumiPlanSummary(report);
  const { schema_version, elapsed_ms, kind, counts, complete, details_truncated } = report;
  const summary = { schema_version, kind, counts, elapsed_ms };
  return kind === 'kagami-module-inventory' ? { ...summary, complete, details_truncated, conflicts: [] } : summary;
}

const difference = (before, after) => ({ before, after, delta: after - before });

function compareKasumiSummaries(before, after) {
  const counts = {}, checks = {};
  const result = { schema_version: 1, report_kind: before.kind, mode: 'kasumi-summary', counts,
    checks, changes: null };
  if (before.kind === KASUMI_PLAN_KIND) {
    for (const key of ['operation_count', 'exact_conflicts', 'file_ancestor_conflicts', 'regressions']) {
      if (before[key] !== null && after[key] !== null) counts[key] = difference(before[key], after[key]);
    }
    return result;
  }
  const a = before.package, b = after.package;
  const samePackageScope = a && b && a.scope === b.scope &&
    (a.scope === 'matrix' || (a.kmi !== null && a.kmi === b.kmi));
  const pair = (before, after) => ({ before, after });
  if (samePackageScope) {
    checks.package = pair(a.status, b.status);
    for (const key of packageChecks) {
      checks[key] = pair(a.checks[key], b.checks[key]);
    }
    if (a.scope === 'matrix') {
      counts.candidate_found = difference(a.counts.candidate_found, b.counts.candidate_found);
    }
  }
  if (before.stock_arm64_qemu && after.stock_arm64_qemu) {
    checks.qemu = pair(before.stock_arm64_qemu.status, after.stock_arm64_qemu.status);
  }
  return Object.keys(checks).length ? result : null;
}

// Only parsed reports reach this function. A missing target is evidence of a
// change only when both scans include the whole comparison scope.
export function compareOfflineReports(before, after) {
  if (!before || !after || before.kind !== after.kind) return null;
  if (before.kind === KASUMI_SUPPORT_KIND || before.kind === KASUMI_PLAN_KIND) {
    return compareKasumiSummaries(before, after);
  }
  if (!['kagami-module-inventory', 'kagami-source-health-summary'].includes(before.kind)) return null;
  const inventory = before.kind === 'kagami-module-inventory';
  const complete = !inventory || (before.complete && after.complete);
  const counts = Object.fromEntries(Object.keys(before.counts).map(key => [key, {
    before: before.counts[key],
    after: after.counts[key],
    delta: complete ? after.counts[key] - before.counts[key] : null,
  }]));
  const fullDetails = report => !report.details_truncated && report.conflicts.length === report.counts.conflicts;
  const comparison = { schema_version: 1, report_kind: before.kind, mode: complete ? 'counts' : 'partial', counts, changes: null };
  if (!complete || !inventory || !fullDetails(before) || !fullDetails(after)) return comparison;

  const oldTargets = new Map(before.conflicts.map(entry => [entry.target, entry.modules]));
  const newTargets = new Map(after.conflicts.map(entry => [entry.target, entry.modules]));
  const changes = { added: [], resolved: [], changed: [] };
  for (const target of [...new Set([...oldTargets.keys(), ...newTargets.keys()])].sort()) {
    const oldModules = oldTargets.get(target);
    const newModules = newTargets.get(target);
    if (!oldModules) changes.added.push({ target, modules: newModules });
    else if (!newModules) changes.resolved.push({ target, modules: oldModules });
    else if (oldModules.length !== newModules.length || oldModules.some(name => !newModules.includes(name))) {
      changes.changed.push({ target, before: oldModules, after: newModules });
    }
  }
  return { ...comparison, mode: 'details', changes };
}

export function redactOfflineComparison(comparison) {
  const { schema_version, report_kind, mode, counts, changes } = comparison;
  const target_changes = changes ? Object.fromEntries(Object.entries(changes).map(([kind, rows]) => [kind, rows.length])) : null;
  return { schema_version, kind: 'kagami-offline-comparison', report_kind, mode, counts, target_changes,
    ...(mode === 'kasumi-summary' ? { checks: comparison.checks } : {}) };
}
