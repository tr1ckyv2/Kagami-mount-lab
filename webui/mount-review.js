/* SPDX-License-Identifier: MIT */
export const MAX_REVIEW_ROWS = 8;

export function moduleConflictSummary(conflicts, id) {
  let count = 0;
  const rows = [];
  for (const item of conflicts) {
    const owns = item.modules.includes(id);
    const children = item.descendants || [];
    if (rows.length === MAX_REVIEW_ROWS) {
      if (owns || children.some(child => child.modules.includes(id))) count++;
      continue;
    }
    const paths = [];
    let matches = 0;
    if (owns) {
      matches = children.length;
      paths.push(...children.slice(0, MAX_REVIEW_ROWS));
    } else {
      for (const child of children) {
        if (!child.modules.includes(id)) continue;
        matches++;
        if (paths.length < MAX_REVIEW_ROWS) paths.push(child);
      }
    }
    if (!owns && !matches) continue;
    count++;
    rows.push({ file: item.file, modules: item.modules, descendants: paths, omitted: matches - paths.length });
  }
  return { count, rows };
}

export function mountReviewEvidence(module, system) {
  const runtime = module?.runtime;
  const observed = ['mounted', 'unmounted', 'partial'].includes(runtime?.state) && !runtime.error
    ? runtime.state : 'unknown';
  const boot = system?.ready && !system.error ? system.data?.bootMount?.backends?.kasumi?.state : null;
  return {
    observed,
    backend: observed === 'unknown' ? null : runtime.backend,
    boot: ['ok', 'skipped', 'failed'].includes(boot) ? boot : 'unknown',
  };
}

export const backendPreviewModes = Object.freeze(['auto', 'overlay', 'magic', 'none']);
const previewReasons = {
  metadata_unavailable: ['unknown'],
  config_unavailable: ['unknown'],
  capability_unavailable: ['unknown'],
  pending_update: ['unknown'],
  outside_scope: ['unknown'],
  recovery_paused: ['none'],
  module_inactive: ['none'],
  global_override: ['overlay', 'magic', 'none', 'native'],
  disabled: ['none'],
  no_partition_content: ['none', 'native'],
  direct_files: ['magic', 'none'],
  automatic: ['overlay', 'magic', 'none'],
  explicit: ['overlay', 'magic'],
  requested_unavailable: ['overlay', 'magic', 'none'],
};

export function validateBackendPreviews(value) {
  return Object.fromEntries(backendPreviewModes.map(mode => {
    const item = value?.[mode];
    if (typeof item?.reason !== 'string' || !Object.hasOwn(previewReasons, item.reason) ||
        !previewReasons[item.reason].includes(item.backend) ||
        (item.reason === 'explicit' && item.backend !== mode) ||
        (item.reason === 'requested_unavailable' && item.backend === mode)) {
      throw new Error('Invalid mount preview');
    }
    return [mode, { backend: item.backend, reason: item.reason }];
  }));
}

