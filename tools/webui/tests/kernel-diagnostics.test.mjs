import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../../webui/state.js';
import { lkmErrorText } from '../../../webui/pages.js';
import { t } from '../../../webui/ui.js';
import { kernelDiagnostics as diagnose, kernelDiagnosticSummary, kernelDiagnosticExport, observeKernelCheck, protocolVersion } from '../../../webui/kernel-diagnostics.js';

const online = { kasumiAvailable: true, kasumiApiReachable: true, kasumiMismatch: false,
  kasumiExpectedApi: 20, kasumiKernelApi: 20 };
const loaded = { builtin: false, loaded: true, autoload: true, detected_kmi: 'android16-6.12' };
const observed = data => ({ ready: true, data, error: '' });
const pair = (system = online, lkm = loaded) => ({ system: observed(system), lkm: observed(lkm) });

test('compatibility and link require evidence; module state stays independent', () => {
  assert.equal(diagnose(pair()).link, 'connected');
  assert.equal(diagnose(pair()).protocol, 'compatible');
  assert.equal(diagnose(pair({ ...online, kasumiApiReachable: false })).link, 'unreachable');
  assert.equal(diagnose(pair(online, { builtin: true })).availability, 'builtin');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: 18 })).link, 'mismatch');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: undefined })).protocol, 'unknown');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: '20' })).protocol, 'unknown');
  assert.equal(protocolVersion(65536), null);
  const unavailable = { kasumiAvailable: false, kasumiApiReachable: false };
  assert.equal(diagnose(pair(unavailable, { loaded: false, last_error: 'load error' })).link, 'load-failed');
  assert.equal(diagnose(pair(unavailable, { loaded: false, nomount: 'y' })).link, 'inactive');
  assert.equal(diagnose(pair(online, { ...loaded, nomount: 'N/A', detected_kmi: 'bad/value' })).kmi, null);
  assert.equal(diagnose(pair()).nomount, null);
});

test('status query distinguishes unsupported protocol, reachability and missing evidence', () => {
  assert.equal(diagnose(pair()).statusQuery, 'observed');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: 21 })).statusQuery, 'incompatible');
  assert.equal(diagnose(pair({ ...online, kasumiApiReachable: false })).statusQuery, 'unavailable');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: null })).statusQuery, 'unmeasured');
  const inputs = pair();
  assert.equal(diagnose({ ...inputs, system: { ...inputs.system, loading: true } }).statusQuery, 'unmeasured');
  assert.equal(diagnose({ ...inputs, system: { ...inputs.system, error: 'failed' } }).statusQuery, 'unmeasured');
});

test('no retained ready values or raw native errors leak after a failed read', async () => {
  let healthy = true;
  const { state, refresh } = createStore({
    getSystemInfo: async () => {
      if (!healthy) throw new Error('/data/user/secret token=ABC123');
      return {...online, kernel: '/data/personal/path'};
    }, getLkmStatus: async () => ({...loaded, last_error: 'com.private.app'}),
  });
  await refresh(['system', 'lkm']);
  const successful = state.kernelDiagnostics.lastSuccessfulAt;
  assert.ok(successful);
  healthy = false;
  await refresh(['system', 'lkm']);
  const result = kernelDiagnosticSummary(state.resources, state.kernelDiagnostics);
  assert.equal(result.link, 'stale');
  assert.equal(result.kernelApi, null);
  assert.equal(result.lastSuccessfulAt, successful);
  assert.equal(result.consecutiveFailures, 1);
  assert.doesNotMatch(kernelDiagnosticExport(state.resources, state.kernelDiagnostics), /secret|ABC123|private|\/data/);
  assert.equal(kernelDiagnosticExport(state.resources, state.kernelDiagnostics).split('|').length, 21);
});

test('history is bounded, unchanged observations do not add entries', () => {
  let previous = {};
  for (let i = 0; i < 20; i++) {
    previous = observeKernelCheck(previous, pair({ ...online, kasumiMismatch: Boolean(i % 2) }), ['system', 'lkm'], 22);
  }
  assert.equal(previous.history.length, 8);
  assert.equal(observeKernelCheck(previous, pair({ ...online, kasumiMismatch: true }), ['system'], 22).history, previous.history);
  assert.equal(observeKernelCheck(previous, pair(), ['logs'], 22), previous);
});

test('abandoned reads do not record success, error or publish stale data', async () => {
  let finish;
  let began;
  const active = new Promise(resolve => { began = resolve; });
  const { state, refresh } = createStore({ getSystemInfo: async () => new Promise(resolve => { finish = resolve; began(); }) });
  let current = true;
  const promise = refresh(['system'], false, () => current);
  await active;
  current = false;
  finish(online);
  assert.equal(await promise, false);
  assert.equal(state.resources.system.ready, false);
  assert.deepEqual(state.kernelDiagnostics.history, []);
});

test('only the ambiguous protocol error uses current evidence to explain a load failure', () => {
  const message = 'loaded Kasumi Next LKM protocol is unavailable or incompatible';
  const resources = pair({ ...online, kasumiKernelApi: 18 });
  assert.equal(lkmErrorText({ resources }, message), t('status.kasumiMismatch'));
  resources.system.error = 'failed to refresh';
  assert.equal(lkmErrorText({ resources }, 'failed to load Kasumi Next LKM: ' + message),
    t('kernelDiag.protocolUnverified'));
  for (const other of ['read failed', 'other protocol is unavailable or incompatible', 'extra detail: ' + message]) {
    assert.equal(lkmErrorText({ resources }, other), other);
  }
});

test('unreachable load failure counts checks, not load attempts or protocol mismatches', () => {
  const missing = pair({ kasumiAvailable: false, kasumiApiReachable: false,
    kasumiExpectedApi: 20, kasumiKernelApi: null, kasumiMismatch: false },
  { loaded: false, builtin: false, autoload: true, nomount: 'n',
    kmi_override: 'android17-6.18', last_error: 'loaded Kasumi Next LKM protocol is unavailable or incompatible' });
  let counters = {};
  for (let n = 0; n < 3; n++) counters = observeKernelCheck(counters, missing, ['system', 'lkm'], 30);
  counters = observeKernelCheck(counters, missing, ['lkm'], 20);
  const result = kernelDiagnosticSummary(missing, counters);
  assert.equal(result.link, 'load-failed');
  assert.equal(result.kmi, null, 'override cannot stand in for detected KMI');
  assert.equal(result.protocol, 'unknown');
  assert.equal(result.kernelApi, null);
  assert.equal(result.connectionErrors, 3);
  assert.equal(result.consecutiveFailures, 3);
  assert.equal(result.protocolErrors, 0);
  assert.equal(result.lastSuccessfulAt, null);
  const snapshot = kernelDiagnosticExport(missing, counters).split('|');
  assert.equal(snapshot.length, 21);
  assert.deepEqual(snapshot.slice(-4), ['3', '3', '0', '0']);
  const recovered = observeKernelCheck(counters, pair(), ['system', 'lkm'], 20);
  assert.equal(recovered.connectionErrors, 3);
  assert.equal(recovered.consecutiveFailures, 0);
  for (const reachable of [undefined, true]) {
    const uncertain = pair({ kasumiApiReachable: reachable }, missing.lkm.data);
    assert.equal(observeKernelCheck({}, uncertain, ['system'], 30).connectionErrors, 0);
  }
});
