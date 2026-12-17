import { supportReport } from '../../../webui/support-report.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFrameNotifier, createStore } from '../../../webui/state.js';
import { clearLogSearchIndex, logResults, renderPage } from '../../../webui/pages.js';
import { patchHtml, setLanguage, t } from '../../../webui/ui.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('a delayed refresh completes before queued writes and pending input stays visible', async () => {
  const firstRead = deferred(), readStarted = deferred();
  const events = [];
  let reads = 0;
  let saved = { debug: false, verbose: false };
  const store = createStore({
    async loadConfig() {
      events.push('read');
      if (++reads === 1) { readStarted.resolve(); return firstRead.promise; }
      return { ...saved };
    },
  });
  const refresh = store.refresh(['config']);
  await readStarted.promise;
  const write = store.mutate('config:debug', async () => {
    events.push('write');
    saved.debug = true;
  }, { reload: ['config'], pendingConfig: { debug: true } });
  assert.deepEqual(events, ['read']);
  assert.equal(store.state.pendingConfig.debug, true);
  firstRead.resolve({ debug: false, verbose: false });
  await refresh;
  await write;
  assert.deepEqual(events, ['read', 'write', 'read']);
  assert.equal(store.state.resources.config.data.debug, true);
  assert.deepEqual(store.state.pendingConfig, {});
});

test('independent results paint before a slow peer without releasing the write queue', async () => {
  const slow = deferred(), painted = deferred();
  let wrote = false;
  let store;
  store = createStore({
    async scanModules() { return [{ id: 'demo' }]; },
    async getKasumiConflicts() { return slow.promise; },
  }, () => {
    const r = store.state.resources;
    if (r.modules.ready && !r.modules.loading && r.kasumiConflicts.loading) painted.resolve();
  });
  const read = store.refresh(['modules', 'kasumiConflicts'], false, () => true, () => true, ['modules']);
  const write = store.mutate('test-order', async () => { wrote = true; });
  await painted.promise;
  assert.deepEqual(store.state.resources.modules.data, [{ id: 'demo' }]);
  assert.equal(wrote, false);
  slow.resolve({ events: [] });
  assert.equal(await read, true);
  assert.equal(await write, true);
  assert.equal(wrote, true);
});

test('superseded passive reads skip queued host work without moving a write or manual refresh', async () => {
  const gate = deferred(), started = deferred();
  const calls = [];
  let current = 1;
  const store = createStore({
    async scanModules() { calls.push('modules'); started.resolve(); await gate.promise; return []; },
    async hostsStatus() { calls.push('hosts'); return {}; },
    async getMeta() { calls.push('meta'); return {}; },
    async loadConfig() { calls.push('config'); return {}; },
  });
  const initial = store.refresh(['modules']);
  await started.promise;
  const staleHosts = store.refresh(['hosts'], true, () => current === 1);
  const write = store.mutate('safe-test', async () => { calls.push('write'); }, { reload: ['config'] });
  const manual = store.refresh(['hosts']);
  current = 2;
  const currentTab = store.refresh(['meta'], true, () => current === 2);
  gate.resolve();
  assert.deepEqual(await Promise.all([initial, staleHosts, write, manual, currentTab]), [true, false, true, true, true]);
  assert.deepEqual(calls, ['modules', 'write', 'config', 'hosts', 'meta']);
  assert.equal(store.state.mutations['safe-test'].operation, null);
  assert.equal(store.state.mutations['safe-test'].retry, null);
});

test('log search keeps source casing and markup escaped across snapshot changes', () => {
  const { state } = createStore({});
  const logs = state.resources.logs;
  Object.assign(logs, { ready: true, data: 'Alpha <img>\nBeta ALPHA\nOther\n' });
  assert.match(logResults(Object.assign(state, { logSearch: '' })), /Alpha &lt;img&gt;\nBeta ALPHA\nOther\n/);
  state.logSearch = 'ALPHA';
  assert.match(logResults(state), /Alpha &lt;img&gt;\nBeta ALPHA<\/pre>/);
  state.logSearch = 'be';
  assert.doesNotMatch(logResults(state), /img/);
  logs.data = 'Gamma\n';
  assert.match(logResults(state), /No (matching )?results/i);
  logs.data = '\n';
  state.logSearch = '';
  assert.match(logResults(state), /No logs/i);
  clearLogSearchIndex();
});

test('log search narrows prefixes and rescans on deletion, replacement, or a new snapshot', () => {
  const resources = { logs: { ready: true, data: 'ALPHA <tag>\nAlpha Beta\nBeta <tag>\n' } };
  const state = { resources };
  const query = value => logResults(Object.assign(state, { logSearch: value }));
  clearLogSearchIndex();
  assert.match(query('a'), /ALPHA &lt;tag&gt;\nAlpha Beta\nBeta &lt;tag&gt;/);
  assert.match(query('alpha b'), />Alpha Beta<\/pre>/);
  assert.match(query('ALPHA B'), />Alpha Beta<\/pre>/);
  assert.match(query('alpha bx'), /No (matching )?results/i);
  assert.match(query('alpha'), /ALPHA &lt;tag&gt;\nAlpha Beta<\/pre>/);
  assert.match(query('beta'), /Alpha Beta\nBeta &lt;tag&gt;<\/pre>/);
  resources.logs.data = 'Another BETA & detail\n';
  assert.match(query('BETA'), />Another BETA &amp; detail<\/pre>/);
  assert.match(query(''), /Another BETA &amp; detail\n/);
  clearLogSearchIndex();
});


test('unfiltered log rendering preserves all lines and expires on replacement or navigation', () => {
  const data = Array.from({ length: 210 }, (_, i) => `line ${i} <old>`).join('\n');
  const resources = { logs: { ready: true, data } };
  const state = { resources, logSearch: '' };
  clearLogSearchIndex();
  const original = logResults(state);
  assert.equal((original.match(/class="log-lines"/g) || []).length, 3);
  assert.equal((original.match(/&lt;old&gt;/g) || []).length, 210);
  state.logSearch = 'line 209';
  assert.match(logResults(state), />line 209 &lt;old&gt;<\/pre>/);
  state.logSearch = '';
  assert.equal(logResults(state), original);
  resources.logs.ready = false;
  assert.equal(logResults(state), '');
  resources.logs.ready = true;
  resources.logs.data = 'A replacement & detail';
  assert.doesNotMatch(logResults(state), /&lt;old&gt;/);
  assert.match(logResults(state), /A replacement &amp; detail/);
  clearLogSearchIndex();
});

