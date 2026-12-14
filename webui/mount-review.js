/* SPDX-License-Identifier: MIT */
export const MAX_REVIEW_ROWS = 8;

export function moduleConflictSummary(conflicts, id) {
  let count = 0;
  const rows = [];
  for (const item of conflicts) {
    const owns = item.modules.includes(id);
    const children = item.descendants || [];
    if (!owns && !children.some(child => child.modules.includes(id))) continue;
    count++;
    if (rows.length === MAX_REVIEW_ROWS) continue;
    const paths = children.filter(child => owns || child.modules.includes(id));
    rows.push({ file: item.file, modules: item.modules, descendants: paths.slice(0, MAX_REVIEW_ROWS), omitted: Math.max(0, paths.length - MAX_REVIEW_ROWS) });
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

const labels = {
  "mountReview.title": "Review mount change",
  "mountReview.draft": "Saved: {saved}. Selected: {draft}. Changes to this mode are scheduled for the next boot.",
  "mountReview.evidence": "Module now: {observed}. Kasumi at this boot (all modules): {boot}. Neither result predicts the next boot.",
  "mountReview.conflicts": "{count} potential target conflict(s) in the current module files. This list does not determine which module wins or simulate the selected mode.",
  "mountReview.noConflicts": "No target conflicts involving this module were found in the current scan. The selected mode is not simulated.",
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
  "mountReview.import": "Open an offline Kasumi boot report",
  "mountReview.invalidImport": "Invalid or oversized boot report.",
  "mountReview.imported": "Imported evidence for boot {id} (not verified against this device): {applied} applied, {skipped} skipped, {failed} failed, {unknown} unverified.",
  "mountReview.unplanned": "This module is not in the imported plan.",
};

export function mountReviewLabel(translate, key, values = {}) {
  const translated = translate(key, values);
  return translated !== key ? translated : labels[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
}

export const MAX_BOOT_REVIEW_BYTES = 4 * 1024 * 1024;

export function importedModuleResult(text, id) {
  const report = JSON.parse(text);
  if (report?.schema !== 1 || report.kind !== 'mount-boot-result' ||
      typeof report.boot_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(report.boot_id) ||
      typeof report.plan_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(report.plan_sha256) ||
      !Array.isArray(report.operations) || report.operations.length > 10000) throw new Error('Invalid boot report');
  const totals = { applied: 0, skipped: 0, failed: 0, unknown: 0 };
  const seen = new Set();
  const rows = [];
  let count = 0;
  for (const item of report.operations) {
    if (item?.module !== id) continue;
    if (!Object.hasOwn(totals, item.state) || typeof item.target !== 'string' ||
        !item.target.startsWith('/') || item.target.length > 4095 || seen.has(item.target) ||
        typeof item.reason !== 'string' || !/^[a-z_]{1,32}$/.test(item.reason)) throw new Error('Invalid boot report row');
    seen.add(item.target);
    totals[item.state]++;
    count++;
    if (rows.length < MAX_REVIEW_ROWS) rows.push(item);
  }
  return { id: report.boot_id, count, totals, rows };
}
