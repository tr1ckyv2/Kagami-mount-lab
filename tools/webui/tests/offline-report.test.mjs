import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_REPORT_LENGTH, parseOfflineReport, redactOfflineReport } from '../../../webui/offline-report.js';

const inventory = { schema_version: 1, kind: 'kagami-module-inventory', elapsed_ms: 12.3,
  complete: true, details_truncated: false,
  counts: { modules: 2, files: 5, conflicts: 1, skipped_symlinks: 0, errors: 0 },
  conflicts: [{ target: '/system/etc/private', modules: ['alpha', 'beta'] }] };
const parse = report => parseOfflineReport(JSON.stringify(report));

test('validates inventory and exports only whitelisted counts and flags', () => {
  const parsed = parse({ ...inventory, privateField: '/home/secret', counts: { ...inventory.counts, extra: 3 } });
  assert.deepEqual(parsed, inventory);
  const summary = redactOfflineReport(parsed);
  assert.deepEqual(summary.conflicts, []);
  assert.equal(parse(summary).counts.conflicts, 1);
  assert.doesNotMatch(JSON.stringify(summary), /alpha|beta|private|secret/);
  const incomplete = parse({ ...inventory, complete: false, details_truncated: true });
  assert.equal(redactOfflineReport(incomplete).complete, false);
  assert.equal(redactOfflineReport(incomplete).details_truncated, true);
});

test('normalizes source checks without revealing labels or details', () => {
  const parsed = parse({ schema_version: 1, elapsed_ms: 0, checks: [
    { name: '/private/new', status: 'pass', detail: 'secret' }, { status: 'unmeasured' }, { status: 'fail' },
  ] });
  assert.deepEqual(parsed.counts, { pass: 1, fail: 1, unmeasured: 1 });
  assert.deepEqual(parse(redactOfflineReport(parsed)), parsed);
  assert.doesNotMatch(JSON.stringify(parsed), /private|secret/);
});

test('rejects invalid versions, counts, duplicate targets, unsupported shapes and oversized input', () => {
  for (const invalid of [null, { ...inventory, schema_version: 2 }, { ...inventory, elapsed_ms: -1 },
    { ...inventory, complete: 'false' }, { ...inventory, counts: { ...inventory.counts, files: -1 } },
    { ...inventory, counts: { ...inventory.counts, errors: 1 } },
    { ...inventory, counts: { ...inventory.counts, conflicts: 2 }, conflicts: [...inventory.conflicts, ...inventory.conflicts] }]) {
    assert.throws(() => parse(invalid));
  }
  assert.throws(() => parseOfflineReport(' '.repeat(MAX_REPORT_LENGTH + 1)));
});
