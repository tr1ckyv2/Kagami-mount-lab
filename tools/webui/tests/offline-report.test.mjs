import assert from 'node:assert/strict';
import test from 'node:test';
import { compareOfflineReports, MAX_REPORT_LENGTH, parseOfflineReport, redactOfflineComparison, redactOfflineReport } from '../../../webui/offline-report.js';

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

test('compares targets and owner changes without mistaking order for a change', () => {
  const shared = { target: '/system/shared', modules: ['alpha', 'beta'] };
  const changed = { target: '/system/changed', modules: ['alpha', 'beta'] };
  const before = parse({ ...inventory, counts: { ...inventory.counts, modules: 3, conflicts: 3 }, conflicts: [shared, changed, inventory.conflicts[0]] });
  const after = parse({ ...inventory, counts: { ...inventory.counts, modules: 3, conflicts: 3 }, conflicts: [
    { ...shared, modules: ['beta', 'alpha'] },
    { ...changed, modules: ['alpha', 'gamma'] },
    { target: '/system/new', modules: ['beta', 'gamma'] },
  ] });
  const diff = compareOfflineReports(before, after);
  assert.equal(diff.mode, 'details');
  assert.equal(diff.counts.conflicts.delta, 0);
  assert.deepEqual(diff.changes.added.map(entry => entry.target), ['/system/new']);
  assert.deepEqual(diff.changes.resolved.map(entry => entry.target), ['/system/etc/private']);
  assert.deepEqual(diff.changes.changed[0], { target: '/system/changed', before: ['alpha', 'beta'], after: ['alpha', 'gamma'] });
  const summary = redactOfflineComparison(diff);
  assert.deepEqual(summary.target_changes, { added: 1, resolved: 1, changed: 1 });
  assert.doesNotMatch(JSON.stringify(summary), /\/system|alpha|beta|gamma/);
});

test('redacted or truncated comparison omits target claims, incomplete scans omit deltas', () => {
  const before = parse(inventory);
  const countsOnly = parse(redactOfflineReport(before));
  for (const after of [countsOnly, parse({ ...inventory, details_truncated: true })]) {
    const diff = compareOfflineReports(before, after);
    assert.equal(diff.mode, 'counts');
    assert.equal(diff.changes, null);
    assert.equal(redactOfflineComparison(diff).target_changes, null);
  }
  const partial = parse({ ...inventory, complete: false, conflicts: [], counts: { ...inventory.counts, conflicts: 0 } });
  const diff = compareOfflineReports(before, partial);
  assert.equal(diff.mode, 'partial');
  assert.deepEqual(diff.counts.conflicts, { before: 1, after: 0, delta: null });
  assert.equal(diff.changes, null);
});

test('compares source health by status counts and rejects a different report type', () => {
  const first = parse({ schema_version: 1, elapsed_ms: 0, checks: [{ status: 'unmeasured' }] });
  const second = parse({ schema_version: 1, elapsed_ms: 0, checks: [{ status: 'pass' }] });
  assert.equal(compareOfflineReports(first, second).counts.unmeasured.delta, -1);
  assert.equal(compareOfflineReports(first, second).mode, 'counts');
  assert.equal(compareOfflineReports(first, parse(inventory)), null);
});

test('boot report ignores stale and unrecognized fields', async () => {
  const { bootReport } = await import('../../../webui/boot-report.js');
  const recover = { ready: true, data: { mounting_disabled: true, boot_attempts: 3, max_attempts: 3, private: 'private-data' } };
  const meta = { ready: true, data: { mount_stage_result: '7', path: '/private/path' } };
  const report = bootReport({ recovery: recover, meta });
  assert.deepEqual(report.signals, ['protection_paused', 'mount_failed']);
  assert.equal(report.mount_exit_code, 7);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  const stale = bootReport({ recovery: { ...recover, error: 'stale' }, meta: { ...meta, error: 'stale' } });
  assert.deepEqual(stale.signals, ['snapshot_unavailable']);
  assert.equal(stale.mount_exit_code, null);
  assert.equal(stale.unconfirmed_boots, null);
  const observing = { ...recover, data: { ...recover.data, mounting_disabled: false } };
  for (const stage of ['running', '0', '256', 'unrecognized']) {
    assert.deepEqual(bootReport({ recovery: observing, meta: { ready: true, data: { mount_stage_result: stage } } }).signals, []);
  }
});

test('previews Android RRO evidence without retaining package names or overstating absence', () => {
  const report = {
    schema_version: 1, kind: 'kagami-rro-preflight', declaration: 'declared_rro',
    observed: 'not_listed', expected: 'enabled', comparison: 'matches',
    target_name_declared: true, resources_map_declared: true,
    package: 'private.overlay', target_package: 'private.target',
  };
  const unmeasured = parse(report);
  assert.equal(unmeasured.comparison, 'unmeasured');
  assert.doesNotMatch(JSON.stringify(redactOfflineReport(unmeasured)), /private/);
  const mismatch = parse({ ...report, observed: 'disabled' });
  assert.equal(mismatch.comparison, 'differs');
  assert.equal(compareOfflineReports(unmeasured, mismatch), null);
  assert.throws(() => parse({ ...report, declaration: 'invalid', observed: 'enabled' }));
});

