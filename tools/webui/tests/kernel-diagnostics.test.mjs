import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../../webui/state.js';
import { kernelDiagnostics as diagnose, kernelDiagnosticSummary, kernelDiagnosticExport, observeKernelCheck, protocolVersion } from '../../../webui/kernel-diagnostics.js';

const online = { kasumiAvailable: true, kasumiApiReachable: true, kasumiMismatch: false,
  kasumiExpectedApi: 19, kasumiKernelApi: 19 };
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
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: '19' })).protocol, 'unknown');
  assert.equal(protocolVersion(65536), null);
  const unavailable = { kasumiAvailable: false, kasumiApiReachable: false };
  assert.equal(diagnose(pair(unavailable, { loaded: false, last_error: 'load error' })).link, 'load-failed');
  assert.equal(diagnose(pair(unavailable, { loaded: false, nomount: 'y' })).link, 'inactive');
  assert.equal(diagnose(pair(online, { ...loaded, nomount: 'N/A', detected_kmi: 'bad/value' })).kmi, null);
  assert.equal(diagnose(pair()).nomount, null);
});

test('status query distinguishes unsupported protocol, reachability and missing evidence', () => {
  assert.equal(diagnose(pair()).statusQuery, 'observed');
  assert.equal(diagnose(pair({ ...online, kasumiKernelApi: 20 })).statusQuery, 'incompatible');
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
