import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewHostsImport } from '../../../webui/hosts-import.js';

test('AdAway uses only enabled, unambiguous, exact supported rules', () => {
  const record = (host, data = {}) => ({ host, enabled: true, ...data });
  const url = (url, data = {}) => ({ url, enabled: true, allow: false, redirect: false, ...data });
  const backup = JSON.stringify({
    sources: [url('https://example.com/list'), url('https://example.com/skip', { allow: true }),
      url('https://example.com/another', { enabled: false }), url('http://example.com/untrusted')],
    blocked: [record('ads.example'), record('SEEN.example'), record('contradiction.example')],
    allowed: [record('*.bad.example'), record('contradiction.example'), record('fine.example')],
    redirected: [record('local.example', { redirect: '192.0.2.9' }),
      record('no.example', { redirect: '2001:db8::1' })],
  });
  const settings = { deny: ['seen.example'] };
  const result = previewHostsImport('adaway', backup, settings);
  assert.deepEqual(result.additions, { sources: ['https://example.com/list'], allow: ['fine.example'],
    deny: ['ads.example'], mappings: ['192.0.2.9 local.example'] });
  assert.deepEqual(result.skipped, { disabled: 1, duplicate: 1, unsupported: 3, invalid: 1,
    conflict: 2, limit: 0 });
  assert.deepEqual(settings, { deny: ['seen.example'] });
});

test('bindhosts preview accepts named local exports and reports unsupported semantics', () => {
  const result = previewHostsImport('bindhosts', {
    'sources.txt': 'https://a.example/file # comment\ndisabled|https://b.example/skip\n',
    'sources_whitelist.txt': 'https://a.example/remote-allow',
    'whitelist.txt': '*.wild.example\nOK.example\n',
    'blacklist.txt': 'existing.example\nbad;command.example\nblocked.example',
    'custom.txt': '192.0.2.22 redir.example\n192.0.2.23 redir.example\n',
  }, { allow: ['existing.example'] });
  assert.deepEqual(result.additions, { sources: ['https://a.example/file'], allow: ['ok.example'],
    deny: ['blocked.example'], mappings: [] });
  assert.deepEqual(result.skipped, { disabled: 1, duplicate: 0, unsupported: 2, invalid: 1,
    conflict: 3, limit: 0 });
});

test('preview bounds input and reports when source count cannot fit', () => {
  assert.throws(() => previewHostsImport('adaway', '{}'), /Not an AdAway/);
  assert.throws(() => previewHostsImport('bindhosts', { '../../sources.txt': '' }), /Unknown/);
  assert.throws(() => previewHostsImport('bindhosts', { 'custom.txt': 'x'.repeat(1048577) }), /oversized/);
  const result = previewHostsImport('bindhosts', { 'sources.txt': 'https://a.example/new' }, {
    sources: Array.from({ length: 16 }, (_, n) => 'https://a.example/' + n),
  });
  assert.equal(result.skipped.limit, 1);
  assert.equal(result.counts.sources, 0);
});
