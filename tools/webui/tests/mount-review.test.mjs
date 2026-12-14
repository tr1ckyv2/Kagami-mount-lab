import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleConflictSummary, mountReviewEvidence, validateBackendPreviews } from '../../../webui/mount-review.js';

test('finds exact and ancestor conflicts, including modules on descendant-only paths', () => {
  const rows = [
    { file: '/system/a', modules: ['a', 'b'] },
    { file: '/system/b', modules: ['x'], descendants: [
      {file: '/system/b/one', modules: ['a']}, {file: '/system/b/two', modules: ['z']},
    ] },
    { file: '/system/c', modules: ['b', 'c'] },
  ];
  const result = moduleConflictSummary(rows, 'a');
  assert.equal(result.count, 2);
  assert.deepEqual(result.rows.map(row => row.file), ['/system/a', '/system/b']);
  assert.deepEqual(result.rows[1].descendants.map(row => row.file), ['/system/b/one']);
  assert.equal(moduleConflictSummary(rows, 'x').rows[0].descendants.length, 2);
});

test('bounds rendered rows and nested paths without altering the conflict count', () => {
  const rows = Array.from({length: 30}, (_, i) => ({file: '/system/' + i, modules: ['a'],
    descendants: Array.from({length: 20}, (_, j) => ({file: '/system/' + i + '/' + j, modules: ['b']}))}));
  const summary = moduleConflictSummary(rows, 'a');
  assert.equal(summary.count, 30);
  assert.equal(summary.rows.length, 8);
  assert.equal(summary.rows[0].descendants.length, 8);
  assert.equal(summary.rows[0].omitted, 12);
});

test('keeps live module state separate from boot and rejects stale errored snapshots', () => {
  const module = {runtime: {state: 'mounted', backend: 'overlay'}};
  const system = {ready: true, data: {bootMount: {backends: {kasumi: {state: 'skipped'}}}}};
  assert.deepEqual(mountReviewEvidence(module, system), {observed: 'mounted', backend: 'overlay', boot: 'skipped'});
  assert.deepEqual(mountReviewEvidence({runtime: {...module.runtime, error: {}}}, {...system, error: 'Disconnected'}),
    {observed: 'unknown', backend: null, boot: 'unknown'});
});

test('imported evidence stays separate, and duplicate rows do not inflate counts', async () => {
  const { importedModuleResult } = await import('../../../webui/mount-review.js');
  const item = {module: 'a', target: '/system/a', state: 'unknown', reason: 'not_observed'};
  const input = {schema: 1, kind: 'mount-boot-result', boot_id: 'boot-a', plan_sha256: '1'.repeat(64), operations: [item]};
  assert.equal(importedModuleResult(JSON.stringify(input), 'a').totals.unknown, 1);
  assert.equal(importedModuleResult(JSON.stringify(input), 'b').count, 0);
  input.operations.push(item);
  assert.throws(() => importedModuleResult(JSON.stringify(input), 'a'));
});

test('rejects invalid observation rows even outside the selected module', async () => {
  const { importedModuleResult } = await import('../../../webui/mount-review.js');
  const report = {schema: 1, kind: 'mount-boot-result', boot_id: 'boot-a', plan_sha256: '1'.repeat(64)};
  const valid = {module: 'a', target: '/synthetic/a', state: 'applied', reason: 'verified'};
  const external = {...valid, module: 'b'};
  for (const operations of [
    [valid, {...external, reason: 'io_error'}],
    [valid, {...external, target: '/synthetic/../a'}],
    [valid, {...external, target: '/synthetic/' + 'ş'.repeat(3000)}],
    [valid, {...external, target: '/synthetic/\u0000bad'}],
    [valid, {...external, state: 'toString'}],
    [valid, external, external],
  ]) {
    assert.throws(() => importedModuleResult(JSON.stringify({...report, operations}), 'a'));
  }
  assert.equal(importedModuleResult(JSON.stringify({...report, operations: [valid, external]}), 'a').count, 1);
});

test('keeps at most eight matching descendants when the module only owns children', () => {
  const children = Array.from({length: 100}, (_, i) => ({file: '/system/a/' + i, modules: [i % 2 ? 'a' : 'b']}));
  const summary = moduleConflictSummary([{file: '/system/a', modules: ['parent'], descendants: children}], 'a');
  assert.equal(summary.count, 1);
  assert.deepEqual(summary.rows[0].descendants, children.filter(child => child.modules.includes('a')).slice(0, 8));
  assert.equal(summary.rows[0].omitted, 42);
});

test('surfaces failures and unverified paths ahead of successful rows', async () => {
  const { importedModuleResult } = await import('../../../webui/mount-review.js');
  const operations = Array.from({length: 20}, (_, i) => ({
    module: 'a', target: '/synthetic/' + i, state: 'applied', reason: 'verified',
  }));
  operations.push({module: 'a', target: '/synthetic/unknown', state: 'unknown', reason: 'not_observed'},
    {module: 'a', target: '/synthetic/failed', state: 'failed', reason: 'io_error'});
  const summary = importedModuleResult(JSON.stringify({
    schema: 1, kind: 'mount-boot-result', boot_id: 'boot-test', plan_sha256: '1'.repeat(64), operations,
  }), 'a');
  assert.equal(summary.count, 22);
  assert.equal(summary.rows.length, 8);
  assert.deepEqual(summary.rows.slice(0, 2).map(row => row.state), ['failed', 'unknown']);
});

test('validates only known ordinary previews and strips extra controller fields', () => {
  const previews = {
    auto: { backend: 'magic', reason: 'direct_files', secret: 'not retained' },
    overlay: { backend: 'overlay', reason: 'explicit' },
    magic: { backend: 'unknown', reason: 'pending_update' },
    none: { backend: 'none', reason: 'disabled' },
  };
  const accepted = validateBackendPreviews(previews);
  assert.deepEqual(accepted.auto, { backend: 'magic', reason: 'direct_files' });
  assert.throws(() => validateBackendPreviews({ ...previews,
    overlay: { backend: 'kasumi', reason: 'explicit' } }));
  assert.throws(() => validateBackendPreviews({ ...previews,
    overlay: { backend: 'magic', reason: 'explicit' } }));
  assert.throws(() => validateBackendPreviews({ ...previews,
    none: { backend: 'none', reason: '__proto__' } }));
  assert.throws(() => validateBackendPreviews({ ...previews, none: null }));
});
