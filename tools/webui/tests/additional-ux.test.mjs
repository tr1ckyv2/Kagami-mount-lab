import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleFilters, moduleMatches, conflictModuleIds, moduleRole, savedViews, saveView } from '../../../webui/module-views.js';
import { readLocalHelp, MAX_HELP_BYTES } from '../../../webui/offline-help.js';
import { getMessages } from '../../../webui/messages.js';
import { LANGUAGE_OPTIONS } from '../../../webui/i18n.js';
import { clearLogSearchIndex, logResultView, moduleResults } from '../../../webui/pages.js';

test('module status keeps declared identity, staged updates and live mount evidence distinct', () => {
  const provider = { id: 'yukizygisk', disabled: true, pending: true, nativeOnly: true,
    runtime: { state: 'mounted', backend: 'native' } };
  assert.equal(moduleRole(provider), 'ui.zygiskProvider');
  assert.equal(moduleRole({ id: 'zygisk_vector' }), 'ui.xposedFramework');
  assert.equal(moduleRole({ id: 'unverified-zygisk-fork', name: 'ReZygisk' }), null);
  assert.equal(moduleMatches(provider, 'active'), false);
  assert.equal(moduleMatches(provider, 'pending'), true);
  assert.equal(moduleMatches(provider, 'pending', { readFailed: true }), false);
  assert.equal(moduleMatches(provider, 'unknown'), true);
  assert.equal(moduleMatches({ runtime: { state: 'partial', backend: 'magic' } }, 'active'), true);
});

test('conflict filter indexes exact roots and nested owners without inferring findings', () => {
  const rows = [{ modules: ['a'], descendants: [{ modules: ['b'] }] }, { modules: ['c'] }];
  const conflicts = conflictModuleIds(rows);
  assert.equal(conflictModuleIds(rows), conflicts);
  assert.equal(conflictModuleIds(undefined), null);
  assert.equal(moduleMatches({ id: 'b' }, 'conflict', { conflicts }), true);
  assert.equal(moduleMatches({ id: 'd' }, 'conflict', { conflicts }), false);
  assert.equal(moduleMatches({ id: 'b' }, 'conflict'), false);
});

test('saved module views are normalized, bounded, and replace names deterministically', () => {
  let rows = savedViews([{ name: ' Example ', query: 'x'.repeat(200), filter: '__proto__' }]);
  assert.deepEqual(rows, [{ name: 'Example', filter: 'all', query: 'x'.repeat(120), order: 'default' }]);
  rows = saveView(rows, 'Example', { filter: 'conflict', order: 'name' });
  assert.deepEqual(rows, [{ name: 'Example', filter: 'conflict', query: '', order: 'name' }]);
  for (const name of ['a','b','c','d']) rows = saveView(rows, name, {});
  assert.equal(rows.length, 5);
  assert.equal(saveView(rows, 'e', {}), null);
  assert.equal(saveView(rows, 'bad\nname', {}), null);
});

test('local documentation is bounded UTF-8 and returns markup only as raw text', async () => {
  const js = '<script>throw Error("should only be displayed")</script>';
  const file = (name, value, size) => {
    const buffer = Uint8Array.from(typeof value === 'string' ? new TextEncoder().encode(value) : value).buffer;
    return { name, size: size ?? buffer.byteLength, arrayBuffer: async () => buffer };
  };
  assert.equal(await readLocalHelp(file('README.md', js)), js);
  await assert.rejects(() => readLocalHelp(file('bad.md', [0xff])));
  await assert.rejects(() => readLocalHelp(file('upload.html', '<h1>')));
  await assert.rejects(() => readLocalHelp(file('too-big.txt', 'a', MAX_HELP_BYTES + 1)));
});

test('all locales define additional UX messages and stable filter choices', () => {
  const keys = Object.keys(getMessages('en')).filter(key => key.startsWith('newUx.'));
  assert.ok(keys.length > 20);
  assert.equal(new Set(moduleFilters.map(([id]) => id)).size, moduleFilters.length);
  for (const { value } of LANGUAGE_OPTIONS) {
    const messages = getMessages(value);
    for (const key of keys) assert.ok(messages[key], `${value} missing ${key}`);
  }
});

