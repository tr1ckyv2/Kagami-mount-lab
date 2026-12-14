import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleConflictSummary, mountReviewEvidence } from '../../../webui/mount-review.js';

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
