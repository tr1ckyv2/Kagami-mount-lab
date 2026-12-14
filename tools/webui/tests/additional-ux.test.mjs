import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleFilters, moduleMatches, conflictModuleIds, moduleRole, savedViews, saveView } from '../../../webui/module-views.js';
import { readLocalHelp, MAX_HELP_BYTES } from '../../../webui/offline-help.js';
import { getMessages } from '../../../webui/messages.js';
import { LANGUAGE_OPTIONS } from '../../../webui/i18n.js';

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
