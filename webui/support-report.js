/* SPDX-License-Identifier: MIT */
import { bootTiming } from './boot-report.js';

const checked = resource => resource?.ready && !resource.loading && !resource.error ? resource.data : null;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 256 ? value : null;
const reasonKeys = ['timeout', 'network', 'http', 'invalid', 'disk', 'unknown'];
const diffKeys = ['unchanged', 'changed', 'added', 'removed', 'absent_both', 'unmeasured'];

function hostsSummary(hosts) {
  if (!Array.isArray(hosts?.feeds) || hosts.feeds.length > 16) return null;
  const failures_by_reason = Object.fromEntries(reasonKeys.map(key => [key, 0]));
  let failed_cached = 0, failed_no_cache = 0;
  for (const feed of hosts.feeds) {
    if (feed?.outcome !== 'failed') continue;
    failures_by_reason[reasonKeys.includes(feed.reason) ? feed.reason : 'unknown']++;
    if (Number.isSafeInteger(feed.stamp) && feed.stamp > 0) failed_cached++;
    else failed_no_cache++;
  }
  return { sources: hosts.feeds.length, failures_by_reason, failed_cached, failed_no_cache };
}

function kmiSummary(report) {
  if (report?.kind === 'kasumi-kmi-package-diff' && report.runtime_load === 'unmeasured') {
    const counts = Object.fromEntries(diffKeys.map(key => [key, count(report.counts?.[key])]));
    const regressed_targets = count(report.regressed_targets);
    if (regressed_targets !== null && Object.values(counts).every(value => value !== null)) {
      return { scope: 'package_comparison', runtime_load: 'unmeasured', counts, regressed_targets };
    }
  }
  const pkg = report?.package;
  if (report?.kind === 'kasumi-next-support-summary' && report.kasumi_runtime === 'unmeasured' &&
      pkg?.scope === 'matrix' && ['matrix_complete', 'matrix_incomplete'].includes(pkg.status)) {
    const inspected = count(pkg.counts?.candidate_found);
    const unavailable = Array.isArray(pkg.attention) ? count(pkg.attention.length) : null;
    if (inspected !== null) return { scope: 'matrix', status: pkg.status,
      runtime_load: 'unmeasured', candidates: inspected, unavailable };
  }
  return null;
}

export function supportReport(resources, offlineReport) {
  const system = checked(resources.system);
  const backend = key => {
    const result = system?.bootMount?.backends?.[key];
    if (!['ok', 'failed', 'skipped'].includes(result?.state)) return null;
    const preview = result.cleanup_preview;
    const bounded = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000;
    const cleanup = result.state === 'failed' && result.cleanup_incomplete === true &&
      preview?.status === 'journal_sampled' && bounded(preview.retained) && bounded(preview.unmatched)
      ? { status: 'journal_sampled', retained: preview.retained, unmatched: preview.unmatched } : null;
    return { state: result.state, ...(cleanup ? { cleanup } : {}), ...(result.state === 'failed' && result.cleanup_incomplete === true
      ? { reason: 'cleanup_incomplete' } : {}) };
  };
  return {
    schema: 1, kind: 'kagami-support-summary',
    timing_ms: checked(resources.meta) ? bootTiming(resources) : null,
    backends: { magic: backend('magic'), overlay: backend('overlay') },
    hosts: hostsSummary(checked(resources.hosts)), offline_kmi: kmiSummary(offlineReport),
  };
}