test('independent config mutations retain each pending field and merge sequentially', async () => {
  const gate = deferred(), started = deferred();
  const saved = { debug: false, verbose: false };
  const store = createStore({ async loadConfig() { return { ...saved }; } });
  const debug = store.mutate('config:debug', async () => {
    started.resolve(); await gate.promise; saved.debug = true;
  }, { reload: ['config'], pendingConfig: { debug: true } });
  await started.promise;
  const verbose = store.mutate('config:verbose', async () => { saved.verbose = true; }, {
    reload: ['config'], pendingConfig: { verbose: true },
  });
  assert.deepEqual(store.state.pendingConfig, { debug: true, verbose: true });
  gate.resolve();
  await Promise.all([debug, verbose]);
  assert.deepEqual(store.state.resources.config.data, { debug: true, verbose: true });
  assert.deepEqual(store.state.pendingConfig, {});
});

test('successful write with failed readback retries only the read', async () => {
  let writes = 0, failRead = true;
  const store = createStore({ async scanModules() {
    if (failRead) throw new Error('bridge read failed');
    return [{ id: 'visible', mode: 'magic' }];
  } });
  const operation = async () => { writes += 1; };
  assert.equal(await store.mutate('module:visible:mode', operation, { reload: ['modules'] }), false);
  assert.equal(store.state.mutations['module:visible:mode'].phase, 'unconfirmed');
  failRead = false;
  assert.equal(await store.state.mutations['module:visible:mode'].retry(), true);
  assert.equal(writes, 1);
  assert.equal(store.state.mutations['module:visible:mode'].phase, 'saved');
});

test('configuration apply failure keeps persisted readback and remains a distinct failure', async () => {
  const config = { enable_mount_hide: true };
  const store = createStore({ async loadConfig() { return { ...config }; } });
  const error = Object.assign(new Error('kernel rejected apply'), { configPersisted: true });
  await assert.rejects(store.mutate('config:enable_mount_hide', async () => { throw error; }, {
    reload: ['config'], pendingConfig: { enable_mount_hide: true },
  }), /kernel rejected apply/);
  assert.equal(store.state.mutations['config:enable_mount_hide'].phase, 'applyFailed');
  assert.equal(store.state.resources.config.data.enable_mount_hide, true);
  assert.deepEqual(store.state.pendingConfig, {});
});

test('a persisted configuration with unknown apply outcome retries reads only and keeps its distinct label', async () => {
  let writes = 0;
  const store = createStore({ async loadConfig() { return { enable_mount_hide: true }; } });
  const operation = async () => {
    writes += 1;
    throw Object.assign(new Error('apply response timed out'), { configPersisted: true, outcomeUnknown: true });
  };
  await assert.rejects(store.mutate('config:enable_mount_hide', operation, { reload: ['config'] }), /timed out/);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const record = store.state.mutations['config:enable_mount_hide'];
    assert.equal(record.phase, 'unknown');
    assert.equal(record.label, 'ui.applyUnknown');
    assert.equal(await record.retry(), false);
  }
  assert.equal(writes, 1);
  assert.equal(store.state.resources.config.data.enable_mount_hide, true);
});

test('a result-dependent success label survives readback-only retries', async () => {
  let writes = 0, failRead = true, labelCalls = 0;
  const store = createStore({ async loadConfig() {
    if (failRead) throw new Error('read unavailable');
    return { enable_mount_hide: true };
  } });
  const operation = async () => { writes += 1; return { persisted: true, runtimeApplied: true }; };
  const success = result => { labelCalls += 1; return result?.runtimeApplied ? 'ui.runtimeApplied' : 'ui.saved'; };
  assert.equal(await store.mutate('config:enable_mount_hide', operation, { reload: ['config'], success }), false);
  assert.equal(store.state.mutations['config:enable_mount_hide'].phase, 'unconfirmed');
  failRead = false;
  assert.equal(await store.state.mutations['config:enable_mount_hide'].retry(), true);
  assert.equal(store.state.mutations['config:enable_mount_hide'].label, 'ui.runtimeApplied');
  assert.equal(writes, 1);
  assert.equal(labelCalls, 1);
});

test('read failures retain stale data without preventing unrelated resource refresh', async () => {
  let fail = false;
  const store = createStore({
    async scanModules() { if (fail) throw new Error('module query failed'); return [{ id: 'visible' }]; },
    async getLkmStatus() { return { loaded: !fail, valid: true }; },
  });
  assert.equal(await store.refresh(['modules', 'lkm']), true);
  fail = true;
  assert.equal(await store.refresh(['modules', 'lkm']), false);
  assert.deepEqual(store.state.resources.modules.data, [{ id: 'visible' }]);
  assert.equal(store.state.resources.modules.ready, true);
  assert.equal(store.state.resources.modules.error, 'module query failed');
  assert.equal(store.state.resources.lkm.data.loaded, false);
  assert.equal(store.state.resources.lkm.error, '');
});

test('duplicate submission while a mutation is saving shares one operation', async () => {
  const gate = deferred();
  let writes = 0;
  const store = createStore({});
  const operation = async () => { writes += 1; await gate.promise; };
  const first = store.mutate('lkm:load', operation);
  const second = store.mutate('lkm:load', operation);
  assert.equal(first, second);
  gate.resolve();
  await first;
  assert.equal(writes, 1);
});

test('an unknown write outcome never replays a destructive command or claims it was saved', async () => {
  let writes = 0;
  const store = createStore({ async getLkmStatus() { return { loaded: true, valid: true }; } });
  const operation = async () => {
    writes += 1;
    throw Object.assign(new Error('root command timed out'), { outcomeUnknown: true });
  };
  await assert.rejects(store.mutate('lkm:unload', operation, { reload: ['lkm'] }), /timed out/);
  assert.notEqual(store.state.mutations['lkm:unload'].phase, 'saved');
  try { await store.state.mutations['lkm:unload'].retry(); } catch (_error) { /* unknown result may remain rejected */ }
  assert.equal(writes, 1, 'retry must only read back an unknown write outcome');
  assert.notEqual(store.state.mutations['lkm:unload'].phase, 'saved');
});

test('a log response cannot be published under a different selected log source', async () => {
  const system = deferred(), kernel = deferred(), systemStarted = deferred(), kernelStarted = deferred();
  const published = [];
  const store = createStore({ async readLogs(type) {
    if (type === 'system') { systemStarted.resolve(); return system.promise; }
    kernelStarted.resolve(); return kernel.promise;
  } }, () => {
    published.push({ type: store.state.logType, text: store.state.resources.logs.data });
  });
  const first = store.refresh(['logs']);
  await systemStarted.promise;
  store.state.logType = 'kernel';
  const second = store.refresh(['logs']);
  system.resolve('SYSTEM OLD');
  await first;
  await kernelStarted.promise;
  kernel.resolve('KERNEL CURRENT');
  await second;
  assert.equal(published.some(({ type, text }) => type === 'kernel' && text === 'SYSTEM OLD'), false);
  assert.equal(store.state.resources.logs.data, 'KERNEL CURRENT');
});

