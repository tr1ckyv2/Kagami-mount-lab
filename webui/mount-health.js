/* SPDX-License-Identifier: MIT */
import { kernelDiagnostics } from './kernel-diagnostics.js';

// Deliberately do not enumerate DEFAULT_CONFIG. Most booleans are preferences,
// private policy or implementation flags rather than measurable runtime states.
const preferenceKeys = ['kasumi_enabled', 'lkm_autoload', 'overlayfs_enabled',
  'magic_mount_enabled', 'overlay_writable', 'debug', 'verbose'];
export const savedMountPreferences = Symbol('saved mount preferences');
export function rememberMountPreferences(normalized, raw) {
  const evidence = Object.fromEntries(preferenceKeys.map(key => [
    key, Object.hasOwn(raw, key) && typeof raw[key] === 'boolean' ? raw[key] : null,
  ]));
  Object.defineProperty(normalized, savedMountPreferences, { value: evidence });
  return normalized;
}
const data = resource => resource?.ready && !resource.error && !resource.loading ? resource.data : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const boot = value => ['ok', 'failed', 'skipped'].includes(value?.state) ? value.state : null;
export function mountHealth(resources) {
  const system = data(resources.system);
  const lkm = data(resources.lkm);
  const hosts = data(resources.hosts);
  const recovery = data(resources.recovery);
  const preferences = data(resources.config)?.[savedMountPreferences] ?? {};
  const compat = kernelDiagnostics(resources);
  const records = system?.bootMount?.backends;
  const stats = system?.mountStats;
  const backend = value => ['kasumi', 'overlay', 'magic', 'off'].includes(value) ? value : null;
  const availability = kind => {
    const entry = Array.isArray(system?.backends)
      ? system.backends.find(b => b?.kind === (kind === 'overlay' ? 'overlayfs' : kind))
      : system?.backends?.[kind];
    return typeof entry?.available === 'boolean' ? entry.available : null;
  };
  return {
    preferences,
    engineLink: compat.link,
    module: compat.availability,
    autoloadReported: typeof lkm?.autoload === 'boolean' ? lkm.autoload : null,
    kasumiCount: count(stats?.kasumi_mapped_paths),
    kasumiBoot: boot(records?.kasumi),
    overlayCount: count(stats?.overlayfs_mounts),
    overlayBoot: boot(records?.overlay),
    overlayAvailable: availability('overlay'),
    magicBoot: boot(records?.magic),
    magicAvailable: availability('magic'),
    hostsPreference: backend(hosts?.mode),
    hostsBackend: backend(hosts?.mounted),
    hostsState: ['loaded', 'unloaded', 'interrupted', 'not_prepared', 'not_mounted', 'conflict'].includes(hosts?.live) ? hosts.live : null,
    protection: typeof recovery?.mounting_disabled === 'boolean' ? !recovery.mounting_disabled : null,
    partial: !system || !lkm || !hosts || !recovery || !data(resources.config),
  };
}
