// SPDX-License-Identifier: MIT
// Usage: node tools/webui/tests/kasumi-contract.mjs /path/to/kasumi-next
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseOfflineReport, redactOfflineReport } from '../../../webui/offline-report.js';

if (process.argv.length !== 3) {
  console.error('Usage: node tools/webui/tests/kasumi-contract.mjs /path/to/kasumi-next');
  process.exit(2);
}
const source = resolve(process.argv[2]);
const work = mkdtempSync(join(tmpdir(), 'kasumi-contract-'));
const save = (name, data) => {
  const file = join(work, name);
  writeFileSync(file, JSON.stringify(data));
  return file;
};
function run(script, args, input, status = 0) {
  const result = spawnSync('python3', [join(source, 'tools', script), ...args], {
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8', timeout: 10_000, maxBuffer: 1_050_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr);
  return JSON.parse(result.stdout);
}
const load = value => parseOfflineReport(JSON.stringify(value));
try {
  const secret = 'DO_NOT_SHARE_TEST_INPUT';
  const paths = ['/qa/' + secret, '/qa/other'];
  const declarations = targets => ({ schema: 1, operations: targets.map((target, idx) => ({ module: 'qa' + idx, target })) });
  const baseline = save('baseline.json', declarations(paths.slice(0, 1)));
  const plan = run('mount_preview/preview.py', ['--baseline', baseline], declarations(paths));
  const planUi = load(plan);
  assert.equal(planUi.kind, 'kasumi-next-plan-summary');
  assert.deepEqual(planUi.declaration_delta, { added: 1, removed: 0, equal: false });
  assert.equal(planUi.live_mounts, 'not_inspected');
  assert.deepEqual(redactOfflineReport(planUi), planUi);
  assert.ok(!JSON.stringify(planUi).includes(plan.plan_semantic_sha256));
  const conflicting = run('mount_preview/preview.py', [], {
    schema: 1,
    operations: ['a', 'b'].map(module => ({ module, target: paths[0] })),
  }, 1);
  assert.match(JSON.stringify(conflicting), /DO_NOT_SHARE_TEST_INPUT/);
  const conflictUi = load(conflicting);
  assert.equal(conflictUi.exact_conflicts, 1);
  assert.doesNotMatch(JSON.stringify(redactOfflineReport(conflictUi)), /DO_NOT_SHARE_TEST_INPUT/);
  assert.throws(() => load({ ...plan, schema: 2 }));
  const { declaration_delta: _delta, plan_semantic_sha256: _hash, ...legacyPlan } = plan;
  assert.equal(load(legacyPlan).operation_count, 2);

  const pkg = save('package.json', {
    schema: 1, runtime_load: 'unmeasured', status: 'candidate_found', kernel_kmi: 'android16-6.12',
    label_match: 'passed', elf_header: 'passed', package_sha256: secret, expected_member: paths[0],
  });
  const summary = run('support_report/report.py', ['--kmi', pkg, '--format', 'json']);
  const supportUi = load(summary);
  assert.equal(supportUi.kind, 'kasumi-next-support-summary');
  assert.equal(supportUi.package.checks.label_match, 'passed');
  assert.equal(supportUi.kasumi_runtime, 'unmeasured');
  assert.equal(supportUi.android_device_compatibility, 'unmeasured');
  assert.doesNotMatch(JSON.stringify(redactOfflineReport(supportUi)), /DO_NOT_SHARE_TEST_INPUT/);
  assert.throws(() => load({ ...summary, schema: 2 }));
  assert.throws(() => load({ ...summary, kasumi_runtime: 'passed' }));
  assert.throws(() => load({ ...summary, package: { ...summary.package, checks: {} } }));
  console.log('Kasumi CLI → Kagami importer: schema, legacy input, redaction and evidence checks passed.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