const labels = {
  "mountReview.title": "Review mount change",
  "mountReview.draft": "Saved: {saved}. Selected: {draft}. Changes to this mode are scheduled for the next boot.",
  "mountReview.selection": "Current-input preview: {backend}. {reason} This does not apply any mounts or predict whether the next boot will succeed.",
  "mountReview.selectionPending": "Checking the proposed backend…",
  "mountReview.selectionFailed": "The proposed backend could not be checked.",
  "mountReview.preview.metadata_unavailable": "The module metadata could not be verified.",
  "mountReview.preview.config_unavailable": "The current configuration could not be read.",
  "mountReview.preview.capability_unavailable": "The filesystem capabilities could not be checked.",
  "mountReview.preview.pending_update": "A staged update can change the result.",
  "mountReview.preview.outside_scope": "This preview only covers ordinary mount backends.",
  "mountReview.preview.recovery_paused": "Boot recovery currently pauses mounting.",
  "mountReview.preview.module_inactive": "A module status marker currently excludes these mounts.",
  "mountReview.preview.global_override": "The global backend setting overrides the selected module mode.",
  "mountReview.preview.disabled": "The selected mode disables Kagami mounting for this module.",
  "mountReview.preview.no_partition_content": "No mountable partition content was found.",
  "mountReview.preview.direct_files": "Automatic selection needs Magic Mount for direct partition files.",
  "mountReview.preview.automatic": "Automatic selection uses the enabled and available ordinary backends.",
  "mountReview.preview.explicit": "The requested backend is enabled and available to the planner.",
  "mountReview.preview.requested_unavailable": "The requested backend is unavailable or disabled, so the ordinary fallback applies.",
  "mountReview.evidence": "Module now: {observed}. Kasumi Next at this boot (all modules): {boot}. Neither result predicts the next boot.",
  "mountReview.conflicts": "{count} potential target conflict(s) in the current module files. These declarations do not determine which module wins.",
  "mountReview.noConflicts": "No target conflicts involving this module were found in the current scan.",
  "mountReview.more": "{count} more not shown.",
  "mountReview.scanUnavailable": "Target conflicts could not be checked. This is not a clean result.",
  "mountReview.observed.mounted": "Mounted",
  "mountReview.observed.partial": "Partially mounted",
  "mountReview.observed.unmounted": "Not mounted",
  "mountReview.observed.unknown": "Not verified",
  "mountReview.boot.ok": "Completed",
  "mountReview.boot.skipped": "Skipped",
  "mountReview.boot.failed": "Failed",
  "mountReview.boot.unknown": "Not recorded",
  "mountReview.import": "Open an offline Kasumi Next boot report",
  "mountReview.invalidImport": "Invalid or oversized boot report.",
  "mountReview.imported": "Imported evidence for boot {id} (not verified against this device): {applied} applied, {skipped} skipped, {failed} failed, {unknown} unverified.",
  "mountReview.unplanned": "This module is not in the imported plan.",
};

export function mountReviewLabel(translate, key, values = {}) {
  const translated = translate(key, values);
  return translated !== key ? translated : labels[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
}

export const MAX_BOOT_REVIEW_BYTES = 4 * 1024 * 1024;

const REPORT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const REPORT_REASONS = {
  applied: ['verified'],
  skipped: ['disabled', 'conflict', 'unsupported', 'not_attempted'],
  failed: ['io_error', 'permission_denied', 'verification_failed', 'timeout'],
  unknown: ['not_observed'],
};
const targetEncoder = new TextEncoder();

function validReportTarget(target) {
  if (typeof target !== 'string' || target.length > 4095 || !target.startsWith('/') ||
      /\p{C}/u.test(target) || targetEncoder.encode(target).length > 4095) return false;
  const parts = target.slice(1).split('/');
  return parts.length <= 128 && parts.every(part => part && part !== '.' && part !== '..');
}

export function importedModuleResult(text, id) {
  const report = JSON.parse(text);
  if (report?.schema !== 1 || report.kind !== 'mount-boot-result' ||
      typeof report.boot_id !== 'string' || !REPORT_ID.test(report.boot_id) ||
      typeof report.plan_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(report.plan_sha256) ||
      !Array.isArray(report.operations) || report.operations.length > 10000) throw new Error('Invalid boot report');
  const totals = { applied: 0, skipped: 0, failed: 0, unknown: 0 };
  const seen = new Set();
  const prioritized = { failed: [], unknown: [], skipped: [], applied: [] };
  let count = 0;
  for (const item of report.operations) {
    if (typeof item?.module !== 'string' || !REPORT_ID.test(item.module) ||
        !validReportTarget(item.target) || typeof item.state !== 'string' ||
        !Object.hasOwn(REPORT_REASONS, item.state) || !REPORT_REASONS[item.state].includes(item.reason)) {
      throw new Error('Invalid boot report row');
    }
    const key = item.module + ':' + item.target;
    if (seen.has(key)) throw new Error('Duplicate boot report row');
    seen.add(key);
    if (item.module !== id) continue;
    totals[item.state]++;
    count++;
    if (prioritized[item.state].length < MAX_REVIEW_ROWS) prioritized[item.state].push(item);
  }
  return { id: report.boot_id, count, totals, rows: Object.values(prioritized).flat().slice(0, MAX_REVIEW_ROWS) };
}