test('uppercase native HIDE rules are rendered as confirmed active', () => {
  const { state } = createStore({});
  Object.assign(state, { route: { tab: 'kasumi', view: 'hide' } });
  state.resources.userRules = { ready: true, loading: false, error: '', data: ['/system/hidden'] };
  state.resources.rules = { ready: true, loading: false, error: '', data: [{ type: 'HIDE', path: '/system/hidden', active: true, isUserDefined: true }] };
  assert.match(renderPage(state), /Confirmed active/);
  assert.doesNotMatch(renderPage(state), /not observed as active/);
});

test('status page renders bootloop recovery notice and reset button only when disabled', () => {
  const { state } = createStore({});
  Object.assign(state, { route: { tab: 'status', view: '' } });
  state.resources.system = { ready: true, loading: false, error: '', data: { kasumiAvailable: true, kasumiMismatch: false } };
  state.resources.modules = { ready: true, loading: false, error: '', data: [] };
  state.resources.storage = { ready: true, loading: false, error: '', data: {} };
  state.resources.lkm = { ready: true, loading: false, error: '', data: { builtin: true } };
  state.resources.recovery = { ready: true, loading: false, error: '', data: { boot_attempts: 3, max_attempts: 3, mounting_disabled: true } };
  const disabledHtml = renderPage(state);
  assert.match(disabledHtml, /Bootloop protection active/);
  assert.match(disabledHtml, /data-action="recovery-reset"/);

  state.resources.recovery.data.mounting_disabled = false;
  const enabledHtml = renderPage(state);
  assert.doesNotMatch(enabledHtml, /Bootloop protection active/);
  assert.doesNotMatch(enabledHtml, /data-action="recovery-reset"/);
});

test('module-only refreshes coalesce only until a different queued operation', async () => {
  const gate = deferred();
  let scans = 0;
  const store = createStore({
    async scanModules() {
      scans++;
      if (scans === 1) await gate.promise;
      return [{ id: 'm' + scans }];
    },
  });
  const first = store.refresh(['modules']);
  const duplicate = store.refresh(['modules', 'modules']);
  assert.equal(first, duplicate);
  const barrier = store.mutate('test', async () => {}, { reload: ['modules'] });
  const after = store.refresh(['modules']);
  assert.notEqual(first, after);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, duplicate, barrier, after]), [true, true, true, true]);
  assert.equal(scans, 3);
  await store.refresh(['modules']);
  assert.equal(scans, 4);
});

test('module search indexes each successful snapshot once and preserves stale errors', () => {
  const { state } = createStore({});
  state.route = { tab: 'modules' };
  state.moduleFilter = 'all';
  state.moduleSearch = 'FIRST';
  let descriptionReads = 0;
  const first = { id: 'first', name: 'First', get description() { descriptionReads++; return 'example'; } };
  const resource = state.resources.modules;
  assert.doesNotMatch(renderPage(state), /data-id="first"/);
  Object.assign(resource, { data: [first], ready: true });
  assert.match(renderPage(state), /data-id="first"/);
  state.moduleSearch = 'example';
  assert.match(renderPage(state), /data-id="first"/);
  assert.equal(descriptionReads, 1);
  resource.error = 'scan unavailable';
  assert.match(renderPage(state), /scan unavailable/);
  assert.match(renderPage(state), /data-id="first"/);
  state.moduleFilter = 'active';
  assert.doesNotMatch(renderPage(state), /data-id="first"/);
  Object.assign(resource, { error: '', data: [{ id: 'second', name: 'needle & name', description: 'example' }] });
  state.moduleFilter = 'all';
  assert.doesNotMatch(renderPage(state), /data-id="first"/);
  assert.match(renderPage(state), /needle &amp; name/);
});

test('Hosts renders a single action for verified runtime state and unavailable Kasumi', () => {
  const { state } = createStore({});
  const ready = data => ({ data, ready: true, error: '', loading: false });
  state.route = { tab: 'hosts', view: '', id: '' };
  state.resources.system = ready({ kasumiAvailable: false });
  state.resources.lkm = ready({ loaded: false, builtin: false });
  state.resources.hosts = ready({ mode: 'kasumi', prepared: 'kasumi', mounted: 'overlay', live: 'loaded' });
  let html = renderPage(state);
  assert.match(html, /Hosts loaded/);
  assert.match(html, /Using OverlayFS fallback this boot/);
  assert.match(html, /data-mode="overlay" aria-pressed="true"/);
  assert.match(html, /data-mode="kasumi" aria-pressed="false"/);
  assert.match(html, /data-mode="kasumi"[^>]*>.*?Kasumi Next \(Load Kernel Module First\)/s);
  assert.match(html, /<button[^>]*disabled[^>]*data-mode="kasumi"/);
  assert.equal((html.match(/data-action="hosts-live"/g) || []).length, 1);
  assert.match(html, /<section[^>]*data-key="hosts-live"[^>]*>(?:(?!<\/section>).)*<\/section>\s*<section[^>]*data-key="hosts-blocking"/s);
  assert.ok(html.indexOf('data-key="hosts-live"') < html.indexOf('data-key="hosts-blocking"'));
  assert.match(html, /data-operation="unload"[^>]*disabled/);
  state.resources.hosts.data.mounted = 'kasumi';
  state.resources.hosts.data.live = 'unloaded';
  html = renderPage(state);
  assert.match(html, /Hosts not loaded/);
  assert.match(html, /data-operation="load"/);
});

test('Hosts only plans an OverlayFS fallback for a saved Kasumi selection', () => {
  const { state } = createStore({});
  const ready = data => ({ data, ready: true, error: '', loading: false });
  state.route = { tab: 'hosts', view: '', id: '' };
  state.resources.system = ready({ kasumiAvailable: false, backends: [{ kind: 'overlayfs', available: true }] });
  state.resources.lkm = ready({ loaded: false, builtin: false });
  state.resources.config = ready({ overlayfs_enabled: true });
  state.resources.hosts = ready({ mode: 'off', live: 'not_prepared' });
  assert.match(renderPage(state), /data-mode="off" aria-pressed="true"/);
  assert.doesNotMatch(renderPage(state), /Automatic fallback/);
  state.resources.hosts.data.mode = 'kasumi';
  assert.match(renderPage(state), /data-mode="overlay" aria-pressed="true"/);
  assert.match(renderPage(state), /OverlayFS will be used at boot if Kasumi Next is unavailable/);
  state.resources.config.data.overlayfs_enabled = false;
  assert.doesNotMatch(renderPage(state), /Automatic fallback/);
  state.resources.system.data.kasumiAvailable = true;
  state.resources.lkm.data.builtin = true;
  assert.match(renderPage(state), /data-mode="kasumi" aria-pressed="true"/);
});