test('IPv4 DNS reports saved, pending and verified boot states separately', async () => {
  const { dnsProfileArgs, parseDnsStatus } = await import('../../../webui/dns.js');
  const lines = (boot, profile = 'quad9') => [profile, 'custom 1.1.1.1 1.0.0.1', boot].join('\n');
  assert.deepEqual(dnsProfileArgs('custom', '1.1.1.1'), ['custom', '1.1.1.1', '1.1.1.1']);
  assert.throws(() => dnsProfileArgs('custom', '1.1.1.256'));
  assert.throws(() => dnsProfileArgs('custom', '::1'));
  assert.throws(() => dnsProfileArgs('anything-else'));
  assert.equal(parseDnsStatus(lines('pending (Android settings)')).state, 'pending');
  assert.equal(parseDnsStatus(lines('blocked (Android Private DNS)')).state, 'blocked');
  assert.equal(parseDnsStatus(lines('quad9 (IPv4)'), 'unknown').state, 'unknown');
  const verified = parseDnsStatus(lines('quad9 (IPv4)', 'off'), 'connected quad9 (IPv4)');
  assert.deepEqual(verified, { profile: 'off', custom: ['1.1.1.1', '1.0.0.1'], applied: 'quad9', state: 'connected' });
  assert.equal(parseDnsStatus(lines('constructor')).state, 'unknown');
});

test("Kasumi support summaries preserve only fixed evidence and are re-importable", () => {
  const pkg = { scope: "device_label", status: "candidate_found", kmi: "android16-6.12", asset: "private-path",
    checks: { package_sha256_check: "unmeasured", vermagic_check: "failed", label_match: "passed", elf_header: "passed", crc_integrity: "unmeasured" } };
  const qemu = { status: "passed", output: "private-log", checks: { guest_init: "passed", fixture_read: "passed",
    guest_end: "passed", clean_shutdown: "passed", kernel_fault_scan: "passed" } };
  const raw = { schema: 1, evidence: "supplied_offline_reports", package: pkg, stock_arm64_qemu: qemu,
    kasumi_runtime: "unmeasured", android_device_compatibility: "unmeasured" };
  const parsed = parse(raw);
  assert.equal(parsed.kind, "kasumi-next-support-summary");
  assert.equal(parsed.package.checks.vermagic_check, "failed");
  assert.equal(parsed.stock_arm64_qemu.status, "passed");
  const shared = redactOfflineReport(parsed);
  assert.doesNotMatch(JSON.stringify(shared), /private-/);
  assert.deepEqual(parse(shared), parsed);
  assert.equal(compareOfflineReports(parsed, parsed).checks.qemu.after, "passed");
  for (const bad of [{ ...raw, kasumi_runtime: "passed" }, { ...raw, package: { ...pkg, status: "custom" } },
                     { ...raw, package: { ...pkg, kmi: "/private/" } },
                     { ...raw, stock_arm64_qemu: { ...qemu, checks: { ...qemu.checks, guest_end: "failed" } } }]) {
    assert.throws(() => parse(bad), /invalid/i);
  }
});

test("Kasumi plan reports keep counts but never target paths or module IDs", () => {
  const privateRow = { target: "/private/file", modules: ["private-a", "private-b"] };
  const raw = { schema: 1, status: "conflicts_found", live_mounts: "not_inspected", operation_count: 4,
    exact_conflicts: [privateRow], file_ancestor_conflicts: [privateRow],
    comparison: { new: [privateRow], resolved: [privateRow], changed: [], unchanged: 0 },
    regressions: [privateRow] };
  const parsed = parse(raw);
  assert.equal(parsed.kind, "kasumi-next-plan-summary");
  assert.equal(parsed.exact_conflicts, 1);
  assert.equal(parsed.file_ancestor_conflicts, 1);
  assert.equal(parsed.regressions, 1);
  assert.deepEqual(parsed.comparison, { new: 1, resolved: 1, changed: 0, unchanged: 0 });
  assert.equal(compareOfflineReports(parsed, parsed).counts.exact_conflicts.delta, 0);
  const shared = redactOfflineReport(parsed);
  assert.doesNotMatch(JSON.stringify(shared), /private/);
  assert.deepEqual(parse(shared), parsed);
  assert.throws(() => parse({ ...raw, status: "no_declared_conflicts" }), /invalid/i);
  assert.throws(() => parse({ ...raw, live_mounts: "verified" }), /invalid/i);
});