test('large module text search keeps prefix, edits, order, live filters and replacement snapshots independent', () => {
  const modules = Array.from({ length: 180 }, (_, i) => ({
    id: `module_${i}`, name: i % 5 ? `Other ${i}` : `Scan target ${i}`,
    description: i % 11 ? 'fixture' : 'special fixture',
    pending: i % 2 === 0,
    runtime: { backend: 'overlay', state: i % 3 ? 'unmounted' : 'mounted' },
  })).reverse();
  const resource = { ready: true, data: modules };
  const state = { resources: { modules: resource }, moduleOrder: 'default', moduleFilter: 'all' };
  const ids = () => [...moduleResults(state).matchAll(/data-action="module-detail" data-id="([^"]+)"/g)].map(match => match[1]);
  const check = (query, filter = 'all', order = 'default') => {
    Object.assign(state, { moduleSearch: query, moduleFilter: filter, moduleOrder: order });
    const expected = resource.data.filter(module =>
      `${module.name} ${module.id} ${module.description}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()) &&
      moduleMatches(module, filter, { readFailed: Boolean(resource.error) }),
    );
    if (order === 'name') {
      const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
      expected.sort((a, b) => collator.compare(a.name, b.name));
    }
    assert.deepEqual(ids(), expected.map(module => module.id));
  };
  check('S');
  check('Scan');
  check('Scan target 1');
  check('SCAN TARGET 1', 'pending');
  check('scan target 1', 'active', 'name');
  check('scan', 'all', 'name');
  check('missing');
  check('missing extended');
  check('special');
  check('');
  resource.data = modules.map(module => ({ ...module, description: 'replacement snapshot' }));
  check('replacement');
  check('replacement snapshot', 'pending');
  resource.error = 'fixture read error';
  check('replacement snapshot', 'active');
});


test('log search keeps line-by-line Unicode matching and output across query changes', () => {
  clearLogSearchIndex();
  const text = '\n[INFO] ΟΣ\n[I] İ I\n[NOTE] e\u0301 É\n[WARN] ΟΣ\u0301 foo\r\n[ERROR] foo <img>\0\n';
  const s = { logSearch: '', resources: { logs: { ready: true, data: text } } };
  for (const query of ['[', '[w', '[W', 'ΟΣ', 'ς', 'i', 'é', 'e\u0301', 'foo', 'foo ', 'foo', 'missing', 'FOO', '', '[', 'foo']) {
    s.logSearch = query;
    const needle = query.toLocaleLowerCase();
    const expected = needle ? text.split('\n').filter(line => line.toLocaleLowerCase().includes(needle)).join('\n') : text;
    const view = logResultView(s);
    assert.equal(view.text ?? '', expected, query);
    if (!expected) assert.match(view.markup, /empty-state/);
  }
  s.resources.logs.data = '[ERROR] new foo';
  assert.equal(logResultView(s).text, '[ERROR] new foo');
  s.resources.logs.ready = false;
  assert.deepEqual(logResultView(s), { markup: '' });
});

test('log search reuses unchanged results when typing, backspacing, and clearing', () => {
  clearLogSearchIndex();
  const text = Array.from({ length: 101 }, (_, i) => 'Retry operation ' + i).join('\n');
  const s = { logSearch: 'r', resources: { logs: { ready: true, data: text } } };
  const filtered = logResultView(s);
  assert.equal(filtered.chunks.length, 2);
  assert.equal(filtered.chunks.map(x => x.text).join(''), text);
  for (const query of ['ret', 're', 'RETRY', '']) {
    s.logSearch = query;
    const view = logResultView(s);
    assert.equal(view.text, text);
    if (query) assert.equal(view, filtered, query);
  }
  s.logSearch = 'retry';
  assert.equal(logResultView(s), filtered);
});