const mountSummaryTotal = html => /data-key="mount-summary"[\s\S]*?<strong>([^<]+)<\/strong><small>Total mounts \+ mappings<\/small>/.exec(html)?.[1];

test('Status counts Kasumi paths separately without changing the OverlayFS count', () => {
  const { state } = createStore({});
  state.route = { tab: 'status', view: '', id: '' };
  state.resources.system = { ready: true, loading: false, error: '', data: {
    kasumiAvailable: true, mountStats: { total_mounts: 0, overlayfs_mounts: 0, kasumi_mapped_paths: 2 },
  } };
  let html = renderPage(state);
  assert.equal(mountSummaryTotal(html), '2');
  assert.match(html, /<details class="disclosure mount-breakdown" data-key="mount-breakdown">/);
  assert.match(html, /<dt>OverlayFS<\/dt><dd>0<\/dd>/);
  assert.match(html, /<dt>Kasumi Next mapped paths<\/dt><dd>2<\/dd>/);
  state.resources.system.data.mountStats.kasumi_mapped_paths = null;
  html = renderPage(state);
  assert.equal(mountSummaryTotal(html), '—');
  assert.match(html, /<dt>Kernel mounts<\/dt><dd>0<\/dd>/);
});

test('Status reports live target counts and current boot results independently', () => {
  const { state } = createStore({});
  state.route = { tab: 'status', view: '', id: '' };
  state.resources.system = { ready: true, loading: false, error: '', data: {
    mountStats: { total_mounts: 4, files_mounted: 1, dirs_mounted: 2, unclassified_mounts: 1, tmpfs_mounts: 1, overlayfs_mounts: 0, kasumi_mapped_paths: 8 },
    bootMount: { backends: { magic: { state: 'ok', module_symlinks_created: 3 }, overlay: { state: 'failed' }, kasumi: null } },
  } };
  const html = renderPage(state);
  assert.equal(mountSummaryTotal(html), '12');
  assert.match(html, /<dt>File mount targets<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>Directory mount targets<\/dt><dd>2<\/dd>/);
  assert.match(html, /<dt>Unclassified mount targets<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>OverlayFS<\/dt><dd>Failed<\/dd>/);
  assert.match(html, /<dt>Module symlinks created by Magic Mount<\/dt><dd>3<\/dd>/);
});

test('native diagnostics separates observed targets from activation and hides stale evidence', () => {
  const { state } = createStore({});
  state.route = { tab: 'modules', view: 'module', id: 'zygisk_vector' };
  const module = { id: 'zygisk_vector', name: 'Vector', mode: 'auto', rules: [], nativeOnly: true,
    runtime: { backend: 'native', state: 'unknown', externalMounts: { namespace_id: '4:123',
      targets: ['/system/etc/example', '/system/etc/<escaped>'] } } };
  state.resources.modules = { ready: true, loading: false, error: '', data: [module] };
  let html = renderPage(state);
  assert.match(html, /Xposed compatibility/);
  assert.match(html, /Xposed framework/);
  assert.match(html, /Outside Kagami/);
  assert.doesNotMatch(html, /data-action="module-mode"|data-action="rule-add"/);
  assert.match(html, /Not checked by Kagami/);
  assert.match(html, /Observed · 2/);
  assert.match(html, /\/system\/etc\/&lt;escaped&gt;/);
  state.resources.modules.error = 'refresh failed';
  html = renderPage(state);
  assert.doesNotMatch(html, /Observed · 2|\/system\/etc\/example/);
  state.resources.modules.error = '';
  module.nativeOnly = false;
  module.runtime = { backend: 'kasumi', state: 'mounted' };
  assert.doesNotMatch(renderPage(state), /Xposed compatibility/);
  assert.match(renderPage(state), /data-action="module-mode"/);
});

test('Xposed filter shows Vector and LSPosed without classifying unrelated native modules', () => {
  const { state } = createStore({});
  state.route = { tab: 'modules', view: '', id: '' };
  state.moduleSearch = '';
  state.moduleFilter = 'xposed';
  const data = [['zygisk_vector', 'Vector'], ['zygisk_lsposed', 'LSPosed'], ['other_native', 'Other native']]
    .map(([id, name]) => ({ id, name, mode: 'auto', nativeOnly: true }));
  state.resources.modules = { ready: true, loading: false, error: '', data };
  const html = renderPage(state);
  assert.match(html, /data-id="zygisk_vector"/);
  assert.match(html, /data-id="zygisk_lsposed"/);
  assert.doesNotMatch(html, /data-id="other_native"/);
});

test('Zygisk provider roles match exact IDs independently of observed mounts', () => {
  const { state } = createStore({});
  state.route = { tab: 'modules', view: '', id: '' };
  state.moduleSearch = '';
  state.moduleFilter = 'zygisk-provider';
  const providerIds = ['rezygisk', 'zygisksu', 'yukizygisk'];
  const data = [...providerIds, 'zygisk_vector', 'zygisk_lsposed', 'zygisk_helper']
    .map(id => ({ id, name: id, mode: 'auto', rules: [], nativeOnly: true,
      runtime: { state: 'unknown', backend: 'native' } }));
  state.resources.modules = { ready: true, loading: false, error: '', data };
  const html = renderPage(state);
  for (const id of providerIds) assert.match(html, new RegExp(`data-id="${id}"`));
  for (const id of ['zygisk_vector', 'zygisk_lsposed', 'zygisk_helper']) {
    assert.doesNotMatch(html, new RegExp(`data-id="${id}"`));
  }
  assert.match(html, /Zygisk provider/);
  assert.doesNotMatch(html, /data-runtime-state="mounted"/);
  state.route = { tab: 'modules', view: 'module', id: 'yukizygisk' };
  const detail = renderPage(state);
  assert.match(detail, /<dt>Module role<\/dt><dd>Zygisk provider<\/dd>/);
  assert.match(detail, /Not checked by Kagami/);
});