test("Kasumi compares plan counts without asserting identical targets", () => {
  const plan = (exact, regression) => parse({ schema: 1, status: exact ? "conflicts_found" : "no_declared_conflicts",
    live_mounts: "not_inspected", operation_count: 4, exact_conflicts: Array(exact).fill({ target: "/private" }),
    file_ancestor_conflicts: [], ...(regression ? { regressions: [{}] } : {}) });
  const diff = compareOfflineReports(plan(2, true), plan(1, false));
  assert.equal(diff.mode, "kasumi-summary");
  assert.deepEqual(diff.counts.exact_conflicts, { before: 2, after: 1, delta: -1 });
  assert.equal(diff.changes, null);
  assert.equal(Object.hasOwn(diff.counts, "regressions"), false);
  assert.doesNotMatch(JSON.stringify(redactOfflineComparison(diff)), /private/);
});

test("Kasumi compares only common scopes and includes stock guest state separately", () => {
  const flags = { package_sha256_check: "unmeasured", vermagic_check: "unmeasured",
    label_match: "passed", elf_header: "passed", crc_integrity: "unmeasured" };
  const qemuChecks = { guest_init: "passed", fixture_read: "passed", guest_end: "passed",
    clean_shutdown: "passed", kernel_fault_scan: "passed" };
  const support = (kmi, qemu) => parse({ schema: 1, evidence: "supplied_offline_reports",
    package: { scope: "device_label", status: "candidate_found", kmi, checks: flags },
    stock_arm64_qemu: qemu ? { status: qemu, checks: qemuChecks } : null,
    kasumi_runtime: "unmeasured", android_device_compatibility: "unmeasured" });
  assert.equal(compareOfflineReports(support("android16-6.12"), support("android14-6.1")), null);
  const mixed = compareOfflineReports(support("android16-6.12", "passed"), support("android14-6.1", "failed"));
  assert.deepEqual(mixed.checks, { qemu: { before: "passed", after: "failed" } });
  assert.deepEqual(redactOfflineComparison(mixed).checks, mixed.checks);
  const kernel = compareOfflineReports(support("android16-6.12"), support("android16-6.12"));
  assert.equal(kernel.checks.package.before, "candidate_found");
});

test('reads Kasumi matrix problems without importing raw metadata', () => {
  const support = {
    schema: 1, evidence: 'supplied_offline_reports', stock_arm64_qemu: null,
    kasumi_runtime: 'unmeasured', android_device_compatibility: 'unmeasured',
    package: {
      scope: 'matrix', status: 'matrix_incomplete',
      counts: { candidate_found: 1, asset_missing: 1, ambiguous_asset: 1, invalid_elf_header: 0,
        asset_size_limit: 0, asset_integrity_failed: 0, asset_unreadable: 0 },
      checks: { package_sha256_check: 'unmeasured', vermagic_check: 'unmeasured' },
      attention: [{ kmi: 'android16-6.12', status: 'asset_missing', local_path: 'PRIVATE' },
        { kmi: 'android15-6.6', status: 'ambiguous_asset' }],
    },
  };
  const result = parse(support);
  assert.deepEqual(result.package.attention, [
    { kmi: 'android15-6.6', status: 'ambiguous_asset' }, { kmi: 'android16-6.12', status: 'asset_missing' },
  ]);
  assert.doesNotMatch(JSON.stringify(redactOfflineReport(result)), /PRIVATE/);
  for (const rows of [[], [support.package.attention[0], support.package.attention[0]],
    [{kmi: '/private', status: 'asset_missing'}, support.package.attention[1]],
    [{kmi: 'android17-6.18', status: 'asset_missing'}, support.package.attention[0]]]) {
    assert.throws(() => parse({...support, package: {...support.package, attention: rows}}));
  }
  const {attention: _, ...legacy} = support.package;
  assert.equal(parse({...support, package: legacy}).package.attention, undefined);
});

test('imports package differences, validates regression counts, and strips raw metadata', () => {
  const packageDiff = {
    schema: 1, kind: 'kasumi-kmi-package-diff', runtime_load: 'unmeasured',
    counts: {unchanged: 0, changed: 0, added: 0, removed: 0, absent_both: 0, unmeasured: 1},
    targets: [{kernel_kmi: 'android16-6.12', difference: 'unmeasured',
      before: {status: 'verified_bytes', sha256: 'PRIVATE'}, after: {status: 'invalid_elf_header'}}],
  };
  const parsed = parse(packageDiff);
  assert.equal(parsed.regressed_targets, 1);
  assert.equal(parsed.targets[0].regressed, true);
  assert.doesNotMatch(JSON.stringify(redactOfflineReport(parsed)), /PRIVATE/);
  assert.deepEqual(parse(redactOfflineReport(parsed)), parsed);
  assert.throws(() => parse({...packageDiff, regressed_targets: 0}));
  assert.throws(() => parse({...packageDiff, targets: [{...packageDiff.targets[0], difference: 'removed'}]}));
  assert.throws(() => parse({...packageDiff, runtime_load: 'passed'}));
});
