import test from 'node:test';
import assert from 'node:assert/strict';
import { mountHealth, rememberMountPreferences } from '../../../webui/mount-health.js';
const ok = data => ({ ready: true, data });
test('saved defaults never become observed mounts; only allowlisted flags are surfaced', () => {
  const config = rememberMountPreferences({ kasumi_enabled: true, overlayfs_enabled: true }, {
    overlayfs_enabled: false, enable_stealth: true, magic_mount_enabled: 'true',
  });
  const result = mountHealth({
    config: ok(config), system: ok({ kasumiAvailable: false, kasumiApiReachable: false, mountStats: {overlayfs_mounts: 0} }),
    lkm: ok({ loaded: true, autoload: true }),
    hosts: ok({mode: 'kasumi', live: 'loaded', mounted: 'overlay', domains: 'secret.test'}),
    recovery: ok({mounting_disabled: false}),
  });
  assert.equal(result.preferences.kasumi_enabled, null);
  assert.equal(result.preferences.overlayfs_enabled, false);
  assert.equal(result.preferences.magic_mount_enabled, null);
  assert.equal(result.engineLink, 'unreachable');
  assert.equal(result.overlayCount, 0);
  assert.equal(result.hostsBackend, 'overlay');
  assert.equal(result.hostsPreference, 'kasumi');
  assert.equal(result.autoloadReported, true);
  assert.equal(result.protection, true);
  assert.doesNotMatch(JSON.stringify(result), /stealth|secret/);
});
test('an errored resource contributes no current or retained evidence', () => {
  const result = mountHealth({system: {ready:true, error:'timeout', data:{mountStats:{overlayfs_mounts:3}}}});
  assert.equal(result.partial, true);
  assert.equal(result.overlayCount, null);
  assert.equal(result.hostsState, null);
});
