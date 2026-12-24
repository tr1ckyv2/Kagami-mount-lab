// SPDX-License-Identifier: MIT
import { trace, noteRead } from './session-log.js';
import { observeKernelCheck } from './kernel-diagnostics.js';

// Store updates can arrive several times before the next paint. Direct UI
// actions still render immediately and consume any pending store update.
export function createFrameNotifier(callback, request = requestAnimationFrame, cancel = cancelAnimationFrame) {
  let pending = null;
  return {
    enqueue() {
      if (pending !== null) return;
      pending = request(() => {
        pending = null;
        callback();
      });
    },
    cancel() {
      if (pending === null) return;
      cancel(pending);
      pending = null;
    },
  };
}
// All reads and writes share a queue so a late read cannot undo a newer edit.
export function createStore(api, notify = () => {}) {
  const resources = Object.fromEntries(['config', 'system', 'modules', 'storage', 'lkm', 'recovery', 'userRules', 'hideSuggestions', 'rules', 'meta', 'logs', 'conflicts', 'kasumiConflicts', 'hosts', 'dns', 'workspaces', 'workspaceFixture', 'featureDiagnostics', 'evasion', 'policy']
    .map(name => [name, { data: null, ready: false, loading: false, error: '' }]));
  const state = { resources, mutations: {}, pendingConfig: {}, logType: 'system', updated: '', kernelDiagnostics: { history: [] } };
  let queue = Promise.resolve();
  const reads = {
    config: () => api.loadConfig(), system: () => api.getSystemInfo(), modules: () => api.scanModules(),
    storage: () => api.getStorageUsage(), lkm: () => api.getLkmStatus(), recovery: () => api.getRecoveryStatus(),
    userRules: () => api.getUserHideRules(true),
    rules: () => api.getAllRules(), meta: () => api.getMeta(), logs: () => api.readLogs(state.logType),
    hosts: () => api.hostsStatus(), dns: () => api.dnsStatus(), workspaces: () => api.listWorkspaces(),
    workspaceFixture: () => api.workspaceFixtureStatus(),
    conflicts: () => api.checkConflicts(),
    kasumiConflicts: () => api.getKasumiConflicts(),
    featureDiagnostics: () => api.featureDiagnostics(),
    evasion: () => api.getEvasionProfile(),
    hideSuggestions: () => api.getHideSuggestions(),
    policy: () => api.getKasumiPolicy(),
  };
  const schedule = task => {
    const next = queue.catch(() => {}).then(task);
    queue = next;
    return next;
  };
  // Only automatic route changes can reuse recent successful reads.
  const lifetime = new Map([['hosts', 5000], ['storage', 5000], ['meta', 10000],
    ['system', 2000], ['config', 2000], ['lkm', 2000], ['kasumiConflicts', 1000]]);
  const expires = new Map();
  let logRevision = 0;
  function resetLogs(type = state.logType) {
    logRevision++;
    state.logType = type;
    Object.assign(resources.logs, { data: null, ready: false, loading: false, error: '' });
  }
  async function read(names, shouldCommit, earlyNames = []) {
    names = [...new Set(names)];
    if (!names.length) return true;
    const revision = logRevision;
    let committed = false;
    const accepted = [];
    let diagnosticDuration = 0;
    let remaining = names.length;
    for (const name of names) resources[name].loading = true;
    notify();
    const results = await Promise.all(names.map(async name => {
      const resource = resources[name];
      const started = performance.now();
      const requestedLogType = state.logType;
      let publishEarly = false;
      const current = () => (name !== 'logs' || (revision === logRevision && requestedLogType === state.logType)) && (!shouldCommit || shouldCommit());
      try {
        const value = await reads[name]();
        if (!current()) return false;
        committed = true;
        accepted.push(name);
        if (name === 'system' || name === 'lkm') diagnosticDuration = Math.max(diagnosticDuration, performance.now() - started);
        trace(name, 'ok', started);
        if (lifetime.has(name)) expires.set(name, performance.now() + lifetime.get(name));
        resource.data = value; resource.ready = true; resource.error = '';
        publishEarly = earlyNames.includes(name);
        return true;
      } catch (error) {
        if (!current()) return false;
        committed = true;
        accepted.push(name);
        if (name === 'system' || name === 'lkm') diagnosticDuration = Math.max(diagnosticDuration, performance.now() - started);
        expires.delete(name);
        trace(name, 'error', started);
        resource.error = error.message || String(error);
        return false;
      } finally {
        noteRead(name);
        resource.loading = false;
        remaining--;
        // An independent display can use a completed read while unrelated
        // bridge requests drain. Keep writes and final batch bookkeeping ordered.
        if (publishEarly && remaining > 0) notify();
      }
    }));
    state.kernelDiagnostics = observeKernelCheck(state.kernelDiagnostics, resources, accepted, diagnosticDuration);
    if (committed) state.updated = new Date().toLocaleTimeString();
    notify();
    return results.every(Boolean);
  }
  // Share only consecutive, identical module-list reads, even in the queue.
  // A different refresh or queued mutation begins a new observation.
  let moduleRefresh;
  function refresh(names, reuse = false, shouldRead, shouldCommit = shouldRead, earlyNames = []) {
    names = [...new Set(names)];
    const modulesOnly = !shouldRead && names.length === 1 && names[0] === 'modules';
    if (modulesOnly && moduleRefresh) return moduleRefresh;
    const revision = logRevision;
    const promise = schedule(() => {
      // Only discard passive reads that have not started. Writes, explicit
      // refreshes and in-flight reads keep their existing queue order.
      if (shouldRead && !shouldRead()) return false;
      const now = performance.now();
      const relevant = revision === logRevision ? names : names.filter(name => name !== 'logs');
      if (!relevant.length && names.length) return false;
      const needed = reuse ? relevant.filter(name => !(expires.get(name) > now)) : relevant;
      return needed.length ? read(needed, shouldCommit, earlyNames) : true;
    });
    moduleRefresh = modulesOnly ? promise : null;
    const clear = () => { if (moduleRefresh === promise) moduleRefresh = null; };
    void promise.then(clear, clear);
    return promise;
  }
  function mutate(key, operation, { reload = [], success = 'ui.saved', pendingConfig = null } = {}) {
    if (state.mutations[key]?.phase === 'saving') return state.mutations[key].promise;
    moduleRefresh = null;
    const previous = state.mutations[key];
    // A successful write with a failed read must only retry its readback.
    const unknownOutcome = previous?.phase === 'unknown' && previous.operation === operation;
    const retryRead = (previous?.phase === 'unconfirmed' || unknownOutcome) && previous.operation === operation;
    const record = { phase: 'saving', error: '', label: 'ui.saving', operation, retry: null, promise: null };
    state.mutations[key] = record;
    if (pendingConfig) Object.assign(state.pendingConfig, pendingConfig);
    record.retry = () => mutate(key, operation, { reload, success, pendingConfig });
    const promise = schedule(async () => {
      const started = performance.now();
      expires.clear();
      let outcome;
      try {
        if (!retryRead) outcome = await operation();
        const verified = await read(reload);
        record.successLabel = retryRead ? previous.successLabel : typeof success === 'function' ? success(outcome) : success;
        record.phase = unknownOutcome ? 'unknown' : verified ? 'saved' : 'unconfirmed';
        record.label = unknownOutcome ? previous.label : verified ? record.successLabel : 'ui.unconfirmed';
        if (unknownOutcome) record.error = previous.error;
        return verified && !unknownOutcome;
      } catch (error) {
        record.phase = error.outcomeUnknown ? 'unknown' : error.configPersisted ? 'applyFailed' : 'error';
        record.label = error.outcomeUnknown ? error.configPersisted ? 'ui.applyUnknown' : 'ui.outcomeUnknown' : error.configPersisted ? 'ui.applyFailed' : 'ui.saveFailed';
        if (key === 'lkm:load' && record.phase === 'error') record.label = 'kernelDiag.loadFailed';
        record.error = error.message || String(error);
        await read(reload);
        throw error;
      } finally {
        trace('write', record.phase, started);
        // Keep the visible success label, not the completed operation's closure.
        if (record.phase === 'saved') {
          record.operation = record.retry = record.promise = null;
          delete state.mutations[key];
          state.mutations[key] = record;
          const saved = Object.keys(state.mutations).filter(key => state.mutations[key].phase === 'saved');
          for (const expired of saved.slice(0, -64)) delete state.mutations[expired];
        }
        if (pendingConfig) for (const field of Object.keys(pendingConfig)) delete state.pendingConfig[field];
        notify();
      }
    });
    record.promise = promise;
    notify();
    return promise;
  }
  return { state, refresh, resetLogs, invalidate: () => expires.clear(), mutate, settled: () => queue.catch(() => {}), read };
}