test('Settings shows the latest diagnostic export without exposing malformed filenames', () => {
  const { state } = createStore({});
  state.route = { tab: 'settings', view: '', id: '' };
  const at = '2026-12-13T02:00:00Z';
  const file = 'kagami-diagnostics-20261213-050000-aB123c.txt';
  assert.doesNotMatch(renderPage(state), /Last export attempt/);
  state.diagnosticLast = { at, result: 'saved', file };
  assert.match(renderPage(state), /kagami-diagnostics-20261213-050000-aB123c\.txt/);
  state.diagnosticLast = { at, result: 'unverified', file };
  assert.match(renderPage(state), /Export not confirmed/);
  assert.doesNotMatch(renderPage(state), /kagami-diagnostics-20261213-050000-aB123c\.txt/);
  state.diagnosticLast = { at, result: 'saved', file: '../private.txt' };
  assert.doesNotMatch(renderPage(state), /private\.txt/);
  state.preview = true;
  assert.doesNotMatch(renderPage(state), /Last export attempt/);
});

let keyReads = 0;
function fakeElement(tag, attributes = {}, children = []) {
  const attrs = new Map(Object.entries(attributes));
  const n = {
    nodeType: 1,
    nodeName: tag,
    tagName: tag,
    id: '',
    parent: null,
    childNodes: [],
    get firstChild() { return this.childNodes[0] ?? null; },
    get nextSibling() {
      const list = this.parent?.childNodes;
      return list?.[list.indexOf(this) + 1] ?? null;
    },
    get attributes() { return Array.from(attrs, ([name, value]) => ({ name, value })); },
    getAttribute(name) { if (name === 'data-key') keyReads++; return attrs.get(name) ?? null; },
    hasAttribute(name) { return attrs.has(name); },
    setAttribute(name, value) { attrs.set(name, value); },
    removeAttribute(name) { attrs.delete(name); },
    cloneNode() { return fakeElement(tag, Object.fromEntries(attrs), this.childNodes.map(child => child.cloneNode())); },
    remove() {
      if (!this.parent) return;
      const siblings = this.parent.childNodes;
      siblings.splice(siblings.indexOf(this), 1);
      this.parent = null;
    },
    insertBefore(child, before) {
      child.remove();
      this.childNodes.splice(before == null ? this.childNodes.length : this.childNodes.indexOf(before), 0, child);
      child.parent = this;
    },
  };
  children.forEach(child => n.insertBefore(child, null));
  return n;
}

