/* SPDX-License-Identifier: MIT */
const current = resource => resource?.ready && !resource.error && !resource.loading ? resource.data : null;
export const protocolVersion = value => Number.isInteger(value) && value > 0 && value <= 65535 ? value : null;
export const detectedKmi = value => typeof value === 'string' && /^android\d{1,3}-\d{1,3}\.\d{1,3}$/.test(value) ? value : null;
export const androidVersion = value => typeof value === 'string' && /^\d{1,3}(\.\d{1,3}){0,2}$/.test(value) ? value : null;

export const linkKey = {
  checking: 'ui.loading', stale: 'kernelDiag.stale', unknown: 'ui.unverified',
  connected: 'engineLink.connected', unreachable: 'engineLink.unreachable',
  mismatch: 'status.kasumiMismatch', inactive: 'engineLink.inactive', 'load-failed': 'kernelDiag.loadFailed',
};
export const moduleKey = { unknown: 'ui.unverified', builtin: 'ui.builtin',
  loaded: 'kasumi.lkm.loaded', 'not-loaded': 'kasumi.lkm.notLoaded' };

export function kernelDiagnostics(resources, telemetry = {}) {
  const sys = resources.system;
  const mod = resources.lkm;
  const system = current(sys);
  const lkm = current(mod);
  const controllerApi = protocolVersion(system?.kasumiExpectedApi);
  const kernelApi = protocolVersion(system?.kasumiKernelApi);
  const mismatch = system?.kasumiMismatch === true || (controllerApi !== null && kernelApi !== null && controllerApi !== kernelApi);
  const availability = lkm?.builtin === true ? 'builtin' : lkm?.loaded === true ? 'loaded' : lkm?.loaded === false ? 'not-loaded' : 'unknown';
  const loadFailed = availability === 'not-loaded' && typeof lkm.last_error === 'string' && Boolean(lkm.last_error.trim());
  const checking = Boolean(sys?.loading || mod?.loading);
  const stale = Boolean((sys?.error && sys.ready) || (mod?.error && mod.ready));
  const reachable = typeof system?.kasumiApiReachable === 'boolean' ? system.kasumiApiReachable : null;
  const protocol = mismatch ? 'mismatch' : reachable === true && controllerApi !== null && controllerApi === kernelApi ? 'compatible' : 'unknown';
  const link = checking ? 'checking' : mismatch ? 'mismatch' : stale ? 'stale'
    : reachable === true && system.kasumiAvailable === true ? 'connected'
      : loadFailed ? 'load-failed' : reachable === false && ['loaded', 'builtin'].includes(availability) ? 'unreachable'
        : reachable === false && system?.kasumiAvailable === false && availability === 'not-loaded' ? 'inactive' : 'unknown';
  const freshness = checking ? 'checking' : stale ? 'stale' : system && lkm ? 'current' : 'unknown';
  const error = mismatch ? 'protocol' : sys?.error || mod?.error ? 'query' : loadFailed ? 'load' : system && lkm ? 'none' : 'unknown';
  // This is evidence about the status query only, not a claim about mounts
  // or about any other read-only/ mutating command being supported.
  const statusQuery = checking || stale || !system ? 'unmeasured'
    : protocol === 'mismatch' ? 'incompatible'
      : protocol === 'compatible' && link === 'connected' ? 'observed'
        : reachable === false ? 'unavailable' : 'unmeasured';
  return {
    link, availability, protocol, freshness, error, statusQuery,
    reachable, controllerApi, kernelApi,
    loaded: lkm?.loaded ?? null, builtin: lkm?.builtin ?? null, autoload: lkm?.autoload ?? null,
    kmi: detectedKmi(lkm?.detected_kmi), nomount: ['y', 'm', 'n'].includes(lkm?.nomount) ? lkm.nomount : null,
    localLoadError: loadFailed ? lkm.last_error.slice(0, 400) : null,
    kernel: typeof system?.kernel === 'string' ? system.kernel.slice(0, 180) : null,
    android: androidVersion(system?.androidVersion),
    lastCheckedAt: telemetry.lastCheckedAt ?? null, lastSuccessfulAt: telemetry.lastSuccessfulAt ?? null,
    responseTimeMs: telemetry.responseTimeMs ?? null, consecutiveFailures: telemetry.consecutiveFailures ?? 0,
    connectionErrors: telemetry.connectionErrors ?? 0, protocolErrors: telemetry.protocolErrors ?? 0,
    configReadErrors: telemetry.configReadErrors ?? 0,
  };
}

export function observeKernelCheck(previous, resources, accepted, duration, now = new Date().toISOString()) {
  const configFailed = accepted.includes('config') && Boolean(resources.config?.error);
  const count = (value, add) => Math.min(9999, (value ?? 0) + Number(add));
  if (!accepted.some(name => name === 'system' || name === 'lkm')) {
    return configFailed ? { ...previous, configReadErrors: count(previous.configReadErrors, true) } : previous;
  }
  const model = kernelDiagnostics(resources);
  const checkedConnection = accepted.includes('system');
  const failed = checkedConnection && ['stale', 'unknown', 'unreachable', 'mismatch', 'load-failed'].includes(model.link);
  // These count observations, not loader invocations. A failed load with
  // no API response is a connection failure, not evidence of a version mismatch.
  const connectionFailed = Boolean(resources.system?.error) || model.link === 'unreachable'
    || (model.link === 'load-failed' && model.reachable === false);
  const next = {
    lastCheckedAt: now,
    lastSuccessfulAt: checkedConnection && model.link === 'connected' ? now : previous.lastSuccessfulAt ?? null,
    responseTimeMs: Math.max(0, Math.min(999999, Math.round(duration))),
    consecutiveFailures: checkedConnection ? (failed ? Math.min(9999, (previous.consecutiveFailures ?? 0) + 1) : 0) : previous.consecutiveFailures ?? 0,
    connectionErrors: count(previous.connectionErrors, checkedConnection && connectionFailed),
    protocolErrors: count(previous.protocolErrors, checkedConnection && model.protocol === 'mismatch'),
    configReadErrors: count(previous.configReadErrors, configFailed),
    history: previous.history ?? [],
  };
  const sample = { link: model.link, protocol: model.protocol, at: now };
  const last = next.history.at(-1);
  if (sample.link !== last?.link || sample.protocol !== last?.protocol) next.history = [...next.history.slice(-7), sample];
  return next;
}

// Fixed fields only; deliberately no release strings, log snippets or error messages.
export function kernelDiagnosticSummary(resources, telemetry) {
  const { link, availability, protocol, freshness, error, reachable, controllerApi, kernelApi, loaded,
    builtin, autoload, kmi, nomount, lastCheckedAt, lastSuccessfulAt, responseTimeMs, consecutiveFailures, connectionErrors, protocolErrors, configReadErrors } = kernelDiagnostics(resources, telemetry);
  return { link, availability, protocol, freshness, error, reachable, controllerApi, kernelApi, loaded,
    builtin, autoload, kmi, nomount, lastCheckedAt, lastSuccessfulAt, responseTimeMs, consecutiveFailures, connectionErrors, protocolErrors, configReadErrors };
}

export function kernelDiagnosticExport(resources, telemetry) {
  return ['KDIAG1', ...Object.values(kernelDiagnosticSummary(resources, telemetry)).map(value => value ?? 'unknown')].join('|');
}
