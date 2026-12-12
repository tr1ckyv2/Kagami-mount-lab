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

export function parseOfflineReport(text) {
  if (typeof text !== 'string' || text.length > MAX_REPORT_LENGTH) return invalid();
  const input = JSON.parse(text);
  if (!object(input) || input.schema_version !== 1) return invalid();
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
  const { schema_version, elapsed_ms, kind, counts, complete, details_truncated } = report;
  const summary = { schema_version, kind, counts, elapsed_ms };
  return kind === 'kagami-module-inventory' ? { ...summary, complete, details_truncated, conflicts: [] } : summary;
}

// Only parsed reports reach this function. A missing target is evidence of a
// change only when both scans include the whole comparison scope.
export function compareOfflineReports(before, after) {
  if (!before || !after || before.kind !== after.kind || before.kind === RRO_KIND) return null;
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
  return { schema_version, kind: 'kagami-offline-comparison', report_kind, mode, counts, target_changes };
}