test('WebUI indexes reordered rows once and keeps native disclosure state', () => {
  const count = 300;
  const rows = Array.from({ length: count }, (_, i) =>
    fakeElement('DETAILS', { 'data-key': String(i) }));
  rows[42].setAttribute('open', '');
  const parent = fakeElement('DIV', {}, rows);
  const template = fakeElement('DIV', {}, rows.slice().reverse().map((_, i) =>
    fakeElement('DETAILS', { 'data-key': String(count - 1 - i) })));
  const previous = globalThis.document;
  globalThis.document = { activeElement: null, createElement: () => ({ content: template }) };
  try {
    keyReads = 0;
    patchHtml(parent, '');
    assert.ok(parent.childNodes.every((row, i) => row === rows[count - 1 - i]));
    assert.equal(rows[42].hasAttribute('open'), true);
    assert.ok(keyReads < count * 8, 'reordering should not repeatedly search all siblings');
    keyReads = 0;
    patchHtml(parent, '');
    assert.ok(keyReads < count * 4, 'unchanged order should not build an index');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('mixed keyed updates move newly parsed rows and retain existing details', () => {
  const keep = fakeElement('DETAILS', { 'data-key': 'keep', open: '' });
  const moved = fakeElement('DETAILS', { 'data-key': 'move' });
  const stale = fakeElement('DIV', { 'data-key': 'stale' });
  const fresh = fakeElement('DIV', { 'data-key': 'new' });
  const second = fakeElement('DIV', { 'data-key': 'second' });
  fresh.cloneNode = second.cloneNode = () => { throw new Error('fresh node cloned'); };
  const parent = fakeElement('DIV', {}, [keep, stale, moved]);
  const desired = fakeElement('DIV', {}, [fakeElement('DETAILS', { 'data-key': 'move' }), fresh,
    fakeElement('DETAILS', { 'data-key': 'keep' }), second]);
  const previous = globalThis.document;
  globalThis.document = { activeElement: null, createElement: () => ({ content: desired }) };
  try {
    patchHtml(parent, 'fixture');
    assert.ok(parent.childNodes.every((node, index) => node === [moved, fresh, keep, second][index]));
    assert.equal(parent.childNodes.length, 4);
    assert.equal(keep.hasAttribute('open'), true);
    assert.equal(stale.parent, null);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('identical stable regions skip template parsing without caching interactive renders', () => {
  const parent = fakeElement('DIV');
  const previous = globalThis.document;
  let parses = 0;
  globalThis.document = {
    activeElement: null,
    createElement: () => ({
      content: fakeElement('DIV'),
      set innerHTML(markup) {
        parses++;
        this.content.insertBefore(fakeElement('DIV', { 'data-key': 'row', 'data-value': markup }), null);
      },
    }),
  };
  try {
    patchHtml(parent, 'first', true);
    for (let i = 0; i < 100; i++) patchHtml(parent, 'first', true);
    assert.equal(parses, 1);
    patchHtml(parent, 'second', true);
    assert.equal(parent.firstChild.getAttribute('data-value'), 'second');
    patchHtml(parent, 'interactive');
    patchHtml(parent, 'second', true);
    assert.equal(parses, 4);
    assert.equal(parent.firstChild.getAttribute('data-value'), 'second');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('cached module cards refresh on data, locale and read-failure changes', () => {
  const { state } = createStore({});
  state.route = { tab: 'modules', view: '', id: '' };
  state.moduleFilter = 'all';
  state.moduleSearch = '';
  const modules = [{ id: 'yukizygisk', name: 'Example <module>', version: 'v-first',
    description: 'sample', runtime: { backend: 'native', state: 'unknown' } }];
  state.resources.modules = { ready: true, loading: false, error: '', data: modules };
  const english = renderPage(state);
  assert.match(english, /Zygisk provider/);
  assert.match(english, /Example &lt;module&gt;/);
  state.moduleSearch = 'sample';
  assert.match(renderPage(state), /v-first/);
  state.resources.modules.error = 'refresh failed';
  assert.match(renderPage(state), /class="badge danger"/);
  state.resources.modules.error = '';
  assert.doesNotMatch(renderPage(state), /class="badge danger"/);
  state.resources.modules.data = modules.map(module => ({ ...module, version: 'v-second' }));
  assert.match(renderPage(state), /v-second/);
  assert.doesNotMatch(renderPage(state), /v-first/);

  const previous = globalThis.document;
  globalThis.document = { documentElement: {} };
  try {
    setLanguage('zh-CN');
    assert.match(renderPage(state), /Zygisk 提供组件/);
  } finally {
    setLanguage('en');
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('route cache shares queued hosts reads but retries errors and respects writes and manual refresh', async () => {
  let calls = 0;
  const store = createStore({ hostsStatus: async () => {
    if (++calls === 2) throw new Error('offline');
    return calls;
  } });
  const visit = () => store.refresh(['hosts'], true);
  await Promise.all([visit(), visit(), visit()]);
  assert.equal(calls, 1);
  assert.equal(await store.refresh(['hosts']), false);
  await visit();
  assert.equal(calls, 3);
  await store.mutate('test', async () => {});
  await visit();
  assert.equal(calls, 4);
  store.invalidate();
  await visit();
  assert.equal(calls, 5);
});

test('store repaint requests share one frame and an immediate paint cancels pending work', () => {
  const queue = new Map();
  let cursor = 0, paints = 0;
  const updates = createFrameNotifier(() => paints++, callback => {
    const id = cursor++;
    queue.set(id, callback);
    return id;
  }, id => queue.delete(id));
  const flush = () => {
    for (const [id, callback] of queue) {
      queue.delete(id);
      callback();
    }
  };
  updates.enqueue();
  updates.enqueue();
  assert.equal(queue.size, 1);
  assert.equal(paints, 0);
  flush();
  assert.equal(paints, 1);
  updates.enqueue();
  updates.cancel();
  flush();
  assert.equal(paints, 1);
  updates.enqueue();
  flush();
  assert.equal(paints, 2);
});

test('frame diagnostics counts short hitches without changing the 50 ms threshold', async t => {
  const previous = new Map(['document', 'requestAnimationFrame', 'cancelAnimationFrame'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const queue = new Map();
  let id = 0;
  globalThis.document = { hidden: false };
  globalThis.requestAnimationFrame = fn => { queue.set(++id, fn); return id; };
  globalThis.cancelAnimationFrame = key => queue.delete(key);
  const { sampleFrames, frameSummary, pauseFrames, setSessionLogging, sessionLog, trace } = await import('../../../webui/session-log.js?frame-test');
  trace('start', 'open');
  sampleFrames();
  assert.equal(sessionLog(), '');
  assert.equal(queue.size, 0);
  setSessionLogging(true);
  trace('start', 'open');
  assert.match(sessionLog(), /start open/);
  sampleFrames();
  let now = Math.ceil(performance.now());
  for (const delta of [0, 16, 20, 49.9]) {
    now += delta;
    const [key, callback] = queue.entries().next().value;
    queue.delete(key);
    callback(now);
  }
  pauseFrames();
  assert.equal(frameSummary(), '3 35 0 0 50 2');
  assert.equal(queue.size, 0);
  sampleFrames();
  setSessionLogging(false);
  assert.equal(queue.size, 0);
  assert.equal(sessionLog(), '');
  assert.equal(frameSummary(), '0 0 0 0 0 0');
});


test('locale loaders cache exactly one locale, including English', async () => {
  const { createLocaleLoader } = await import('../../../webui/locale-cache.js');
  const calls = [];
  const load = createLocaleLoader(Object.fromEntries(['en', 'es', 'ar', 'fr'].map(key => [key, () => {
    calls.push(key);
    return { label: key };
  }])));
  assert.deepEqual(calls, []);
  assert.equal(load('es').label, 'es');
  assert.equal(load('es').label, 'es');
  assert.deepEqual(calls, ['es']);
  const en = load('en');
  assert.equal(en.label, 'en');
  assert.equal(load('ar').label, 'ar');
  assert.notEqual(load('en'), en);
  assert.equal(load('constructor'), undefined);
  assert.equal(load('es').label, 'es');
  assert.deepEqual(calls, ['es', 'en', 'ar', 'en', 'es']);
});

test('all locales cover the English key set and keep interpolation variables', async () => {
  const { LANGUAGE_OPTIONS, getTranslations } = await import('../../../webui/i18n.js');
  const { getMessages } = await import('../../../webui/messages.js');
  const flatten = (source, prefix = '') => Object.fromEntries(Object.entries(source).flatMap(([key, value]) =>
    typeof value === 'object' ? Object.entries(flatten(value, prefix + key + '.')) : [[prefix + key, value]]));
  const catalog = locale => ({ ...flatten(getTranslations(locale)), ...getMessages(locale) });
  const tokens = value => [...value.matchAll(/\{\w+\}/g)].map(match => match[0]).sort();
  const english = catalog('en');
  for (const { value: locale } of LANGUAGE_OPTIONS) {
    const selected = catalog(locale);
    for (const [key, original] of Object.entries(english)) {
      assert.ok(typeof selected[key] === 'string' && selected[key].trim(), locale + ' missing ' + key);
      assert.deepEqual(tokens(selected[key]), tokens(original), locale + ' placeholders ' + key);
    }
  }
});


test('resolved labels never leak across languages or cache interpolated values', () => {
  const saved = globalThis.document;
  globalThis.document = { documentElement: {} };
  try {
    setLanguage('en');
    assert.equal(t('nav.status'), 'Status');
    assert.equal(t('hosts.scheduleHours', { hours: 24 }), 'Every 24 hours');
    assert.equal(t('hosts.scheduleHours', { hours: 48 }), 'Every 48 hours');
    setLanguage('fr');
    assert.equal(t('nav.status'), 'État');
    setLanguage('ar');
    assert.equal(t('nav.status'), 'الحالة');
    assert.equal(document.documentElement.dir, 'rtl');
    setLanguage('en');
    assert.equal(t('nav.status'), 'Status');
  } finally {
    if (saved === undefined) delete globalThis.document;
    else globalThis.document = saved;
  }
});

test('slow-frame trace is opt-in, bounded, visibility-aware and only exports fixed fields', async t => {
  const globals = ['document', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'PerformanceObserver'];
  const originals = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => { for (const [key, desc] of originals) if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; });
  let now = 0, id = 0, deliver, disconnected = 0;
  const pending = new Map();
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  globalThis.document = { hidden: false };
  globalThis.requestAnimationFrame = callback => { pending.set(++id, callback); return id; };
  globalThis.cancelAnimationFrame = key => pending.delete(key);
  globalThis.PerformanceObserver = class {
    static supportedEntryTypes = ['long-animation-frame'];
    constructor(callback) { deliver = entries => callback({ getEntries: () => entries }); }
    observe(options) { assert.deepEqual(options, { type: 'long-animation-frame' }); }
    disconnect() { disconnected++; }
  };
  const log = await import('../../../webui/session-log.js?slow-test');
  const tick = time => {
    now = time;
    const [key, callback] = pending.entries().next().value;
    pending.delete(key);
    callback(now);
  };
  log.observeFrames('hosts');
  log.noteInteraction('scroll');
  assert.equal(deliver, undefined);
  assert.equal(pending.size, 0);
  log.setSessionLogging(true);
  log.observeFrames('hosts');
  log.noteInteraction('dialog-open', undefined, 'dialog.theme');
  tick(10);
  now = 60;
  log.noteRead('hosts');
  log.noteRead('secret.example');
  tick(93);
  assert.equal(log.hitchSummary(), '93 83 hosts dialog-open hosts - - dialog.theme');
  deliver([{ startTime: 15, duration: 71, blockingDuration: 29, scripts: ['secret.example'] }]);
  assert.equal(log.hitchSummary(), '93 83 hosts dialog-open hosts 71 29 dialog.theme');
  for (let i = 1; i <= 34; i++) {
    log.noteInteraction('scroll');
    tick(93 + i * 52);
  }
  const rows = log.hitchSummary().split('|');
  assert.equal(rows.length, 30);
  assert.match(rows.at(-1), /52 hosts scroll - - - -$/);
  log.trace('features', 'open');
  assert.match(log.sessionLog(), / features open /);
  log.noteInteraction('tab', 'features');
  tick(now + 57);
  assert.match(log.hitchSummary().split('|').at(-1), /57 features tab - - - -$/);
  document.hidden = true;
  log.suspendTrace();
  log.noteInteraction('tab', 'modules');
  assert.equal(disconnected, 1);
  assert.equal(pending.size, 0);
  assert.equal(log.hitchSummary(), '');
  document.hidden = false;
  log.setSessionLogging(false);
  log.setSessionLogging(true);
  log.observeFrames('modules');
  assert.equal(log.hitchSummary(), '');
});


test('diagnostic classes never emit user data and mirror the export allowlist', async () => {
  const { cardClass, surfaceClass, DIALOG_CLASSES } = await import('../../../webui/diagnostic-classes.js');
  const { readFile } = await import('node:fs/promises');
  const index = await readFile(new URL('../../../webui/index.js', import.meta.url), 'utf8');
  for (const match of index.matchAll(/showDialog\(\{\s*([^}]+?)\btitle[,:]/g))
    assert.match(match[1], /\blogClass\b/, 'every dialog call has an explicit log class');
  const script = await readFile(new URL('../../../module/diagnostics.sh', import.meta.url), 'utf8');
  const allow = new RegExp(script.match(/NF == 8 && \$8 !~ \/([^/]+)\//)[1]);
  for (const label of DIALOG_CLASSES) assert.ok(allow.test('dialog.' + label));
  const hitchTab = new RegExp(script.match(/\$3 ~ \/(\^\(status[^/]+)\//)[1]);
  const eventTopic = new RegExp(script.match(/\$2 ~ \/(\^\(start[^/]+)\//)[1]);
  assert.ok(hitchTab.test('features') && eventTopic.test('features'));
  assert.ok(!hitchTab.test('com.private.app') && !eventTopic.test('com.private.app'));
  for (const [attr, expected] of [
    [{ action: 'preference', key: 'theme' }, 'card.theme'],
    [{ action: 'module-detail', id: 'com.private.package' }, 'card.module-detail'],
    [{ action: 'open-view', view: 'about' }, 'view.about'],
    [{ action: 'private-name' }, '-'],
  ]) {
    const result = cardClass(null, { dataset: attr });
    assert.equal(result, expected);
    assert.equal(surfaceClass(result), expected);
    assert.ok(allow.test(result));
  }
  for (const label of ['dialog./sdcard/private', 'card.com.private.package', 'view.secret', 'dialog.NotARealDialog']) {
    assert.equal(surfaceClass(label), '-');
    assert.ok(!allow.test(label));
  }
});

test('edge stretch uses native scrolling and skips irrelevant geometry reads', async t => {
  const { installEdgeStretch } = await import('../../../webui/navigation.js');
  let pendingFrame;
  const mocks = {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: fn => { pendingFrame = fn; return 1; },
    cancelAnimationFrame: () => { pendingFrame = undefined; },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; });
    globalThis[key] = value;
  }
  const handlers = new Map(), counts = { top: 0, client: 0, height: 0 };
  let scrollTop = 0;
  const page = { style: {}, offsetHeight: 700 };
  const scroller = {
    querySelector: () => page,
    addEventListener: (type, apply) => handlers.set(type, apply),
    get scrollTop() { counts.top++; return scrollTop; },
    get clientHeight() { counts.client++; return 300; },
    get scrollHeight() { counts.height++; return 700; },
  };
  installEdgeStretch(scroller);
  const gesture = (type, y) => {
    handlers.get(type)({ touches: [{ clientY: y }], target: { closest: () => false } });
    const frame = pendingFrame;
    pendingFrame = undefined;
    frame?.();
  };
  gesture('touchstart', 0);
  gesture('touchmove', 0);
  assert.deepEqual(counts, { top: 0, client: 0, height: 0 });
  gesture('touchmove', 10);
  assert.deepEqual(counts, { top: 1, client: 0, height: 0 });
  assert.equal(page.style.transformOrigin, 'center bottom');
  assert.match(page.style.transform, /^scaleY\(/);
  gesture('touchend', 10);
  assert.equal(page.style.transform, '');
  scrollTop = 400;
  gesture('touchstart', 10);
  gesture('touchmove', 0);
  assert.deepEqual(counts, { top: 2, client: 1, height: 1 });
  assert.equal(page.style.transformOrigin, 'center top');
});

test('a passive read that finishes after its route changed cannot replace data or report an obsolete error', async () => {
  for (const fail of [false, true]) {
    const response = deferred(), started = deferred();
    let current = true, reads = 0;
    const store = createStore({ async getMeta() {
      if (++reads === 1) return { name: 'existing' };
      started.resolve();
      return response.promise;
    } });
    await store.refresh(['meta']);
    const pending = store.refresh(['meta'], false, () => current);
    await started.promise;
    current = false;
    if (fail) response.reject(new Error('abandoned'));
    else response.resolve({ name: 'stale' });
    assert.equal(await pending, false);
    assert.deepEqual(store.state.resources.meta, { data: { name: 'existing' }, ready: true, loading: false, error: '' });
  }
});

test('switching logs system → kernel → system ignores the first system response and skips queued superseded sources', async () => {
  const first = deferred(), started = deferred(), calls = [];
  const store = createStore({ async readLogs(type) {
    calls.push(type);
    if (calls.length === 1) { started.resolve(); return first.promise; }
    return 'new snapshot';
  } });
  const old = store.refresh(['logs']);
  await started.promise;
  store.resetLogs('kernel');
  const obsolete = store.refresh(['logs']);
  store.resetLogs('system');
  const latest = store.refresh(['logs']);
  first.resolve('old snapshot');
  assert.deepEqual(await Promise.all([old, obsolete, latest]), [false, false, true]);
  assert.deepEqual(calls, ['system', 'system']);
  assert.equal(store.state.resources.logs.data, 'new snapshot');
});

test('completed mutation labels are bounded but failed operations remain retryable', async () => {
  const store = createStore({});
  await assert.rejects(store.mutate('retry-me', async () => { throw new Error('temporary'); }), /temporary/);
  for (let i = 0; i < 75; i++) await store.mutate('saved:' + i, async () => {});
  assert.equal(Object.values(store.state.mutations).filter(mutation => mutation.phase === 'saved').length, 64);
  assert.equal(store.state.mutations['saved:0'], undefined);
  assert.equal(store.state.mutations['saved:74'].phase, 'saved');
  assert.equal(typeof store.state.mutations['retry-me'].retry, 'function');
});

test('surfaces unexplained mount cleanup without treating stale snapshots as live', () => {
  const {state} = createStore({});
  state.route = {tab: "status", view: "", id: ""};
  state.resources.system = { ready: true, error: '', data: {bootMount: {backends: {
    magic: {state: 'failed', cleanup_incomplete: true}, overlay: {state: 'skipped'},
  }}}};
  assert.match(renderPage(state), /Mount cleanup incomplete/);
  assert.match(renderPage(state), /could not finish cleanup/);
  state.resources.system.error = 'stale';
  assert.doesNotMatch(renderPage(state), /could not finish cleanup/);
});

test('boot timing only shows bounded current evidence and identifies scan as part of mount', async () => {
  const { bootReport, bootTiming } = await import('../../../webui/boot-report.js');
  const meta = {ready: true, data: {boot_timing_ms: {apks: 0, hosts: 20, mount: 300, scan: 45, private: 'raw'}}};
  const {state} = createStore({});
  state.route = {tab: 'status', view: '', id: ''};
  state.resources.meta = meta;
  assert.match(renderPage(state), /Module discovery \(within mount pipeline\)/);
  assert.deepEqual(bootReport(state.resources).timing_ms, {apks: 0, hosts: 20, mount: 300, scan: 45});
  meta.data.boot_timing_ms.scan = 500;
  assert.equal(bootTiming(state.resources).scan, undefined);
  meta.data.boot_timing_ms.mount = 600001;
  assert.equal(bootTiming(state.resources), null);
  meta.error = 'stale';
  assert.doesNotMatch(renderPage(state), /Mount startup timings/);
});

test('support report uses available evidence only and never copies private inputs', () => {
  const ready = data => ({ ready: true, data });
  const resources = {
    system: ready({bootMount: {backends: {
      overlay: {state: 'failed', cleanup_incomplete: true, path: 'PRIVATE',
        cleanup_preview: {status: 'journal_sampled', retained: 1, unmatched: 2, path: 'PRIVATE'}},
      magic: {state: 'PRIVATE'}, kasumi: {state: 'ok', hooks: 'PRIVATE'},
    }}}),
    meta: ready({boot_timing_ms: {apks: 10, hosts: 20, mount: 50, scan: 7, bootId: 'PRIVATE'}}),
    hosts: ready({feeds: [{outcome: 'failed', reason: 'timeout', stamp: 42, url: 'PRIVATE'},
      {outcome: 'failed', reason: 'PRIVATE', stamp: 0}, {outcome: 'updated'}]}),
  };
  const offline = {kind: 'kasumi-kmi-package-diff', runtime_load: 'unmeasured', regressed_targets: 1,
    counts: {unchanged: 0, changed: 0, added: 0, removed: 1, absent_both: 0, unmeasured: 0},
    targets: [{path:'PRIVATE'}]};
  const result = supportReport(resources, offline);
  assert.deepEqual(result.timing_ms, {apks: 10, hosts: 20, mount: 50, scan: 7});
  assert.deepEqual(result.backends, {magic: null, overlay: {state: 'failed', reason: 'cleanup_incomplete',
    cleanup: {status: 'journal_sampled', retained: 1, unmatched: 2}}});
  assert.equal(result.hosts.failed_cached, 1);
  assert.equal(result.hosts.failed_no_cache, 1);
  assert.equal(result.hosts.failures_by_reason.timeout, 1);
  assert.equal(result.hosts.failures_by_reason.unknown, 1);
  assert.equal(result.offline_kmi.regressed_targets, 1);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|kasumi|saved_config/);
  resources.meta.loading = true;
  resources.system.error = 'PRIVATE';
  resources.hosts.ready = false;
  const unavailable = supportReport(resources, null);
  assert.equal(unavailable.timing_ms, null);
  assert.equal(unavailable.backends.overlay, null);
  assert.equal(unavailable.hosts, null);
  assert.equal(unavailable.offline_kmi, null);
});

test('small legacy shell fragments reuse inert templates without sharing live nodes', () => {
  let parses = 0;
  const owner = {
    activeElement: null,
    createElement() {
      const content = fakeElement('DIV');
      return { content, set innerHTML(markup) {
        parses++;
        content.insertBefore(fakeElement('MD-TEXT-BUTTON', { 'data-key': 'cancel', 'data-label': markup }), null);
      } };
    },
  };
  const parent = fakeElement('DIV');
  const other = fakeElement('DIV');
  parent.ownerDocument = other.ownerDocument = owner;
  const previous = globalThis.document;
  globalThis.document = owner;
  try {
    for (let i = 0; i < 100; i++) patchHtml(parent, i % 2 ? 'cancel B' : 'cancel A', true, true);
    assert.equal(parses, 2);
    assert.equal(parent.firstChild.getAttribute('data-label'), 'cancel B');
    parent.firstChild.setAttribute('data-label', 'locally changed');
    patchHtml(other, 'cancel B', true, true);
    assert.equal(parses, 2);
    assert.notEqual(other.firstChild, parent.firstChild);
    assert.equal(other.firstChild.getAttribute('data-label'), 'cancel B');
    patchHtml(other, 'cancel A', true);
    assert.equal(parses, 3, 'non-opted-in renderers do not reuse cached templates');
    for (let i = 0; i < 9; i++) patchHtml(parent, 'next ' + i, true, true);
    patchHtml(parent, 'cancel B', true, true);
    assert.equal(parses, 13, 'old entries are evicted');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
