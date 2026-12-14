/* SPDX-License-Identifier: MIT */
const current = resource => resource?.ready && !resource.error ? resource.data : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function bootTiming(resources) {
  const raw = current(resources.meta)?.boot_timing_ms;
  const valid = value => count(value) !== null && value <= 600000;
  if (!raw || !['apks', 'hosts', 'mount'].every(key => valid(raw[key]))) return null;
  const { apks, hosts, mount, scan } = raw;
  return { apks, hosts, mount, ...(valid(scan) && scan <= mount ? { scan } : {}) };
}

export function cleanupSample(result) {
  if (result?.state !== 'failed' || result.cleanup_incomplete !== true) return null;
  const evidence = result.cleanup_preview;
  const retained = count(evidence?.retained);
  const unmatched = count(evidence?.unmatched);
  return evidence?.status === 'journal_sampled' && retained !== null &&
    unmatched !== null && retained + unmatched > 0 && retained + unmatched <= 512
    ? { retained, unmatched } : null;
}

export function bootReport(resources, includePhase = false) {
  const recovery = current(resources.recovery);
  const timing = bootTiming(resources);
  const stage = current(resources.meta)?.mount_stage_result;
  const code = typeof stage === 'string' && /^(0|[1-9][0-9]{0,2})$/.test(stage) && Number(stage) <= 255 ? Number(stage) : null;
  const mountStatus = stage === 'running' ? 'running' : code === null ? 'unknown' : code === 0 ? 'completed' : 'failed';
  const recoveryStatus = recovery?.mounting_disabled === true ? 'paused' : recovery?.mounting_disabled === false ? 'monitoring' : 'unknown';
  const signals = [];
  if (recoveryStatus === 'paused') signals.push('protection_paused');
  if (mountStatus === 'failed') signals.push('mount_failed');
  const backends = current(resources.system)?.bootMount?.backends;
  if ([backends?.magic, backends?.overlay].some(result => result?.state === 'failed' && result.cleanup_incomplete === true)) {
    signals.push('cleanup_incomplete');
  }
  const cleanup = {};
  for (const backend of ['magic', 'overlay']) {
    const state = backends?.[backend];
    if (state?.state !== 'failed' || state.cleanup_incomplete !== true) continue;
    cleanup[backend] = cleanupSample(state);
  }
  if (resources.recovery?.error || resources.meta?.error) signals.push('snapshot_unavailable');
  const phase = current(resources.meta)?.mount_phase;
  const knownPhase = includePhase && ['start', 'prepare-apks', 'prepare-hosts', 'mount-all', 'mount-finished', 'controller-missing'].includes(phase);
  return { schema_version: 1, signals, mount_status: mountStatus, mount_exit_code: code,
    ...(knownPhase ? { mount_phase: phase } : {}),
    ...(timing ? { timing_ms: timing } : {}),
    ...(Object.keys(cleanup).length ? { cleanup_preview: cleanup } : {}),
    protection_status: recoveryStatus, unconfirmed_boots: count(recovery?.boot_attempts), threshold: count(recovery?.max_attempts) };
}
