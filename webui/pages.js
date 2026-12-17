// SPDX-License-Identifier: MIT
import { workspacesPage } from "./workspaces.js";
import { projectLinks as links, releaseLink } from './about-links.js';
import { moduleFilters, moduleRole, hasKagamiMount as isMounted, moduleMatches, conflictModuleIds } from './module-views.js';
import { buildNumber } from './updates.js';
import { gallery } from './background.js';
import { logChunks, logMarkup } from './log-view.js';
import { LANGUAGE_OPTIONS } from './i18n.js';
import { bootReport, bootTiming } from './boot-report.js';
import { kernelDiagnostics, linkKey, moduleKey } from './kernel-diagnostics.js';
import { e, t, getLanguage, icon, iconButton, button, row, section, info, badge, empty, notice, resourceState, modeLabel, search } from './ui.js';
import { POLICY_OWNER_LABELS } from './policy.js';

// Keep rarely used controls within reach without crowding the default view.
function disclose(title, key, body, symbol = 'sliders-horizontal') {
  return `<details class="section disclosure compact-details" data-key="${e(key)}"><summary>
    <span class="disclosure-label">${icon(symbol)}<span>${e(title)}</span></span>${icon('chevron-down')}</summary><div class="disclosure-body">${body}</div></details>`;
}

export const TABS = [
  { id: 'status', label: 'nav.status', icon: 'activity' },
  { id: 'modules', label: 'nav.modules', icon: 'layers' },
  { id: 'kasumi', label: 'nav.kasumi', icon: 'cpu' },
  { id: 'features', label: 'nav.features', icon: 'sliders-horizontal' },
  { id: 'hosts', label: 'nav.hosts', icon: 'shield' },
  { id: 'settings', label: 'nav.settings', icon: 'settings-2' },
];
export const FIELDS = {
  kasumi_enabled: { title: 'config.enableKasumi', description: 'ui.kasumiEnableDesc', type: 'switch', icon: 'power' },
  enable_stealth: { title: 'config.enableStealth', type: 'switch', icon: 'shield' },
  enable_overlay_xattr_hide: { title: 'config.enableOverlayXattrHide', description: 'config.enableOverlayXattrHideDesc', type: 'switch', icon: 'layers' },
  enable_mount_hide: { title: 'config.enableMountHide', description: 'config.enableMountHideDesc', type: 'switch', icon: 'eye-off' },
  enable_maps_spoof: { title: 'config.enableMapsSpoof', description: 'config.enableMapsSpoofDesc', type: 'switch', icon: 'file-text' },
  enable_statfs_spoof: { title: 'config.enableStatfsSpoof', description: 'config.enableStatfsSpoofDesc', type: 'switch', icon: 'hard-drive' },
  enable_selinux_fix: { title: 'config.enableSelinuxFix', description: 'config.enableSelinuxFixDesc', type: 'switch', icon: 'shield-check' },
  enable_kstat_spoof: { title: 'Kstat spoof', description: 'Apply configured kstat inode and path overrides', type: 'switch', icon: 'hard-drive' },
  enable_merge_dir: { title: 'Merge directory', description: 'Inject module files into merged directory views', type: 'switch', icon: 'layers' },
  enable_managed_hide: { title: 'Managed hide', description: 'Hide paths managed by Kasumi Next hide rules', type: 'switch', icon: 'eye-off' },
  enable_rule_bypass: { title: 'Rule bypass policy', description: 'Allow bypass-marked rules to apply outside the view policy', type: 'switch', icon: 'git-branch' },
  enable_safe_rule_retire: { title: 'Safe rule retirement', description: 'Remember replaced rules and restore them when the replacement is removed', type: 'switch', icon: 'history' },
  enable_quiesce: { title: 'Unload quiesce', description: 'Run the pre-unload handshake before removing the Kasumi Next LKM', type: 'switch', icon: 'power' },
  enable_process_camo: { title: 'Process camouflage', description: 'Mask process names in task comm views using camo rules', type: 'switch', icon: 'eye-off' },
  enable_property_spoof: { title: 'Property spoof', description: 'Apply property spoof rules to system property reads', type: 'switch', icon: 'sliders-horizontal' },
  enable_uname_spoof: { title: 'uname spoof', description: 'Apply uname overrides to the kernel release and machine fields', type: 'switch', icon: 'cpu' },
  enable_cmdline_spoof: { title: 'Cmdline spoof', description: 'Apply the /proc/cmdline override', type: 'switch', icon: 'terminal' },
  enable_whiteout: { title: 'Whiteout rules', description: 'Let selected paths ignore module files', type: 'switch', icon: 'eraser' },
  enable_statx_override: { title: 'statx override', description: 'Clear mount attribute bits in statx results', type: 'switch', icon: 'file-search' },
  enable_dpath_clean: { title: 'd_path cleanup', description: 'Show visible paths in proc maps and fd links', type: 'switch', icon: 'folder-tree' },
  enable_kernel_debug: { title: 'config.enableKernelDebug', type: 'switch', icon: 'terminal' },
  debug: { title: 'config.debug', type: 'switch', icon: 'logs' },
  verbose: { title: 'config.verbose', type: 'switch', icon: 'list' },
  moduledir: { title: 'config.moduleDir', type: 'path', icon: 'folder' },
  work_dir: { title: 'ui.workDir', type: 'path', icon: 'folder' },
  mirror_dir: { title: 'ui.mirrorDir', type: 'path', optional: true, icon: 'folder' },
  mirror_img: { title: 'ui.mirrorImage', type: 'path', icon: 'hard-drive' },
  mirror_img_size_mb: { title: 'ui.mirrorSize', type: 'number', icon: 'hard-drive' },
  mountsource: { title: 'config.mountSource', type: 'choice', icon: 'layers', choices: [['KSU', 'KSU'], ['APatch', 'APatch'], ['Magisk', 'Magisk']] },
  fs_type: { title: 'config.fsType', type: 'choice', icon: 'hard-drive', choices: [['auto', 'config.fsAuto'], ['tmpfs', 'tmpfs'], ['erofs', 'erofs'], ['ext4', 'ext4']] },
  mount_backend: { title: 'ui.mountBackend', type: 'mode', icon: 'git-branch' },
  overlay_writable: { title: 'ui.overlayWritable', type: 'switch', icon: 'pencil' },
  overlayfs_enabled: { title: 'ui.overlayEnabled', type: 'switch', icon: 'layers' },
  magic_mount_enabled: { title: 'ui.magicEnabled', type: 'switch', icon: 'layers' },
};
export const VIEW_LABELS = { 'kernel-diagnostics': 'kernelDiag.details', workspaces: 'QA workspaces', 'offline-report': 'offline.title', module: 'ui.moduleInfo', logs: 'nav.logs', lkm: 'ui.lkmManagement', hide: 'ui.hiddenPaths', rules: 'ui.effectiveRules', diagnostics: 'ui.diagnostics', storage: 'ui.storage', partitions: 'config.partitions', about: 'info.title', conflicts: 'ui.conflicts', 'mount-outcomes': 'mountOutcomes.title' };
export const VIEW_PARENTS = { 'kernel-diagnostics': 'kasumi', workspaces: 'settings', 'offline-report': 'status', module: 'modules', conflicts: 'modules', 'mount-outcomes': 'modules', logs: 'status', lkm: 'kasumi', hide: 'kasumi', rules: 'kasumi', diagnostics: 'kasumi', storage: 'settings', partitions: 'settings', about: 'settings' };
const list = content => `<div class="row-list">${content}</div>`;
const data = (s, name, fallback = {}) => s.resources[name].data ?? fallback;
const error = (s, name) => resourceState(s.resources[name], name);
export const configValue = (s, key) => s.pendingConfig[key] ?? data(s, 'config')[key];
export const configReady = s => s.resources.config.ready && !s.resources.config.error;
export function mutation(s, key) {
  const record = s.mutations[key];
  if (!record) return '';
  const failed = ['error', 'applyFailed', 'unconfirmed', 'unknown'].includes(record.phase);
  return `<div class="save-status ${failed ? 'error' : ''}" data-key="save-${e(key)}" role="status">${icon(record.phase === 'saving' ? 'loader-circle' : failed ? 'circle-alert' : 'check', record.phase === 'saving' ? 'spinning' : '')}<span>${e(t(record.label))}${record.error ? `<small>${e(record.error)}</small>` : ''}</span>${failed ? button('retry-mutation', t('ui.retry'), { 'data-key': key }, 'text') : ''}</div>`;
}
const featureAvailability = {
  enable_mount_hide: 'mount_hide', enable_maps_spoof: 'maps_spoof',
  enable_statfs_spoof: 'statfs_spoof', enable_selinux_fix: 'selinux_fix',
  enable_overlay_xattr_hide: 'overlay_xattr_hide', enable_kstat_spoof: 'kstat_spoof',
  enable_merge_dir: 'merge_dir', enable_managed_hide: 'managed_hide',
  enable_rule_bypass: 'rule_bypass', enable_safe_rule_retire: 'safe_rule_retire',
  enable_process_camo: 'process_camo', enable_property_spoof: 'property_spoof',
  enable_uname_spoof: 'uname_spoof', enable_cmdline_spoof: 'cmdline_spoof',
  enable_whiteout: 'whiteout', enable_statx_override: 'statx_override',
  enable_dpath_clean: 'dpath_clean',
  enable_quiesce: 'quiesce',
};
function featureAvailabilityLabel(s, key) {
  const name = featureAvailability[key];
  if (!name) return '';
  const system = s.resources.system;
  const names = system?.data?.features?.names;
  if (!system?.ready || system.error || system.data?.kasumiMismatch || !Array.isArray(names)) {
    return t('ui.featureAvailabilityUnknown');
  }
  return system.data?.kasumiAvailable === false || !names.includes(name)
    ? t('ui.featureUnavailableThisBoot') : '';
}
export function setting(s, key) {
  const field = FIELDS[key];
  const saving = s.mutations[`config:${key}`]?.phase === 'saving';
  const disabled = !configReady(s) || saving;
  const value = configValue(s, key);
  const summary = field.type === 'mode' ? modeLabel(value) : field.choices ? t(field.choices.find(([choice]) => choice === value)?.[1] ?? String(value ?? 'ui.unknown')) : String(value ?? '');
  const description = field.description ? t(field.description) : '';
  const availability = featureAvailabilityLabel(s, key);
  return `<div class="setting-item" data-key="field-${e(key)}">${field.type === 'switch'
    ? `<label class="setting-row ${disabled ? 'disabled' : ''}"><span class="row-symbol">${icon(field.icon)}</span><span class="row-copy"><strong id="label-${e(key)}">${e(t(field.title))}</strong>${description ? `<small>${e(description)}</small>` : ''}${availability ? `<span class="badges" id="availability-${e(key)}">${badge(availability, 'warning')}</span>` : ''}</span><md-switch data-field="${e(key)}" aria-labelledby="label-${e(key)}"${availability ? ` aria-describedby="availability-${e(key)}"` : ''} ${value ? 'selected' : ''} ${disabled ? 'disabled' : ''}></md-switch></label>`
    : row({ title: t(field.title), subtitle: summary || t('ui.default'), symbol: field.icon, action: 'config-edit', data: { 'data-field': key }, disabled })}${mutation(s, `config:${key}`)}</div>`;
}
function settings(s, keys) { return `<div class="setting-list">${keys.map(key => setting(s, key)).join('')}</div>`; }
function viewRow(view, title, subtitle, symbol) { return row({ title: title || t(VIEW_LABELS[view]), subtitle, symbol, action: 'open-view', data: { 'data-view': view }, key: `link-${view}` }); }
function moduleFilterLabel(filter) {
  const label = moduleFilters.find(([id]) => id === filter)?.[1];
  return label ? t(label) : modeLabel(filter);
}
const isXposedFramework = module => moduleRole(module) === 'ui.xposedFramework';
function isNativeModule(module) {
  const backend = module.runtime?.backend;
  return backend === 'native' || (module.nativeOnly && (!backend || backend === 'none'));
}
function moduleBadgeView(module, readFailed = false) {
  const runtime = module.runtime;
  const failed = readFailed || Boolean(runtime?.error);
  const native = isNativeModule(module);
  const state = failed || native ? 'unknown' : runtime?.state || 'unknown';
  const label = failed ? t('ui.mountReadFailed') : module.skipMount && state === 'unknown' ? t('ui.skipMount') : native ? t(runtime?.externalMounts ? 'ui.nativeExternalObserved' : 'ui.nativeMountUnverified') : state === 'unknown' ? t('ui.mountUnavailable')
    : `${runtime.backend && runtime.backend !== 'none' ? `${modeLabel(runtime.backend)} ` : ''}${t(state === 'mounted' ? 'ui.mounted' : state === 'partial' ? 'ui.partialMount' : 'ui.unmounted')}`;
  const pending = module.pending && !readFailed ? t('ui.pendingActivation') : '';
  const role = moduleRole(module);
  const framework = role ? t(role) + ' · ' + t(!readFailed && module.disabled === true ? 'newUx.disabledMarker' : 'newUx.identityOnly') : '';
  return { pending, framework, frameworkTone: role === 'ui.zygiskProvider' ? 'role-zygisk' : 'role-xposed',
    state, label, tone: failed ? 'danger' : state === 'mounted' ? 'success' : state === 'partial' ? 'warning' : 'muted' };
}
function moduleBadges(module, readFailed = false) {
  return moduleBadgesMarkup(moduleBadgeView(module, readFailed));
}
function moduleBadgesMarkup(b) {
  return (b.pending ? badge(b.pending) : '') + (b.framework ? badge(b.framework, b.frameworkTone) : '') +
    '<span data-key="runtime-status" data-runtime-state="' + e(b.state) + '">' + badge(b.label, b.tone) + '</span>';
}
function bootErrorCard(s) {
  const report = bootReport(s.resources);
  if (!report.signals.length) return '';
  const reasons = `<ul>${report.signals.map(signal => `<li>${e(t(`boot.signal.${signal}`))}</li>`).join('')}</ul>`;
  const cleanup = info(Object.entries(report.cleanup_preview ?? {}).map(([backend, result]) =>
    [backend === 'magic' ? 'Magic Mount' : 'OverlayFS',
      result ? t('boot.cleanupPreview', result) : t('ui.unverified')]));
  const fields = info([[t('ui.bootResult'), t(`boot.mount.${report.mount_status}`)],
    [t('boot.exit'), report.mount_exit_code], [t('ui.unconfirmedBoots'),
      report.unconfirmed_boots === null || report.threshold === null ? null : `${report.unconfirmed_boots} / ${report.threshold}`]]);
  return section(t('boot.title'), `<p class="supporting">${e(t('boot.scope'))}</p>${reasons}${fields}${cleanup}<div class="toolbar" style="flex-wrap:wrap">${button('copy-boot-report', t('boot.copy'))}${button('open-boot-logs', t('boot.openLogs'))}</div>`, { key: 'boot-error' });
}

export function storagePanelBody(storage) {
  return `<div><strong>${storage.percent == null ? '—' : `${Number(storage.percent).toFixed(0)}%`}</strong><span>${e(storage.used || '—')} / ${e(storage.size || '—')} · ${e(storage.mode || t('ui.unknown'))}</span></div><progress max="100" value="${Math.max(0, Math.min(100, storage.percent ?? 0))}" aria-label="${e(t('status.storage'))}"></progress>`;
}
function status(s, islands) {
  const system = data(s, 'system'), storage = data(s, 'storage'), lkm = data(s, 'lkm'), recovery = data(s, 'recovery');
  const ready = s.resources.system.ready && !s.resources.system.error;
  const recoveryReady = s.resources.recovery.ready && !s.resources.recovery.error;
  const recoveryDisabled = recoveryReady && recovery.mounting_disabled === true;
  const protectionState = s.resources.recovery.error ? 'ui.unknown' : !recoveryReady ? 'ui.loading' :
    recoveryDisabled ? 'ui.mountsPaused' : 'ui.monitoringBoots';
  const tone = s.resources.system.error || system.kasumiMismatch || recoveryDisabled ? 'danger' : '';
  const title = s.resources.system.error ? t('ui.offline') : !ready ? t('ui.loading') : system.kasumiMismatch ? t('status.kasumiMismatch') : recoveryDisabled ? t('ui.recoveryTitle') : t('ui.ready');
  const meta = s.resources.meta.error ? {} : data(s, 'meta');
  const result = meta.mount_stage_result;
  const stage = result === '0' ? t('ui.completed') : result === 'running' ? t('ui.loading') :
    /^[1-9][0-9]{0,2}$/.test(result) ? `Exit ${result}` : t('ui.unknown');
  const count = name => s.resources[name].ready && !s.resources[name].error ? data(s, name, []).length : '—';
  const kernelMounts = ready ? system.mountStats?.total_mounts : null;
  const kasumiPaths = ready ? system.mountStats?.kasumi_mapped_paths : null;
  const total = Number.isSafeInteger(kernelMounts) && kernelMounts >= 0 &&
    Number.isSafeInteger(kasumiPaths) && kasumiPaths >= 0 ? kernelMounts + kasumiPaths : null;
  const stats = ready ? system.mountStats : null;
  const bootBackends = ready ? system.bootMount?.backends : null;
  const timing = bootTiming(s.resources);
  const backendState = result => {
    if (result?.state === 'ok') return t('ui.completed');
    if (result?.state === 'failed') return t(result.cleanup_incomplete === true
      ? 'boot.cleanupIncomplete' : 'status.backendFailed');
    if (result?.state === 'skipped') return t('status.backendSkipped');
    return t('ui.unknown');
  };
  const modulesReady = s.resources.modules.ready && !s.resources.modules.error;
  let mountedCount = 0, stagedCount = 0;
  if (modulesReady) for (const module of data(s, 'modules', [])) {
    if (isMounted(module)) mountedCount++;
    if (module.pending && module.id !== 'kagami_mount_lab') stagedCount++;
  }
  const mounted = modulesReady ? mountedCount : '—';
  return `${s.preview ? notice(t('ui.preview'), t('ui.previewNote')) : ''}
    <div class="runtime-overview ${tone}" data-key="overview"><span class="runtime-symbol">${icon(ready && !recoveryDisabled ? 'shield-check' : 'circle-alert')}</span><div><h2>${e(title)}</h2><p>${e(t('ui.bootResult'))}: ${e(stage)}</p>${s.updated ? `<small>${e(s.updated)}</small>` : ''}</div></div>
    ${stagedCount ? section(t('ui.nextBoot'), list(row({
      title: t('ui.pendingActivation'), subtitle: stagedCount.toLocaleString(), symbol: 'layers',
      action: 'modules-pending',
    })), { key: 'staged-modules' }) : ''}
    ${section(t('ui.bootProtection'), info([[t('nav.status'), t(protectionState)],
      [t('ui.unconfirmedBoots'), recoveryReady ? `${recovery.boot_attempts} / ${recovery.max_attempts}` : '—']]) +
      (recoveryDisabled ? notice(t('ui.recoveryTitle'), t('ui.recoveryDesc'), 'danger', button('recovery-reset', t('ui.recoveryReset'), { disabled: s.mutations['recovery:reset']?.phase === 'saving' }, 'filled')) : '') +
      mutation(s, 'recovery:reset') + error(s, 'recovery') +
      list(row({ title: t('bootInventory.title'), symbol: 'activity', action: 'boot-inventory' })), { key: 'boot-protection' })}
    ${bootErrorCard(s)}
    ${error(s, 'system')}${error(s, 'modules')}${error(s, 'lkm')}
    <div class="metrics" data-key="metrics"><div class="metric" data-key="mounted-count">${icon('layers')}<strong>${mounted}</strong><span>${e(t('ui.moduleCount'))}</span></div><div class="metric" data-key="module-count">${icon('boxes')}<strong>${count('modules')}</strong><span>${e(t('ui.moduleTotal'))}</span></div></div>
    ${disclose(t('ui.statusDetails'), 'status-technical', `
    ${section(t('ui.mountDetails'), `<div class="mount-summary" data-key="mount-summary">
      <div class="mount-summary-header">
        <div class="mount-summary-total"><span class="row-symbol">${icon('layers')}</span><div><strong>${e(total ?? '—')}</strong><small>${e(t('status.totalMountsAndMappings'))}</small></div></div>
        <div class="mount-summary-stage"><small>${e(t('ui.bootResult'))}</small>${badge(stage, result === '0' ? 'success' : /^[1-9][0-9]{0,2}$/.test(result) ? 'danger' : 'muted')}</div>
      </div>
      <dl class="mount-summary-breakdown"><div><dt>${e(t('status.kernelMounts'))}</dt><dd>${e(kernelMounts ?? '—')}</dd></div><div><dt>${e(t('status.kasumiMappedPaths'))}</dt><dd>${e(kasumiPaths ?? '—')}</dd></div></dl>
    </div><details class="disclosure mount-breakdown" data-key="mount-breakdown"><summary><span>${e(t('status.mountTechnicalDetails'))}</span>${icon('chevron-down')}</summary>
      ${info([[t('ui.selectedHook'), meta.selected_metamodule || t('ui.unknown'), true],
        ...(stats && 'unclassified_mounts' in stats ? [[t('status.fileMounts'), stats.files_mounted], [t('status.directoryMounts'), stats.dirs_mounted], [t('status.unclassifiedMounts'), stats.unclassified_mounts], [t('status.tmpfsMounts'), stats.tmpfs_mounts]] : []),
        ['OverlayFS', stats?.overlayfs_mounts], ['Kasumi Next', ready ? t(system.kasumiAvailable ? 'ui.available' : 'ui.unavailable') : null],
        [t('ui.lkmManagement'), s.resources.lkm.error ? t('ui.unknown') : lkm.builtin ? t('ui.builtin') : lkm.loaded === true ? t('kasumi.lkm.loaded') : lkm.loaded === false ? t('kasumi.lkm.notLoaded') : null]])}
    </details>`, { key: 'mounts' })}
    ${timing ? section(t('boot.timing'), info(Object.entries(timing).map(([key, ms]) =>
      [t(`boot.timing.${key}`), `${ms.toLocaleString()} ms`])), { key: 'boot-timing' }) : ''}
    ${bootBackends && section(t('status.bootBackends'), info([['Magic Mount', backendState(bootBackends.magic)], ['OverlayFS', backendState(bootBackends.overlay)], ['Kasumi Next', backendState(bootBackends.kasumi)], [t('status.magicSymlinks'), bootBackends.magic?.module_symlinks_created]]), { key: 'boot-backends' }) || ''}
    ${section(t('status.storage'), `${error(s, 'storage')}${islands ? '<div class="storage-panel" data-webui-island="storage"></div>' : '<div class="storage-panel">' + storagePanelBody(storage) + '</div>'}`, { key: 'storage' })}
    <details class="section disclosure" data-key="system-details"><summary>${e(t('status.kernel'))}${icon('chevron-down')}</summary>${info([[t('status.kernel'), system.kernel, true], [t('status.selinux'), system.selinux], [t('status.mountBase'), system.mountBase, true]])}</details>
    <details class="section disclosure" data-key="partition-details"><summary>${e(t('status.partitions'))}${icon('chevron-down')}</summary>${info((system.detectedPartitions || []).map(part => [part.name, `${part.mount_point} · ${part.fs_type}`, true]))}</details>`, 'activity')}
    ${disclose(t('ui.diagnostics'), 'status-diagnostics', list(row({ title: t('ui.copyDiagnostics'), symbol: 'copy', action: 'copy-diagnostics' }) + row({ title: t('ui.copySupportReport'), symbol: 'copy', action: 'copy-support-report' }) + viewRow('logs', '', t('logs.systemLog'), 'logs') + viewRow('offline-report', '', t('offline.description'), 'logs')), 'logs')}
`;
}
// Successful reads replace the array; never reuse search labels across snapshots.
const moduleSearchIndexes = new WeakMap();
const emptyModuleSnapshot = [];
function moduleSearchIndex(snapshot, locale, readFailed) {
  let index = moduleSearchIndexes.get(snapshot);
  if (!index) {
    const entries = snapshot.filter(module => module.id !== 'kagami_mount_lab')
      .map(module => ({ module, text: `${module.name} ${module.id} ${module.description}`.toLocaleLowerCase() }));
    index = { entries, rows: new WeakMap(), locale, readFailed };
    moduleSearchIndexes.set(snapshot, index);
  } else if (index.locale !== locale || index.readFailed !== readFailed) {
    index.rows = new WeakMap();
    index.locale = locale;
    index.readFailed = readFailed;
  }
  return index;
}
function moduleRow(module) {
  return `<button type="button" class="list-row module-row" data-action="module-detail" data-id="${e(module.id)}" data-key="${e(module.id)}"><span class="row-symbol">${icon('layers')}</span><span class="row-copy"><strong title="${e(module.name)}">${e(module.name)}</strong><small>${e(module.id)}${module.version ? ` · ${e(module.version)}` : ''}</small><span class="module-meta">${moduleBadgesMarkup(module.badges)}</span></span>${icon('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`;
}
export function moduleResultView(s) {
  const resource = s.resources.modules;
  const readFailed = Boolean(resource.error);
  if (!resource.ready || (s.moduleFilter === 'active' && readFailed)) return { fallback: '' };
  const needle = s.moduleSearch.toLocaleLowerCase();
  const index = moduleSearchIndex(resource.data ?? emptyModuleSnapshot, getLanguage(), readFailed);
  const conflictsResource = s.resources.conflicts;
  const conflicts = s.moduleFilter === 'conflict' && conflictsResource?.ready && !conflictsResource.loading &&
    !conflictsResource.error && s.moduleConflictSnapshot === resource.data ? conflictModuleIds(conflictsResource.data) : null;
  if (s.moduleFilter === 'conflict' && !conflicts) return { fallback: notice(t('newUx.conflictsUnavailable'), t('newUx.conflictsHint')) };
  const rows = [];
  const predicate = { readFailed, conflicts };
  let entries = index.entries;
  if (s.moduleOrder === 'name') {
    if (!index.sorted || index.sortLocale !== getLanguage()) {
      const collator = new Intl.Collator(getLanguage(), { numeric: true, sensitivity: 'base' });
      index.sorted = [...entries].sort((a, b) => collator.compare(a.module.name, b.module.name));
      index.sortLocale = getLanguage();
    }
    entries = index.sorted;
  }
  // A longer query cannot match a row rejected by its prefix. Keep only
  // the last text result for large lists; policy/status filters stay fresh.
  const indexedQuery = entries.length >= 128 && needle !== '';
  if (indexedQuery) {
    const last = index.query;
    if (last?.base !== entries || last.needle !== needle) {
      const source = last?.base === entries && needle.startsWith(last.needle) ? last.matches : entries;
      index.query = { base: entries, needle, matches: source.filter(entry => entry.text.includes(needle)) };
    }
    entries = index.query.matches;
  } else {
    index.query = undefined;
  }
  for (const { module, text } of entries) {
    if ((!indexedQuery && !text.includes(needle)) || !moduleMatches(module, s.moduleFilter, predicate)) continue;
    let rowMarkup = index.rows.get(module);
    if (rowMarkup === undefined) {
      rowMarkup = { id: module.id, name: module.name, version: module.version, badges: moduleBadgeView(module, readFailed) };
      index.rows.set(module, rowMarkup);
    }
    rows.push(rowMarkup);
  }
  return { heading: t('newUx.matchCount', { count: rows.length }), rows,
    emptyLabel: rows.length ? '' : t(s.moduleSearch || s.moduleFilter !== 'all' ? 'ui.noResults' : 'modules.noModules') };
}
export function moduleResultsMarkup(view) {
  if (!view.rows) return view.fallback;
  return `<p class="supporting" role="status">${e(view.heading)}</p>` +
    (view.rows.length ? list(view.rows.map(moduleRow).join('')) : empty(view.emptyLabel));
}
export function moduleResults(s) {
  return moduleResultsMarkup(moduleResultView(s));
}
function modules(s, islands) {
  return `<div class="toolbar" data-key="module-toolbar">${search('module-search', s.moduleSearch, t('modules.search'))}${iconButton('module-filter', 'filter', t('ui.filter'))}${iconButton('module-views', 'save', t('newUx.views'))}</div>
    <div class="list-heading" data-key="module-heading"><span>${e(moduleFilterLabel(s.moduleFilter))}</span><span class="module-list-actions">${button('open-view', t('mountOutcomes.title'), { 'data-view': 'mount-outcomes' }, 'text')}${button('open-view', t('modules.checkConflicts'), { 'data-view': 'conflicts' }, 'text')}</span></div>
    ${error(s, 'modules')}<div id="module-results" data-key="module-results"${islands ? ' data-webui-island="modules"' : ''}>${islands ? '' : moduleResults(s)}</div>
    ${disclose(t('ui.apkManagement'), 'apk-management', list(
      row({ title: 'Mount as system app', subtitle: 'Choose an APK from Downloads', symbol: 'download', action: 'apk-stage', key: 'apk-stage' }) +
      row({ title: 'Remove mounted APK', subtitle: 'Applies after reboot', symbol: 'trash-2', action: 'apk-remove', key: 'apk-remove' })
    ), 'layers')}`;
}
function bypassSwitch(s, checked, field, attributes, disabled, compact = false) {
  const system = s.resources.system;
  const supported = system.ready && !system.error && system.data.features?.names?.includes('rule_bypass');
  return `<label class="setting-row"><span class="row-copy"><strong>${e(t('bypass.title'))}</strong>${compact ? '' : `<small>${e(t(supported ? 'bypass.description' : 'bypass.unsupported'))}</small>`}</span><md-switch data-field="${e(field)}" ${attributes} aria-label="${e(t('bypass.title'))}" ${checked ? 'selected' : ''} ${disabled || (!supported && !checked) ? 'disabled' : ''}></md-switch></label>`;
}
function nativeDiagnostics(module, readFailed) {
  if (!isNativeModule(module)) return '';
  const failed = readFailed || Boolean(module.runtime?.error);
  const evidence = failed ? null : module.runtime?.externalMounts;
  const targets = evidence?.targets ?? [];
  const mountStatus = failed ? t('ui.mountReadFailed')
    : targets.length ? `${t('ui.externalMountObserved')} · ${targets.length}` : t('ui.unverified');
  const xposed = isXposedFramework(module);
  const fields = [
    ...(xposed ? [[t('ui.xposedInstalledVersion'), module.version || '—'], [t('ui.xposedMountOwner'), t('ui.managedOutsideKagami')]] : []),
    [t('ui.nativePayload'), t('ui.nativeDetected')],
    [t('ui.frameworkActivation'), t('ui.notCheckedByKagami')],
    [t('ui.externalMounts'), mountStatus],
    ...targets.map((target, index) => [`${t('ui.externalMountTarget')} ${index + 1}`, target, true]),
  ];
  if (evidence) fields.push([t('ui.mountNamespace'), evidence.namespace_id, true]);
  return section(t(xposed ? 'ui.xposedCompatibility' : 'ui.nativeDiagnostics'), `${info(fields)}<p class="supporting">${e(t('ui.nativeDiagnosticsScope'))}</p>`, { key: 'native-diagnostics' });
}
function moduleDetail(s) {
  const module = data(s, 'modules', []).find(item => item.id === s.route.id);
  if (!module) return `${error(s, 'modules')}${s.resources.modules.ready ? empty(t('ui.moduleMissing')) : ''}`;
  const disabled = module.skipMount || Boolean(s.resources.modules.error) || Object.entries(s.mutations).some(([key, value]) => key.startsWith(`module:${module.id}:`) && value.phase === 'saving');
  const runtime = module.runtime;
  const backend = s.resources.modules.error || runtime?.error ? t('ui.mountReadFailed') : runtime?.backend === 'none' ? t('ui.none') : modeLabel(runtime?.backend);
  const nativeRuntime = !s.resources.modules.error && !runtime?.error && runtime?.backend === 'native';
  const mountDetails = nativeRuntime
    ? [[t('ui.kagamiBackend'), t('ui.none')]]
    : [[t('ui.runtimeMode'), backend]];
  if (runtime?.error) mountDetails.push([t('ui.lastError'), runtime.error.message]);
  const nativeFramework = isXposedFramework(module) && isNativeModule(module);
  return `${error(s, 'modules')}<div class="module-intro" data-key="module-intro"><span class="large-symbol">${icon('layers')}</span><h2>${e(module.name)}</h2><p>${e(module.description)}</p><div class="badges">${badge(module.version || '—')}${moduleBadges(module, Boolean(s.resources.modules.error))}</div></div>
    ${nativeDiagnostics(module, Boolean(s.resources.modules.error))}
    ${nativeFramework ? '' : section(t('ui.mounting'), `${list(row({ title: t('ui.configMode'), subtitle: modeLabel(module.mode), symbol: 'git-branch', action: 'module-mode', data: { 'data-id': module.id }, disabled }))}${mutation(s, `module:${module.id}:mode`)}${bypassSwitch(s, module.bypass, 'module_bypass', `data-id="${e(module.id)}"`, disabled || module.nativeOnly)}${mutation(s, `module:${module.id}:bypass`)}<p class="supporting">${e(t(module.skipMount ? 'ui.skipMountScope' : module.nativeOnly ? 'ui.nativeMountScope' : 'ui.mountBackendNextBoot'))}</p>${info(mountDetails)}`, { key: 'module-mode' })}
    ${nativeFramework ? '' : section(t('modules.rules'), `${module.rules.length ? `<div class="row-list">${module.rules.map(rule => `<div class="rule-row" data-key="${e(rule.path)}"><button class="rule-content" data-action="rule-edit" data-id="${e(module.id)}" data-path="${e(rule.path)}" ${disabled || module.nativeOnly ? 'disabled' : ''}><code dir="ltr">${e(rule.path)}</code><span>${e(modeLabel(rule.mode))}${module.bypass || rule.bypass ? ` · ${e(t('bypass.title'))}` : ''}</span></button>${iconButton('rule-remove', 'trash-2', t('ui.remove'), { 'data-id': module.id, 'data-path': rule.path, disabled })}</div>`).join('')}</div>` : empty(t('ui.empty'), 'list')}${Object.keys(s.mutations).filter(key => key.startsWith(`module:${module.id}:rule`)).map(key => mutation(s, key)).join('')}`, { key: 'module-rules', action: button('rule-add', t('modules.addRule'), { 'data-id': module.id, disabled: disabled || module.nativeOnly }, 'tonal', 'plus') })}
    ${section(t('newUx.offlineHelp'), `<p class="supporting">${e(t('newUx.localHelpHint'))}</p>${button('read-local-help', t('newUx.chooseHelp'), {}, 'text')}`, { key: 'local-module-help' })}
    ${section(t('ui.moduleInfo'), info([[t('ui.id'), module.id, true], [t('ui.author'), module.author || '—'], ...(moduleRole(module) ? [[t('ui.moduleRole'), t(moduleRole(module))]] : []), [t('modules.path'), module.path, true]]), { key: 'module-info' })}`;
}
const diagnosticTime = date => date ? new Date(date).toLocaleTimeString() : null;
const diagnosticTone = state => ['connected', 'compatible'].includes(state) ? 'success'
  : ['mismatch', 'load-failed'].includes(state) ? 'danger' : ['stale', 'unknown'].includes(state) ? 'warning' : ['checking', 'unreachable'].includes(state) ? state : 'muted';
const protocolLabel = value => t(value === 'compatible' ? 'kernelDiag.compatible' : value === 'mismatch' ? 'status.kasumiMismatch' : 'ui.unverified');
const freshnessLabel = value => t({ current: 'kernelDiag.current', stale: 'kernelDiag.stale', checking: 'ui.loading', unknown: 'ui.unverified' }[value]);
const diagnosticBool = value => value === true ? t('kernelDiag.yes') : value === false ? t('kernelDiag.no') : null;
function mountHealthPanel(s) {
  const check = s.mountHealthCheck;
  const details = check?.result;
  const unknown = t('ui.unverified');
  const bool = value => diagnosticBool(value) ?? unknown;
  const reported = value => value == null ? unknown : t(value ? 'mountHealth.available' : 'ui.unavailable');
  const boot = state => t('mountHealth.boot', { value: t({ ok: 'ui.completed', failed: 'status.backendFailed', skipped: 'status.backendSkipped' }[state] ?? 'ui.unverified') });
  const seen = value => value == null ? unknown : value === 0 ? t('mountHealth.notObserved') : t('mountHealth.observed', { count: value });
  const backend = value => ({ kasumi: 'Kasumi Next', overlay: 'OverlayFS', magic: 'Magic Mount', off: t('ui.none') }[value] ?? unknown);
  const saved = label => t('mountHealth.saved', { value: label });
  const separator = ' · ';
  const result = details ? `<div role="status" data-key="mount-health-result">
    <p class="supporting">${e(t('mountHealth.checked', { time: diagnosticTime(check.at), ms: check.duration }))} ${details.partial ? e(t('mountHealth.partial')) : ''}</p>
    ${info([
      ['Kasumi Next', [saved(bool(details.preferences.kasumi_enabled)), t(linkKey[details.engineLink]), seen(details.kasumiCount), boot(details.kasumiBoot)].join(separator)],
      [t('kernelDiag.autoload'), [saved(bool(details.preferences.lkm_autoload)), t(moduleKey[details.module]),
        details.autoloadReported == null ? unknown : t('mountHealth.autoloadReported', { value: bool(details.autoloadReported) }), t('mountHealth.bootOriginUnknown')].join(separator)],
      ['OverlayFS', [saved(bool(details.preferences.overlayfs_enabled)), reported(details.overlayAvailable), seen(details.overlayCount), boot(details.overlayBoot)].join(separator)],
      ['Magic Mount', [saved(bool(details.preferences.magic_mount_enabled)), reported(details.magicAvailable), boot(details.magicBoot)].join(separator)],
      ['Hosts', [saved(backend(details.hostsPreference)), t({ loaded: 'hosts.card.loaded', unloaded: 'hosts.card.notLoaded', interrupted: 'hosts.card.interrupted',
        not_prepared: 'hosts.card.notPrepared', not_mounted: 'hosts.card.notMounted', conflict: 'hosts.card.conflict' }[details.hostsState] ?? 'ui.unverified'), backend(details.hostsBackend)].join(separator)],
      [t('ui.bootProtection'), details.protection == null ? unknown : t(details.protection ? 'ui.monitoringBoots' : 'ui.mountsPaused')],
      ...Object.entries({ overlay_writable: 'ui.overlayWritable', debug: 'config.debug', verbose: 'config.verbose' }).map(([key, label]) => [
        t(label), saved(bool(details.preferences[key])) + separator + t('mountHealth.preferenceOnly'),
      ]),
    ])}</div>` : '';
  return `<div class="mount-health-panel" data-key="mount-health-panel"><p class="supporting">${e(t('mountHealth.scope'))}</p>
    ${button('check-mount-health', t('mountHealth.check'), { disabled: s.preview || Boolean(check?.pending), 'aria-busy': String(Boolean(check?.pending)) })}
    ${check?.pending ? `<p role="status">${e(t('ui.loading'))}</p>` : ''}${result}</div>`;
}
function kernelCompatibility(s, model) {
  return section(t('kernelDiag.title'), `<div class="kernel-diagnostic-surface" data-key="kernel-overview" data-connection="${e(model.link)}">
      ${info([[t('kernelDiag.module'), t(moduleKey[model.availability])], [t('kernelDiag.protocol'), protocolLabel(model.protocol)],
        [t('kernelDiag.checked'), diagnosticTime(model.lastCheckedAt)]])}
      ${list(viewRow('kernel-diagnostics', t('kernelDiag.view'), '', 'activity'))}
      ${mountHealthPanel(s)}
    </div>`, { key: 'kernel-compatibility' });
}
function kernelDiagnosticPage(s) {
  const model = kernelDiagnostics(s.resources, s.kernelDiagnostics);
  const loading = s.resources.system.loading || s.resources.lkm.loading;
  const errorKey = { query: 'ui.readFailed', protocol: 'status.kasumiMismatch', load: 'kernelDiag.loadFailed', none: 'ui.none', unknown: 'ui.unverified' };
  const history = (s.kernelDiagnostics?.history ?? []).slice().reverse();
  return section(t('kernelDiag.device'), info([[t('kernelDiag.android'), model.android], [t('status.kernel'), model.kernel, true], [t('kernelDiag.kmi'), model.kmi, true]]), { key: 'kernel-device' })
    + section(t('kernelDiag.module'), info([[t('nav.status'), t(moduleKey[model.availability])], [t('kernelDiag.autoload'), diagnosticBool(model.autoload)], ['CONFIG_NOMOUNT', model.nomount]]), { key: 'kernel-module' })
    + section(t('engineLink.title'), info([[t('nav.status'), t(linkKey[model.link])], [t('kernelDiag.protocol'), protocolLabel(model.protocol)],
      [t('engineLink.controllerApi'), model.controllerApi], [t('engineLink.kernelApi'), model.kernelApi],
      [t('kernelDiag.statusQuery'), t({ observed: 'offline.count.pass', incompatible: 'status.kasumiMismatch',
        unavailable: 'engineLink.unreachable', unmeasured: 'offline.count.unmeasured' }[model.statusQuery])],
      [t('kernelDiag.success'), diagnosticTime(model.lastSuccessfulAt)], [t('kernelDiag.checked'), diagnosticTime(model.lastCheckedAt)],
      [t('kernelDiag.duration'), model.responseTimeMs == null ? null : model.responseTimeMs + ' ms']]), { key: 'kernel-link' })
    + section(t('mountHealth.check'), mountHealthPanel(s), { key: 'kernel-mount-health' })
    + section(t('ui.diagnostics'), info([[t('ui.lastError'), model.error === 'load' ? model.localLoadError : t(errorKey[model.error])], [t('kernelDiag.freshness'), freshnessLabel(model.freshness)],
      [t('kernelDiag.failures'), model.consecutiveFailures]]) + (history.length ? `<h3>${e(t('kernelDiag.history'))}</h3>` + info(history.map(item => [diagnosticTime(item.at), t(linkKey[item.link]) + ' · ' + protocolLabel(item.protocol)])) : '')
      + `<div class="toolbar kernel-diagnostic-actions">${button('refresh', t('ui.refresh'), { disabled: loading })}${button('copy-kernel-summary', t('kernelDiag.copy'))}${button('export-diagnostics', t('kernelDiag.export'), { disabled: s.preview || !s.diagnosticReady || !s.diagnosticOptIn || s.diagnosticBusy || s.diagnosticExport })}</div>`, { key: 'kernel-diagnostic-actions' });
}
function kasumi(s) {
  const lkm = data(s, 'lkm');
  const model = kernelDiagnostics(s.resources, s.kernelDiagnostics);
  return `${error(s, 'system')}${error(s, 'config')}
    ${model.protocol === 'mismatch' ? notice(t('status.kasumiMismatch'), '', 'danger') : ''}
    <div class="runtime-overview ${model.protocol === 'mismatch' ? 'danger' : ''}" data-key="kasumi-status"><span class="runtime-symbol">${icon('cpu')}</span><div><h2>Kasumi Next</h2><p>${e(t(linkKey[model.link]))}${model.availability === 'builtin' ? ` · ${e(t('ui.builtin'))}` : ''}</p></div></div>
    ${kernelCompatibility(s, model)}
    ${disclose(t('ui.advancedOptions'), 'kasumi-links', list(viewRow('lkm', '', lkm.builtin ? t('ui.builtin') : t('ui.external'), 'cpu') + viewRow('hide', '', t('hideRules.subtitle'), 'eye-off') + viewRow('rules', '', '', 'list') + viewRow('diagnostics', '', t('kasumi.hooks.title'), 'terminal')), 'cpu')}`;
}
function dnsRouting(s) {
  const resource = s.resources.dns;
  const route = resource.data;
  const status = resource.ready && !resource.error ? info([
    [t('dns.saved'), t(`dns.profile.${route.profile}`)],
    [t('dns.boot'), t(`dns.state.${route.state}`)],
    [t('dns.applied'), route.applied ? t(`dns.profile.${route.applied}`) : null],
  ]) : error(s, 'dns');
  const connected = resource.ready && !resource.error && route.state === 'connected';
  const card = connected ? `<div class="runtime-overview" data-key="dns-connected"><span class="runtime-symbol">${icon('activity')}</span><div><h2>Connected</h2><p>${e(t(`dns.profile.${route.applied}`))} (IPv4)</p></div></div>` : '';
  return card + section(t('dns.title'), status + `<p class="supporting">${e(t('dns.note'))}</p>`,
    { key: 'dns-routing', action: button('dns-editor', t('dns.configure'), { disabled: !resource.ready || Boolean(resource.error) }) });
}
export function hostsKasumiReady(s) {
  const { system, lkm } = s.resources;
  return system.ready && !system.error && system.data?.kasumiAvailable &&
    lkm.ready && !lkm.error && (lkm.data?.loaded || lkm.data?.builtin);
}
export function hostsScheduleHours(state) {
  const resource = state.resources.hosts;
  const hours = resource.data?.hours;
  return resource.ready && !resource.error && Number.isSafeInteger(hours) && hours >= 0 ? hours : null;
}
function hostsPage(s) {
  const status = data(s, 'hosts');
  const kasumiReady = hostsKasumiReady(s);
  const { system, lkm } = s.resources;
  const availabilityKnown = system.ready && !system.error && lkm.ready && !lkm.error;
  const backends = system.data?.backends;
  const overlaySupported = Array.isArray(backends)
    ? backends.some(item => item.kind === 'overlayfs' && item.available === true)
    : backends?.overlay?.available === true;
  const overlayEnabled = configReady(s) && configValue(s, 'overlayfs_enabled') === true;
  const kasumiUnavailable = status.mode === 'kasumi' && availabilityKnown && !kasumiReady;
  const bootFallback = status.prepared === 'kasumi' && status.mounted === 'overlay';
  const automaticFallback = kasumiUnavailable && !status.conflict &&
    (bootFallback || (overlaySupported && overlayEnabled));
  const selected = status.mode === 'kasumi' && !kasumiReady
    ? (automaticFallback ? 'overlay' : null)
    : status.mode;
  const mountNames = { kasumi: 'Kasumi Next', overlay: 'OverlayFS', magic: 'Magic Mount' };
  const runtimeLabel = {
    loaded: 'loaded', unloaded: 'notLoaded', interrupted: 'interrupted',
    not_mounted: 'notMounted', not_prepared: 'notPrepared', busy: 'busy',
    unverified: 'unverified', conflict: 'conflict',
  }[status.live] ?? 'unknown';
  const liveOperation = status.live === 'loaded' ? 'unload' : 'load';
  const canToggle = ['loaded', 'unloaded', 'interrupted'].includes(status.live) &&
    ['kasumi', 'magic'].includes(status.mounted) &&
    s.resources.hosts.ready && !s.resources.hosts.error && !status.conflict &&
    s.mutations['hosts:live']?.phase !== 'saving';
  const hours = hostsScheduleHours(s);
  const actions = [
    [t('hosts.sources'), t('hosts.sourcesHint'), 'hosts-sources'],
    [t('hosts.inspect.title'), t('hosts.inspect.hint'), 'hosts-inspect-domain'],
    [t('hosts.schedule'), hours == null ? '—' : hours ? t('hosts.scheduleHours', { hours }) : t('hosts.scheduleOff'), 'hosts-hours'],
    [t('hosts.allow'), t('hosts.allowHint'), 'hosts-allow'],
    [t('hosts.deny'), t('hosts.denyHint'), 'hosts-deny'],
  ];
  const kasumiNote = 'Kasumi Next is recommended on supported kernels because it redirects hosts lookups directly in the kernel.';
  const note = {
    kasumi: kasumiNote, off: kasumiNote,
    overlay: 'OverlayFS layers your hosts file over the system copy, keeping the original intact.',
    magic: 'Magic Mount uses a bind mount to present your hosts file at the system path.',
  }[status.mode];
  return error(s, 'hosts') +
    section(t('hosts.card.live'), `<div class="runtime-overview" data-key="hosts-live-status"><span class="runtime-symbol">${icon('activity')}</span><div><h2>${e(runtimeLabel === 'busy' ? t('hostsOrigin.busy') : t('hosts.card.' + runtimeLabel))}</h2><p>${e(mountNames[status.mounted] ?? t('hosts.card.unverifiedMount'))}</p></div></div>` +
      info([[t('hosts.card.savedBackend'), mountNames[status.mode] ?? t('hosts.scheduleOff')], [t('hosts.card.preparedAtBoot'), mountNames[status.prepared]],
        [t('hosts.card.mountTarget'), status.mounted ? '/system/etc/hosts' : null, true]]) +
      (bootFallback ? '<p class="supporting">Using OverlayFS fallback this boot.</p>' : '') +
      (status.mounted === 'overlay'
        ? '<p class="supporting">Live switching is unavailable for the staged OverlayFS copy.</p>'
        : '<p class="supporting">Live controls reuse this boot’s prepared list. Backend changes apply after reboot.</p>'),
      { key: 'hosts-live', action: button('hosts-live', t(liveOperation === 'load' ? 'hosts.card.load' : 'hosts.card.unload'),
        { 'data-operation': liveOperation, disabled: !canToggle }) }) +
    section(t('hosts.card.blockingRecords'), info([[t('hosts.card.uniqueDomains'), status.count?.toLocaleString()]]),
      { key: 'hosts-blocking' }) +
    section(t('hosts.card.systemless'), list(actions.map(([title, subtitle, action]) => row({ title, subtitle, action, symbol: 'list', disabled: action === 'hosts-hours' && hours == null })).join('') + row({ title: 'Preview Hosts backup', action: 'hosts-import-preview', symbol: 'file-search' }))) +
    disclose(t('hosts.lastDownload'), 'hosts-downloads', (status.feeds || []).map(({ url, stamp, checked, succeeded, outcome, reason }) => {
      const downloaded = stamp ? new Date(stamp * 1000).toLocaleString() : t('hosts.never');
      const resultKey = {
        updated: 'hosts.feedUpdated', unchanged: 'hosts.feedUnchanged',
        failed: stamp ? 'hosts.feedFailedCached' : 'hosts.feedFailedEmpty',
      }[outcome];
      const headline = [resultKey && t(resultKey), reason && t(`hosts.feedReason.${reason}`)].filter(Boolean).join(' · ');
      let source = url;
      try { source = new URL(url).hostname || url; } catch { /* preserve an unrecognized source */ }
      return `<details class="disclosure hosts-feed" data-key="${e(url)}"><summary>
        <span class="row-copy"><strong dir="auto">${e(source)}</strong><small>${e([headline, downloaded].filter(Boolean).join(' · '))}</small></span>${icon('chevron-down')}
      </summary>${info([[t('hosts.sources'), url, true], ...(checked ? [[t('hostsOrigin.checked'), new Date(checked * 1000).toLocaleString()]] : []),
        ...(succeeded ? [[t('hostsOrigin.succeeded'), new Date(succeeded * 1000).toLocaleString()]] : [])])}
      ${outcome === 'failed' && reason && s.resources.hosts.ready && !s.resources.hosts.error
        ? button('hosts-retry-source', t('hosts.retrySource'), { 'data-url': url, 'aria-label': `${t('hosts.retrySource')}: ${url}` }) : ''}</details>`;
    }).join(''),
      'history') +
    disclose(t('ui.advancedOptions'), 'hosts-advanced', section(t('hosts.card.protocol'), list([['off', t('hosts.scheduleOff')], ['kasumi', kasumiReady ? 'Kasumi Next (Recommended)' : 'Kasumi Next (Load Kernel Module First)'],
      ['overlay', 'OverlayFS'], ['magic', 'Magic Mount']].map(([value, label]) =>
      row({ title: label, subtitle: value === 'overlay' && automaticFallback ? t('hosts.card.automaticFallback') : '',
        action: 'hosts-protocol', data: { 'data-mode': value, 'aria-pressed': String(value === selected) },
        trailing: value === selected ? icon('check') : '<span></span>',
        disabled: !s.resources.hosts.ready || Boolean(s.resources.hosts.error || (status.conflict && value !== 'off') || (value === 'kasumi' && !kasumiReady)) })).join('')) +
      `<p class="supporting">${e(status.conflict ? `Remove ${status.conflict} to enable hosts.`
        : automaticFallback && !bootFallback ? 'OverlayFS will be used at boot if Kasumi Next is unavailable.'
          : t('ui.nextBoot'))}</p>`) +
      (note ? `<p class="hosts-note">${e(note)}</p>` : '') + dnsRouting(s));
}
function diagnosticHistory(record) {
  if (!record || !['saved', 'failed', 'unverified'].includes(record.result) ||
      typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) return '';
  const date = new Date(record.at).toLocaleString();
  const file = typeof record.file === 'string' && /^kagami-diagnostics-\d{8}-\d{6}-[A-Za-z0-9]{6}\.txt$/.test(record.file)
    ? record.file : '';
  return info([
    [t('diag.lastAttempt'), date],
    [t('diag.lastResult'), t('diag.result.' + record.result)],
    ...(record.result === 'saved' && file ? [[t('diag.lastFile'), file, true]] : []),
  ]);
}
function settingsPage(s, islands) {
  const diagnosticPause = islands ? '<label class="list-row" data-key="diagnostic-pause" data-webui-island="diagnostic-pause"></label>' : `<label class="list-row" data-key="diagnostic-pause">
    <span class="row-symbol">${icon('logs')}</span>
    <span class="row-copy"><strong id="diag-pause-label">${e(t('diag.pauseLogs'))}</strong>
      <small id="diag-pause-hint">${e(t('diag.pauseHint'))}</small></span>
    <md-switch data-ui-diagnostic-pause aria-labelledby="diag-pause-label" aria-describedby="diag-pause-hint"
      ${!s.diagnosticOptIn ? 'selected' : ''} ${s.preview || !s.diagnosticReady || s.diagnosticBusy || s.diagnosticExport ? 'disabled' : ''}></md-switch>
  </label>`;
  const blur = `<label class="list-row" data-key="glass-blur">
    <span class="row-symbol">${icon('layers')}</span>
    <span class="row-copy"><strong id="blur-label">${e(t('appearance.blur'))}</strong>
      <small id="blur-hint">${e(t('appearance.blurHint'))}</small></span>
    <md-switch data-ui-blur aria-labelledby="blur-label" aria-describedby="blur-hint" ${!s.blur ? 'selected' : ''}></md-switch>
  </label>`;
  const backgroundStatus = s.backgroundBusy ? t('appearance.loading')
    : s.backgroundName || (s.backgroundSet ? t('appearance.backgroundStored') : 'Dusk Basin');
  const background = `<details class="background-options" data-key="background">
    <summary class="background-copy"><span class="background-swatch" aria-hidden="true"></span>
      <span class="row-copy"><strong>${e(t('appearance.backgroundImage'))}</strong>
      <small role="status">${e(backgroundStatus)}</small>
      ${s.backgroundError ? `<small role="alert" class="field-error">${e(s.backgroundError)}</small>` : ''}</span>
      ${icon('chevron-down')}</summary>
    <p class="supporting">${e(t('appearance.backgroundLimits'))}</p>
    <div class="gallery">
      <strong>${e(t('appearance.wallpapers'))}</strong>
      <small>${e(t('appearance.wallpapersHint'))}</small>
      <div>${gallery.map(name => `<button type="button" data-action="gallery" data-name="${name}" aria-pressed="${String(s.backgroundName === name)}" ${s.backgroundBusy ? 'disabled' : ''}>${name}</button>`).join('')}</div>
    </div>
    <div class="background-buttons">
      ${button('choose-background', t(s.backgroundSet ? 'appearance.changeImage' : 'appearance.chooseImage'), { disabled: s.backgroundBusy })}
      ${s.backgroundSet || s.backgroundError ? button('reset-background', t('appearance.resetImage'), { disabled: s.backgroundBusy }, 'text') : ''}
    </div>
  </details>`;
  const preferences = row({ title: t('ui.theme'), subtitle: t(`ui.theme.${s.theme}`), symbol: 'moon', action: 'preference', data: { 'data-key': 'theme' } })
    + blur + row({ title: t('newUx.accessibility'), symbol: 'monitor', action: 'accessibility-appearance' }) + row({ title: t('ui.language'), subtitle: LANGUAGE_OPTIONS.find(option => option.value === s.language)?.label, symbol: 'languages', action: 'preference', data: { 'data-key': 'language' } });
  return `${section(t('ui.preferences'), list(preferences + background), { key: 'preferences' })}
    ${section(t('ui.diagnostics'), `<p class="supporting">${e(t('diag.description'))}</p>${list(diagnosticPause + row({
      title: t('diag.export'), subtitle: t(s.diagnosticExport ? 'diag.exporting' : s.diagnosticOptIn ? 'diag.downloads' : 'diag.loggingPaused'),
      symbol: 'download', action: 'export-diagnostics', key: 'export-diagnostics',
      disabled: Boolean(s.preview || !s.diagnosticReady || !s.diagnosticOptIn || s.diagnosticBusy || s.diagnosticExport),
    }))}${s.preview ? '' : diagnosticHistory(s.diagnosticLast)}`, { key: 'diagnose-export' })}
    ${disclose(t('ui.advancedOptions'), 'settings-advanced', `
    ${error(s, 'config')}${section(t('ui.mounting'), `${settings(s, ['mount_backend', 'overlayfs_enabled', 'magic_mount_enabled'])}${list(viewRow('storage', '', t('config.fsType'), 'hard-drive') + viewRow('partitions', '', `${data(s, 'config').partitions?.length ?? '—'}`, 'folder'))}<p class="supporting">${e(t('ui.nextBoot'))}</p>`, { key: 'mount-settings' })}

    ${section(t('ui.checkpoint'), `<p class="supporting">${e(t('ui.checkpointScope'))}</p>${list(row({ title: t('ui.checkpointCreate'), symbol: 'save', action: 'checkpoint-create', disabled: !configReady(s) }) + row({ title: t('ui.checkpointRestore'), symbol: 'history', action: 'checkpoint-restore', disabled: !configReady(s) }))}${mutation(s, 'config:checkpoint')}${mutation(s, 'config:restore-checkpoint')}`, { key: 'checkpoint' })}
    ${section('QA workspaces', list(viewRow('workspaces', 'Android workspaces', 'Separate app data for testing', 'layers')), { key: 'workspaces-link' })}
    <details class="section disclosure" data-key="logging-settings"><summary>${e(t('ui.advancedLogging'))}${icon('chevron-down')}</summary>${settings(s, ['debug', 'verbose', 'enable_kernel_debug'])}<div class="row-list">${row({
      title: t('diag.saveToDownloads'),
      subtitle: t(s.diagnosticExport ? 'diag.exporting' : s.diagnosticOptIn ? 'diag.downloads' : 'diag.loggingPaused'),
      symbol: 'download', action: 'save-logging-report', key: 'save-logging-report',
      disabled: Boolean(s.preview || !s.diagnosticReady || !s.diagnosticOptIn || s.diagnosticBusy || s.diagnosticExport),
    })}</div></details>`)}
    ${section(t('info.title'), list(viewRow('about', 'Kagami Mount Lab', data(s, 'meta').version || '—', 'info')), { key: 'about-link' })}`;
}
function lkmPage(s) {
  const lkm = data(s, 'lkm');
  const ready = s.resources.lkm.ready && !s.resources.lkm.error;
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('lkm:') && value.phase === 'saving');
  const controls = ready && !lkm.builtin && lkm.external_management !== false;
  return `${error(s, 'lkm')}${lkm.builtin ? notice(t('ui.builtin'), t('ui.builtinDesc')) : ''}
    ${info([[t('ui.lkmManagement'), !ready ? t('ui.unknown') : lkm.builtin ? t('ui.builtin') : t(lkm.loaded ? 'kasumi.lkm.loaded' : 'kasumi.lkm.notLoaded')], [t('ui.detectedKmi'), lkm.detected_kmi || '—', true], [t('ui.asset'), lkm.asset || '—', true]])}
    ${controls ? `<div class="actions" data-key="lkm-actions">${button(lkm.loaded ? 'lkm-unload' : 'lkm-load', t(lkm.loaded ? 'kasumi.lkm.unload' : 'kasumi.lkm.load'), { disabled: busy }, 'filled', 'power')}</div>${section(t('ui.behavior'), `<div class="setting-list"><label class="setting-row"><span class="row-symbol">${icon('rotate-ccw')}</span><span class="row-copy"><strong id="label-autoload">${e(t('kasumi.lkm.autoload'))}</strong><small>${e(t('ui.autoloadDesc'))}</small></span><md-switch data-field="lkm_autoload" aria-labelledby="label-autoload" ${lkm.autoload ? 'selected' : ''} ${busy ? 'disabled' : ''}></md-switch></label>${row({ title: t('kasumi.lkm.kmiOverride'), subtitle: lkm.kmi_override || t('ui.default'), symbol: 'cpu', action: 'kmi-edit', disabled: busy })}</div>`, { key: 'lkm-settings' })}` : ''}
    ${['lkm:load', 'lkm:unload', 'lkm:autoload', 'lkm:kmi'].map(key => mutation(s, key)).join('')}
    ${lkm.last_error ? notice(t('ui.lastError'), lkm.last_error, 'danger') : ''}
    ${lkm.unload?.attempted ? section(t('kasumi.lkm.unload'), info(Object.entries(lkm.unload).filter(([, value]) => typeof value !== 'object').map(([key, value]) => [key, String(value)])), { key: 'unload-details' }) : ''}`;
}
function hidePage(s) {
  const saved = data(s, 'userRules', []).map(rule => typeof rule === 'string' ? { path: rule, bypass: false } : rule), active = data(s, 'rules', []);
  const disabled = !s.resources.userRules.ready || Boolean(s.resources.userRules.error);
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('hide:') && value.phase === 'saving');
  const suggestions = data(s, 'hideSuggestions', []);
  const pendingSuggestions = Array.isArray(suggestions) ? suggestions.filter(path => !saved.some(rule => rule.path === path)) : [];
  const suggestResource = s.resources.hideSuggestions;
  const suggestionContent = pendingSuggestions.length
    ? `<div class="chips">${pendingSuggestions.map(path => `<button class="chip" data-action="hide-add" data-path="${e(path)}" ${disabled || busy ? 'disabled' : ''}><code dir="ltr">${e(path)}</code></button>`).join('')}</div>`
    : `<p class="supporting">${!suggestResource.ready && !suggestResource.error ? 'Scanning device paths…' : 'No new root trace files found.'}</p>`;
  return `${error(s, 'userRules')}${error(s, 'rules')}${section(t('hideRules.userRules'), saved.length ? list(saved.map(({ path, bypass }) => `<div class="rule-row" data-key="${e(path)}"><details class="disclosure hide-options"><summary><span class="hide-summary"><code dir="ltr">${e(path)}</code><span class="badges">${bypass ? badge(t('bypass.global')) : ''}${badge(t(!s.resources.rules.error && s.resources.rules.ready && active.some(rule => rule.path === path && rule.type === 'HIDE') ? 'ui.hideActive' : 'ui.hidePending'))}</span></span>${icon('chevron-down')}</summary>${bypassSwitch(s, bypass, 'hide_bypass', `data-path="${e(path)}"`, disabled || busy, true)}</details>${iconButton('hide-remove', 'trash-2', t('ui.remove'), { 'data-path': path, disabled: disabled || busy })}</div>`).join('')) : s.resources.userRules.ready ? empty(t('hideRules.noUserRules'), 'eye-off') : '', { key: 'hide-paths', action: button('hide-add', t('ui.add'), { disabled: disabled || busy }, 'tonal', 'plus') })}
    ${Object.keys(s.mutations).filter(key => key.startsWith('hide:')).map(key => mutation(s, key)).join('')}
    ${section('Root trace suggestions', `<p class="supporting">Existing root trace files from the NoMount-Suite scan list. Only files found on this device are suggested.</p>${suggestResource.error ? error(s, 'hideSuggestions') : suggestionContent}`, { key: 'hide-suggestions', action: button('hide-rescan', 'Scan again', { disabled: busy || suggestResource.loading }, 'text', 'refresh-cw') })}
    ${section(t('ui.quickPaths'), `<div class="chips">${['/dev/scene', '/dev/cpuset/scene-daemon', '/sdcard/Download/advanced', '/sdcard/MT2', '/data/adb/magisk'].map(path => `<button class="chip" data-action="hide-add" data-path="${e(path)}" ${disabled || busy || saved.some(rule => rule.path === path) ? 'disabled' : ''}><code dir="ltr">${e(path)}</code></button>`).join('')}</div>`, { key: 'quick-paths' })}`;
}
function rulesPage(s) {
  const rules = data(s, 'rules', []);
  return `${error(s, 'rules')}${rules.length ? `<div class="rule-details">${rules.map((rule, index) => `<details class="disclosure" data-key="rule-${index}-${e(rule.path)}"><summary><span><code dir="ltr">${e(rule.path)}</code><small>${e(rule.type)} · ${e(t(rule.isUserDefined ? 'ui.userRule' : 'ui.moduleRule'))}</small>${rule.bypass === true ? badge(t('bypass.global')) : ''}</span>${icon('chevron-down')}</summary>${info([[t('ui.type'), rule.type], [t('ui.target'), rule.target || '—', true], [t('ui.source'), rule.source || '—', true]])}</details>`).join('')}</div>` : s.resources.rules.ready ? empty(t('ui.noActiveRules'), 'list') : ''}`;
}
const FEATURE_NAMES = {
  safe_rule_retire: 'Safe rule retirement', rule_bypass: 'Rule bypass', managed_hide: 'Managed hide',
  mount_hide: 'Mount hide', maps_spoof: 'Maps spoof', statfs_spoof: 'Statfs spoof',
  kstat_spoof: 'Kstat spoof', merge_dir: 'Merge directory', overlay_xattr_hide: 'OverlayFS xattr hide',
  selinux_fix: 'SELinux Guard', quiesce: 'Unload quiesce', stealth: 'Stealth',
  process_camo: 'Process camouflage', property_spoof: 'Property spoof',
  uname_spoof: 'uname spoof', cmdline_spoof: 'Cmdline spoof', whiteout: 'Whiteout rules',
  statx_override: 'statx override', dpath_clean: 'd_path cleanup',
};
const FEATURE_STATUS_TONE = { ok: 'success', disabled: 'muted', unsupported: 'danger', unknown: 'warning' };
function featureDiagnosticRows(s) {
  const resource = s.resources.featureDiagnostics;
  if (!resource.ready || resource.error) return '';
  return (resource.data?.features || []).map(item => {
    const status = item.status || 'unknown';
    const statusLabel = status === 'ok' ? 'Working' : status === 'disabled' ? 'Off' : status === 'unsupported' ? 'Unsupported' : 'Unverified';
    return `<div class="list-row" data-key="feature-check-${e(item.id)}"><span class="row-symbol">${icon('activity')}</span><span class="row-copy"><strong>${e(FEATURE_NAMES[item.id] || item.id)}</strong><small dir="auto">${e(item.evidence || '')}</small></span>${badge(statusLabel, FEATURE_STATUS_TONE[status] || 'warning')}</div>`;
  }).join('');
}
function evasionRulesSection(s) {
  const resource = s.resources.evasion;
  const ready = resource.ready && !resource.error;
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('evasion:') && value.phase === 'saving');
  const disabled = !ready || !configReady(s) || busy;
  const profile = ready ? resource.data : { camo: [], property: [], whiteouts: [] };
  const group = (title, count, key, content, action, actionLabel, extra = '') => `<h3 class="evasion-group-title">${e(title)} (${count})</h3>
    ${content || `<p class="supporting">${e(`No ${title.toLowerCase()} yet.`)}</p>`}
    <div class="toolbar">${button(action, actionLabel, { disabled }, 'tonal', 'plus')}${extra}</div>`;
  const camoRows = profile.camo.map((rule) => `<div class="rule-row" data-key="evasion-camo-${e(rule.uid)}-${e(rule.origComm)}">
      <div class="rule-content"><code dir="ltr">${e(rule.origComm)}</code><span>${e(`Masked as ${rule.maskedComm} · UID ${rule.uid}`)}</span></div>
      ${iconButton('evasion-camo-remove', 'trash-2', 'Remove', { 'data-uid': rule.uid, 'data-orig': rule.origComm, disabled, 'aria-label': `Remove camouflage rule for ${rule.origComm}` })}
    </div>`).join('');
  const propertyRows = profile.property.map((rule) => `<div class="rule-row" data-key="evasion-property-${e(rule.name)}">
      <div class="rule-content"><code dir="ltr">${e(rule.name)}</code><span>${e(`${rule.value || '(empty)'}${rule.flags === 2 ? ' · prefix match' : ''}`)}</span></div>
      ${iconButton('evasion-property-remove', 'trash-2', 'Remove', { 'data-name': rule.name, disabled, 'aria-label': `Remove property rule ${rule.name}` })}
    </div>`).join('');
  const whiteoutRows = profile.whiteouts.map((path) => `<div class="rule-row" data-key="evasion-whiteout-${e(path)}">
      <div class="rule-content"><code dir="ltr">${e(path)}</code><span>Ignore module files at this path</span></div>
      ${iconButton('evasion-whiteout-remove', 'trash-2', 'Remove', { 'data-path': path, disabled, 'aria-label': `Remove whiteout ${path}` })}
    </div>`).join('');
  const body = `<p class="supporting">Rules are stored in <code dir="ltr">/data/adb/kagami_mount_lab/stealth.profile</code> and sent to the kernel as soon as you save. Adding a rule turns on its feature switch.</p>
    ${error(s, 'evasion')}
    <div class="evasion-rule-group" data-key="evasion-camo-group">${group('Camouflage rules', profile.camo.length, 'camo', camoRows, 'evasion-camo-add', 'Add camouflage rule')}</div>
    <div class="evasion-rule-group" data-key="evasion-property-group">${group('Property rules', profile.property.length, 'property', propertyRows, 'evasion-property-add', 'Add property rule', button('evasion-property-preset', 'Add standard build properties', { disabled }, 'text', 'sliders-horizontal'))}</div>
    <div class="evasion-rule-group" data-key="evasion-whiteout-group">${group('Whiteout rules', profile.whiteouts.length, 'whiteout', whiteoutRows, 'evasion-whiteout-add', 'Add whiteout rule')}</div>
    ${Object.keys(s.mutations).filter((key) => key.startsWith('evasion:')).map((key) => mutation(s, key)).join('')}`;
  return section('Evasion rules', body, { key: 'evasion-rules' });
}
function policySection(s) {
  const config = data(s, 'config');
  const resource = s.resources.policy;
  const runtime = resource.ready && !resource.error ? resource.data : null;
  const editable = configReady(s) && !s.resources.config.error;
  const busy = Object.keys(s.mutations).some((key) => key.startsWith('config:policy') && s.mutations[key].phase === 'saving');
  const disabled = !editable || busy;
  const policy = config.policy || {};
  const allow = Array.isArray(policy.allow_uids) ? policy.allow_uids : [];
  const deny = Array.isArray(policy.deny_uids) ? policy.deny_uids : [];
  const runtimeText = runtime
    ? `${runtime.effective_owner} · allow ${runtime.allow_count} · deny ${runtime.deny_count}`
    : resource.loading ? 'Loading…' : 'Unavailable';
  const rows = (kind, uids) => uids.length
    ? list(uids.map(uid => `<div class="rule-row" data-key="policy-${kind}-${e(uid)}"><code class="rule-content" dir="ltr">${e(uid)}</code>${iconButton('policy-uid-remove', 'trash-2', 'Remove', { 'data-kind': kind, 'data-uid': uid, disabled, 'aria-label': `Remove UID ${uid} from ${kind} list` })}</div>`).join(''))
    : `<p class="supporting">${kind === 'allow' ? 'No concealed app UIDs.' : 'No excluded app UIDs.'}</p>`;
  const owner = policy.owner || 'auto';
  const ownerLabel = POLICY_OWNER_LABELS[owner] || owner;
  const listWarning = owner === 'kernelsu' && (allow.length || deny.length)
    ? notice('UID lists still apply to KernelSU policy', [
        allow.length ? `Allow list (${allow.length}): only its UIDs can be concealed.` : '',
        deny.length ? `Deny list (${deny.length}): its UIDs are always excluded.` : '',
      ].filter(Boolean).join(' '), 'warning')
    : '';
  const check = s.policyCheck;
  const checkLabels = { spoof: 'Concealed (SPOOF)', view: 'Visible (VIEW)', none: 'Not concealed (NONE)' };
  const liveLabel = check && check.provider_live
    ? `${check.effective_owner === 'apatch' ? 'APatch exclude' : 'KernelSU unmount'} live answer: ${check.provider_result === 1 ? 'yes' : 'no'}`
    : 'Live provider answer: not queried';
  const checkNotice = check ? notice(`UID ${check.uid} · ${checkLabels[check.scope] || check.scope}`,
    `${liveLabel} · effective owner: ${check.effective_owner} · allow list match: ${check.in_allow ? 'yes' : 'no'} · deny list match: ${check.in_deny ? 'yes' : 'no'} · module ${check.enabled ? 'enabled' : 'disabled'}`,
    check.scope === 'spoof' ? '' : 'warning') : '';
  return section('App concealment policy', `<p class="supporting">KernelSU and APatch are queried live per UID; their lists are not copied into these fields. Allow and deny UID lists still apply: a non-empty allow list limits concealment to its UIDs; deny UIDs always win. Manual mode conceals only allow-listed UIDs.</p>
    ${error(s, 'policy')}
    ${listWarning}
    ${info([['Runtime policy', runtimeText], ['Configured owner', ownerLabel]])}
    ${row({ title: 'Policy owner', subtitle: ownerLabel, symbol: 'shield', action: 'policy-owner', disabled })}
    <div class="toolbar">${button('policy-check-uid', 'Check UID decision', { disabled: !runtime }, 'tonal', 'search')}</div>
    ${checkNotice}
    <h3 class="evasion-group-title">Concealed apps (allow list) (${allow.length})</h3>
    ${rows('allow', allow)}
    <div class="toolbar">${button('policy-add-allow', 'Add app to allow list', { disabled }, 'tonal', 'plus')}${button('policy-add-detectors', 'Add root detector apps', { disabled }, 'text', 'search')}</div>
    <h3 class="evasion-group-title">Excluded apps (deny list) (${deny.length})</h3>
    ${rows('deny', deny)}
    <div class="toolbar">${button('policy-add-deny', 'Add app to deny list', { disabled }, 'tonal', 'plus')}</div>
    ${Object.keys(s.mutations).filter((key) => key.startsWith('config:policy')).map((key) => mutation(s, key)).join('')}`, { key: 'kasumi-policy' });
}
function featuresPage(s) {
  const system = data(s, 'system');
  const resource = s.resources.featureDiagnostics;
  const rows = featureDiagnosticRows(s);
  const diagnostic = resource?.loading ? `<p role="status">${e(t('Checking features…'))}</p>`
    : resource?.error ? error(s, 'featureDiagnostics')
    : rows ? list(rows)
    : `<p class="supporting">${e(t('Run feature diagnostics to check the current kernel state.'))}</p>`;
  return `${error(s, 'config')}${error(s, 'system')}
    ${section(t('Feature diagnostics'), `<p class="supporting">${e(t('Run a read-only check of each feature on the running kernel and show whether its control is applied.'))}</p><div class="toolbar">${button('features-diagnose', t('Run feature diagnostics'), { disabled: resource?.loading }, 'tonal', 'refresh-cw')}</div>${diagnostic}`, { key: 'feature-diagnostics' })}
    ${disclose(t('ui.advancedOptions'), 'feature-advanced', `
    ${section(t('ui.behavior'), settings(s, ['kasumi_enabled', 'enable_stealth']), { key: 'feature-engine' })}
    ${policySection(s)}
    ${section(t('ui.protection'), settings(s, ['enable_mount_hide', 'enable_overlay_xattr_hide', 'enable_maps_spoof', 'enable_statfs_spoof', 'enable_selinux_fix']), { key: 'feature-visibility' })}
    ${section(t('Rule engine'), settings(s, ['enable_kstat_spoof', 'enable_merge_dir', 'enable_managed_hide', 'enable_rule_bypass', 'enable_safe_rule_retire']), { key: 'feature-rules' })}
    ${section(t('Evasion'), settings(s, ['enable_process_camo', 'enable_property_spoof', 'enable_uname_spoof', 'enable_cmdline_spoof', 'enable_whiteout', 'enable_statx_override', 'enable_dpath_clean']), { key: 'feature-evasion' })}
    ${evasionRulesSection(s)}
    ${section(t('Lifecycle'), settings(s, ['enable_quiesce']), { key: 'feature-lifecycle' })}
    ${section(t('ui.features'), `<div class="chips">${(system.features?.names || []).map(name => badge(name)).join('') || e(t('ui.empty'))}</div>`, { key: 'feature-list' })}
    <details class="section disclosure" data-key="hooks"><summary>${e(t('kasumi.hooks.title'))}${icon('chevron-down')}</summary><pre class="terminal" dir="ltr">${e(system.hooks || t('ui.noHooks'))}</pre></details>`)}`;
}
function diagnostics(s) {
  const system = data(s, 'system');
  return `${error(s, 'system')}${info([[t('ui.logPath'), data(s, 'meta').log_file || data(s, 'config').logfile || '—', true]])}${section(t('kasumi.hooks.title'), `<pre class="terminal" dir="ltr">${e(system.hooks || t('ui.noHooks'))}</pre>`, { key: 'hooks' })}`;
}
function storagePage(s) {
  return `${error(s, 'config')}${notice(t('ui.nextBoot'))}${section(t('config.fsType'), settings(s, ['fs_type', 'overlay_writable']), { key: 'filesystems' })}${section(t('ui.storage'), settings(s, ['moduledir', 'work_dir', 'mirror_dir', 'mirror_img', 'mirror_img_size_mb', 'mountsource']), { key: 'paths' })}`;
}
function partitionsPage(s) {
  const partitions = data(s, 'config').partitions || [];
  const disabled = !configReady(s) || s.mutations['config:partitions']?.phase === 'saving';
  return `${error(s, 'config')}${notice(t('ui.nextBoot'))}<div class="actions">${button('partition-add', t('ui.add'), { disabled }, 'filled', 'plus')}${button('partition-scan', t('config.scanPartitions'), { disabled }, 'tonal', 'search')}</div>
    ${partitions.length ? list(partitions.map(name => `<div class="rule-row" data-key="${e(name)}"><code class="rule-content" dir="ltr">${e(name)}</code>${iconButton('partition-remove', 'trash-2', t('ui.remove'), { 'data-name': name, disabled })}</div>`).join('')) : empty()}
    ${mutation(s, 'config:partitions')}`;
}
const MAX_CACHED_LOG_TEXT = 128 * 1024;
let logIndex;
let fullLog;
export function clearLogSearchIndex() {
  logIndex = undefined;
  fullLog = undefined;
}
export function logResultView(s) {
  if (!s.resources.logs.ready) {
    clearLogSearchIndex();
    return { markup: '' };
  }
  const text = data(s, 'logs', '');
  if (fullLog?.text !== text) fullLog = undefined;
  const needle = s.logSearch.toLocaleLowerCase();
  if (!needle) {
    logIndex = undefined;
    if (fullLog) return fullLog;
    if (!/[^\n]/.test(text)) return { markup: empty(t('logs.noLogs'), 'logs') };
    const view = { text, chunks: logChunks(text) };
    // A single bounded snapshot avoids escaping and chunking an unchanged
    // log again on refresh or when the search field is cleared.
    if (text.length <= MAX_CACHED_LOG_TEXT) fullLog = view;
    return view;
  }
  if (logIndex?.text !== text) {
    const lines = text.split('\n');
    logIndex = { text, entries: lines.map(line => ({ line, folded: line.toLocaleLowerCase() })) };
  }
  const locale = getLanguage();
  if (logIndex.needle === needle && logIndex.locale === locale) return logIndex.view;
  // Extending a query cannot match a line that failed its previous prefix.
  const candidates = logIndex.needle && needle.startsWith(logIndex.needle) ? logIndex.matches : logIndex.entries;
  const matches = [];
  const selected = [];
  let nonempty = false;
  for (const entry of candidates) {
    if (!entry.folded.includes(needle)) continue;
    matches.push(entry);
    if (entry.line) nonempty = true;
    selected.push(entry.line);
  }
  logIndex.needle = needle;
  logIndex.locale = locale;
  logIndex.matches = matches;
  if (nonempty) {
    const selectedText = selected.join('\n');
    logIndex.view = { text: selectedText, chunks: logChunks(selectedText) };
  } else {
    logIndex.view = { markup: empty(t('ui.noResults'), 'logs') };
  }
  return logIndex.view;
}
export function logResults(s) {
  return logMarkup(logResultView(s));
}
function logsPage(s) {
  return `<div class="segmented" data-key="log-type" role="group" aria-label="${e(t('nav.logs'))}">${['system', 'kernel'].map(type => `<button data-action="log-type" data-type="${type}" aria-pressed="${type === s.logType}">${e(t(`logs.${type}Log`))}</button>`).join('')}</div>
    <div class="toolbar" data-key="log-toolbar">${search('log-search', s.logSearch, t('ui.searchLogs'))}${iconButton('copy-logs', 'copy', t('ui.copy'), { disabled: !s.resources.logs.ready || Boolean(s.resources.logs.error) })}${s.logType === 'system' ? iconButton('clear-logs', 'trash-2', t('logs.clear'), { disabled: s.mutations['logs:clear']?.phase === 'saving' }) : ''}</div>
    ${error(s, 'logs')}${mutation(s, 'logs:clear')}<div id="log-results" data-key="log-results">${logResults(s)}</div>`;
}
function conflictTargetRow(item, modules, symbol, key) {
  const owners = item.modules.map(id => {
    const module = modules.get(id);
    return module
      ? `<button type="button" class="conflict-owner-link" data-action="module-detail" data-id="${e(id)}" aria-label="${e(`${t('ui.moduleInfo')}: ${id}`)}" dir="ltr">${e(id)}</button>`
      : `<small dir="ltr">${e(id)}</small>`;
  }).join('');
  return `<div class="list-row conflict-target" data-key="${e(key)}"><span class="row-symbol">${icon(symbol)}</span>
    <span class="row-copy"><strong dir="ltr">${e(item.file)}</strong><span class="conflict-owners">${owners}</span></span></div>`;
}
function conflictsPage(s) {
  const resource = s.resources.conflicts;
  const scope = `<p class="supporting">${e(t('conflictPreview.scope'))}</p>`;
  // Results only describe the most recent complete attempt, including after a
  // manual refresh. A stale snapshot must not be mistaken for a current verdict.
  if (resource.loading) return scope + resourceState({ ready: false }, 'conflicts');
  if (resource.error) return scope + resourceState({ ...resource, ready: false }, 'conflicts');
  if (!resource.ready) return scope + resourceState(resource, 'conflicts');
  const conflicts = data(s, 'conflicts', []);
  const modules = new Map(s.resources.modules.error ? [] : data(s, 'modules', []).map(module => [module.id, module]));
  const rows = conflicts.map(item => {
    if (!item.descendants) {
      return conflictTargetRow(item, modules, 'circle-alert', `exact:${item.file}`);
    }
    return section(t('conflictPreview.fileAncestor'), list([
      conflictTargetRow(item, modules, 'circle-alert', `ancestor:${item.file}`),
      ...item.descendants.map(child => conflictTargetRow(child, modules, 'file-text', `descendant:${child.file}`)),
    ].join('')), { key: `group:${item.file}` });
  }).join('');
  return scope + (conflicts.length ? list(rows) : empty(t('modules.noConflicts'), 'shield-check'));
}
function mountOutcomesPage(s) {
  const resource = s.resources.modules;
  const model = kernelDiagnostics(s.resources, s.kernelDiagnostics);
  const { availability } = model;
  const link = ['checking', 'stale', 'load-failed'].includes(model.link) ? 'unknown' : model.link;
  const fields = [
    [`Kasumi Next · ${t('ui.lkmManagement')}`, t(moduleKey[availability])],
    [t('engineLink.title'), t(linkKey[model.link])],
    ...(link === 'unknown' ? [] : [[t('engineLink.controllerApi'), model.controllerApi ?? t('ui.unverified')],
      [t('engineLink.kernelApi'), model.kernelApi ?? t('ui.unverified')]]),
  ];
  const scope = `<p class="supporting">${e(t('mountOutcomes.scope'))}</p><div class="mount-outcome-kasumi" data-key="mount-outcome-kasumi" data-lkm-status="${availability}" data-engine-link="${link}">${info(fields)}</div>`;
  if (resource.loading || resource.error || !resource.ready) {
    return scope + resourceState({ ...resource, ready: false }, 'modules');
  }
  const reasons = {
    no_record: 'mountOutcomes.noRecord',
    not_present: 'mountOutcomes.notObserved',
    no_effective_payload: 'mountOutcomes.noPayload',
    incomplete: 'ui.partialMount',
  };
  const modules = data(s, 'modules', []);
  const rows = modules.map(module => {
    const runtime = module.runtime;
    const state = runtime?.error ? 'unknown' : runtime?.state || 'unknown';
    const observed = ['mounted', 'partial'].includes(state) ? modeLabel(runtime.backend)
      : state === 'unmounted' ? t('ui.none') : t('ui.unverified');
    const stateReason = runtime?.reason;
    const reason = module.skipMount ? 'ui.skipMount' : module.pending && state === 'unknown' ? 'ui.pendingActivation'
      : Object.hasOwn(reasons, stateReason) ? reasons[stateReason] : '';
    const summary = `${t('ui.configMode')}: ${modeLabel(module.mode)} · ${t('mountOutcomes.observed')}: ${observed}`;
    return `<article class="mount-outcome" data-key="${e(module.id)}" data-module="${e(module.id)}">${row({
      title: module.name, subtitle: summary, symbol: 'layers', action: 'module-detail',
      data: { 'data-id': module.id }, key: 'detail',
    })}<div class="mount-outcome-status" data-key="outcome-status">${moduleBadges(module)}${reason
      ? `<small>${e(t(reason))}</small>` : ''}</div></article>`;
  }).join('');
  return scope + (rows ? list(rows) : empty(t('ui.empty'), 'layers'));
}
function aboutPage(s) {
  const meta = data(s, 'meta');

  const ciChannel = 'tr1ckyscrappylab';
  const ciBuild = s.updateResults?.build;
  const telegram = [
    [t('info.ciBuilds'), ciChannel, 'download'],
    [t('info.discussionGroup'), 'tr1ckyscrappyworks', 'link'],
  ];
  return `<div class="module-intro" data-key="brand"><button type="button" class="update-banner" data-action="check-updates" ${s.checkingUpdates ? 'disabled' : ''}><img class="project-banner" src="./banner.jpg" alt="Kagami Mount Lab" width="1280" height="640"><span class="update-banner-footer" dir="ltr"><span class="update-banner-credit" aria-hidden="true">tr1ckyv2</span><span dir="auto" class="update-banner-label">${e(t(s.checkingUpdates ? 'updates.checking' : 'updates.check'))}</span></span></button>
    <div class="toolbar"><span>${e(s.pinnedVersion ? t('newUx.pinnedVersion', { version: s.pinnedVersion }) : t('newUx.pinHint'))}</span>${button('toggle-update-pin', t(s.pinnedVersion ? 'newUx.unpin' : 'newUx.pin'), { disabled: !s.pinnedVersion && !/^v?\d+\.\d+\.\d+$/.test(meta.version || '') }, 'text')}</div>
    <div role="status" class="update-results">${s.updateResults ? `
      <div class="build-pair">
        <span>${e(t('updates.installedBuild'))}<strong>${e(buildNumber)}</strong></span>
        <span>${e(t('updates.latestBuild'))}<strong>${s.updateResults.build.number ? '#' + s.updateResults.build.number : e(t('updates.unavailable'))}</strong></span>
      </div>
      <a data-action="open-about" href="${releaseLink}" target="_blank" rel="noopener noreferrer">${e(s.updateResults.release)}</a>
      <a data-action="open-telegram" data-telegram="${ciChannel}" href="https://t.me/${ciChannel}" target="_blank" rel="noopener noreferrer">${e(ciBuild.text || ciBuild)}</a>
      ${s.updateResults.releaseNotes ? `<details data-key="release-notes"><summary>${e(t('newUx.releaseNotes', { version: s.updateResults.releaseNotes.tag }))}</summary><p class="supporting">${e(t('newUx.releaseNotesScope'))}</p><pre dir="auto" class="offline-help-text">${e(s.updateResults.releaseNotes.text)}${s.updateResults.releaseNotes.truncated ? '\n…' : ''}</pre></details>` : ''}` : ''}</div><h2>Kagami Mount Lab</h2><p>${e(t('ui.aboutDescription'))}</p></div>${error(s, 'meta')}${info([[t('ui.version'), meta.version], [t('updates.buildNumber'), buildNumber], [t('ui.author'), meta.author || 'Anatdx & tr1ckyv2']])}
    ${section(t('newUx.offlineHelp'), list(row({ title: t('newUx.openProjectHelp'), action: 'open-project-help', symbol: 'file-text' })), { key: 'help-link' })}
    ${section('Telegram', list(telegram.map(([label, username, symbol]) =>
      `<a class="list-row telegram-link" data-action="open-telegram" data-telegram="${username}" href="https://t.me/${username}" target="_blank" rel="noopener noreferrer"><span class="row-symbol">${icon(symbol)}</span><span class="row-copy"><strong>${e(label)}</strong><small>@${username}</small></span>${icon('external-link')}</a>`).join('')), { key: 'telegram-links' })}
    ${section(t('info.links'), list(links.map(([label, url]) => `<a class="list-row" data-action="open-about" href="${url}" target="_blank" rel="noopener noreferrer"><span class="row-symbol">${icon('link')}</span><span class="row-copy"><strong>${e(label)}</strong></span>${icon('external-link')}</a>`).join('')), { key: 'project-links' })}
    ${section(t('info.acknowledgments'), `<p class="supporting"><strong>Fork maintainer:</strong> tr1ckyv2</p><p class="supporting"><strong>Original Kagami:</strong> Anatdx and upstream contributors</p><p class="supporting"><strong>WebUI lineage:</strong> KOWX712 · YukiZygisk</p><p class="supporting"><strong>Default wallpaper:</strong> Dusk Basin (original Kagami artwork)</p><p class="supporting">KernelSU · WebUI X · Kasumi · Magisk · KernelPatch · susfs4ksu · meta-hybrid_mount · meta-magic_mount</p><p class="supporting"><strong>Interface libraries:</strong> Material Web · Lucide</p>`, { key: 'credits' })}`;
}
function offlineComparison(s) {
  const controls = `<label class="text-field"><span>${e(t('offline.diff.paste'))}</span><textarea id="offline-compare-json" rows="4" maxlength="1000000" autocomplete="off" spellcheck="false"></textarea></label><input id="offline-compare-file" type="file" accept=".json,application/json" hidden>
    <div class="toolbar" style="flex-wrap:wrap">${button('offline-compare-import', t('offline.diff.compare'))}${button('offline-compare-file', t('offline.file'))}${button('offline-compare-clear', t('offline.clear'))}</div>`;
  const errors = s.offlineCompareError ? notice(t(s.offlineCompareError), '', 'danger') : '';
  const input = section(t('offline.diff.title'), `<p class="supporting">${e(t('offline.diff.description'))}</p>${controls}${errors}`, { key: 'offline-compare' });
  const diff = s.offlineComparison;
  if (!diff) return input;
  const kasumi = diff.mode === 'kasumi-summary';
  const warning = kasumi ? notice(t('ksReport.diffScope'))
    : diff.mode === 'partial' ? notice(t('offline.diff.partial'), '', 'danger')
      : diff.mode === 'counts' ? notice(t('offline.diff.countsOnly')) : '';
  const kasumiCounts = { operation_count: 'ksReport.operations', exact_conflicts: 'offline.count.conflicts',
    file_ancestor_conflicts: 'ksReport.fileDirectory', regressions: 'ksReport.regressions',
    candidate_found: 'offline.count.pass' };
  const statusLabels = { package: t('ksReport.package'), qemu: 'Stock ARM64 QEMU',
    package_sha256_check: 'ZIP SHA-256', vermagic_check: 'vermagic' };
  const verdict = value => value === 'passed' ? t('offline.count.pass') : value === 'failed' ? t('offline.count.fail')
    : value === 'unmeasured' ? t('offline.count.unmeasured') : value;
  const entries = Object.entries(diff.counts).map(([key, { before, after, delta }]) =>
    [t(kasumi ? kasumiCounts[key] : `offline.count.${key}`),
      `${before} → ${after}${delta === null ? '' : ` (${delta > 0 ? '+' : ''}${delta})`}`]);
  if (kasumi) entries.push(...Object.entries(diff.checks).map(([key, { before, after }]) =>
    [statusLabels[key], `${verdict(before)} → ${verdict(after)}`]));
  const totals = info(entries);
  const groups = diff.changes ? Object.entries(diff.changes) : [];
  const summary = groups.length ? info(groups.map(([key, entries]) => [t(`offline.diff.${key}`), entries.length])) : '';
  const hasChanges = groups.some(([, entries]) => entries.length);
  const detailButton = hasChanges ? button('offline-compare-toggle', t(s.offlineComparePaths ? 'offline.diff.hide' : 'offline.diff.show')) : '';
  const compact = modules => modules.slice(0, 12).join(', ') + (modules.length > 12 ? '…' : '');
  const details = s.offlineComparePaths && hasChanges ? `<p class="supporting">${e(t('offline.diff.previewLimit'))}</p>` +
    groups.filter(([, entries]) => entries.length).map(([key, entries]) =>
      `<h3>${e(t(`offline.diff.${key}`))}</h3>${list(entries.slice(0, 20).map(entry => row({
        title: entry.target, subtitle: entry.modules ? compact(entry.modules) : `${compact(entry.before)} → ${compact(entry.after)}`,
      })).join(''))}`).join('') : '';
  return input + section(t('offline.diff.result'), warning + totals + summary +
    `<div class="toolbar" style="flex-wrap:wrap">${button('offline-compare-copy', t('offline.diff.copy'))}${detailButton}</div>` + details,
    { key: 'offline-comparison-result' });
}

function rroReportSummary(report) {
  return section(t('rro.title'), `<p class="supporting">${e(t('rro.scope'))}</p>` + info([
    [t('rro.declaration'), t(`rro.${report.declaration}`)],
    [t('rro.observed'), t(`rro.${report.observed}`)],
    [t('rro.expected'), report.expected ? t(`rro.${report.expected}`) : null],
    [t('rro.comparison'), t(`rro.${report.comparison}`)],
  ]) + button('offline-copy', t('offline.copy')), { key: 'rro-report' });
}

function kasumiOfflineSummary(report) {
  const support = report.kind === 'kasumi-next-support-summary';
  const scope = `<p class="supporting">${e(t('ksReport.scope'))}</p>`;
  let fields;
  if (support) {
    const { package: pkg, stock_arm64_qemu: guest } = report;
    const checkLabels = { package_sha256_check: 'ZIP SHA-256', vermagic_check: 'vermagic', crc_integrity: 'CRC' };
    const verdictLabel = verdict => t(`offline.count.${verdict === 'passed' ? 'pass' : verdict === 'failed' ? 'fail' : 'unmeasured'}`);
    const checks = Object.entries(checkLabels).map(([key, label]) => [label, verdictLabel(pkg?.checks[key])]);
    fields = [
      [t('ksReport.package'), pkg?.status ?? null, true],
      ...(pkg?.kmi ? [[t('ui.detectedKmi'), pkg.kmi, true]] : []),
      ...(pkg?.counts ? [[t('offline.count.pass'), pkg.counts.candidate_found],
        [t('offline.count.fail'), Object.values(pkg.counts).reduce((sum, n) => sum + n, 0) - pkg.counts.candidate_found]] : []),
      ...(pkg?.attention || []).map(row => [row.kmi, row.status, true]),
      [t('ksReport.labelMatch'), verdictLabel(pkg?.checks.label_match)],
      ...checks,
      [t('ksReport.releaseSignature'), verdictLabel()],
      ['Stock ARM64 QEMU', guest ? t(`offline.count.${guest.status === 'passed' ? 'pass' : 'fail'}`) : null],
      [t('ksReport.deviceRuntime'), verdictLabel()],
    ];
  } else {
    const c = report.comparison;
    const delta = report.declaration_delta;
    fields = [
      [t('ksReport.operations'), report.operation_count],
      ...(delta ? [[t('ksReport.declarationDelta'), `+${delta.added} / −${delta.removed}`]] : []),
      [t('offline.count.conflicts'), report.exact_conflicts],
      [t('ksReport.fileDirectory'), report.file_ancestor_conflicts],
      ...(c ? [[t('offline.diff.added'), c.new], [t('offline.diff.resolved'), c.resolved],
        [t('offline.diff.changed'), c.changed]] : []),
      ...(report.regressions !== null ? [[t('ksReport.regressions'), report.regressions]] : []),
    ];
  }
  return section(t(support ? 'ksReport.support' : 'ksReport.plan'), scope + info(fields) +
    button('offline-copy', t('offline.copy')), { key: report.kind });
}

function offlineReport(s) {
  const report = s.offlineReport;
  const controls = `<label class="text-field"><span>${e(t('offline.paste'))}</span><textarea id="offline-json" rows="4" maxlength="1000000" autocomplete="off" spellcheck="false"></textarea></label><input id="offline-file" type="file" accept=".json,application/json" hidden>
    <div class="toolbar" style="flex-wrap:wrap">${button('offline-import', t('offline.preview'))}${button('offline-file', t('offline.file'))}${button('offline-clear', t('offline.clear'))}</div>`;
  const input = section(t('offline.title'), `<p class="supporting">${e(t('offline.description'))}</p>${controls}${s.offlineReportError ? notice(t('offline.invalid'), '', 'danger') : ''}`, { key: 'offline-report' });
  if (!report) return input;
  if (report.kind === 'kasumi-kmi-package-diff') {
    const fields = [...Object.entries(report.counts), ['Regressed targets', report.regressed_targets]];
    const rows = report.targets.map(entry => [entry.kernel_kmi,
      entry.difference + (entry.regressed ? ' · regressed' : '') + ': ' +
        entry.before.status + ' → ' + entry.after.status, true]);
    return input + section('Kasumi Next KMI package comparison',
      `<p class="supporting">${e(t('ksReport.scope'))}</p>` + info(fields) + info(rows) +
      button('offline-copy', t('offline.copy')), { key: 'kasumi-kmi-package-diff' });
  }
  if (report.kind === 'kagami-rro-preflight') return input + rroReportSummary(report);
  if (report.kind === 'kasumi-next-support-summary' || report.kind === 'kasumi-next-plan-summary') {
    return input + kasumiOfflineSummary(report) + offlineComparison(s);
  }
  const warnings = (report.complete === false ? notice(t('offline.incomplete'), '', 'danger') : '') +
    (report.details_truncated ? notice(t('offline.truncated')) : '');
  const hasConflicts = report.kind === 'kagami-module-inventory' && report.counts.conflicts > 0;
  const detail = hasConflicts ? (report.conflicts.length ? button('offline-toggle', t(s.offlineShowPaths ? 'offline.hidePaths' : 'offline.showPaths')) : `<p class="supporting">${e(t('offline.hiddenPaths'))}</p>`) : '';
  const rows = s.offlineShowPaths ? report.conflicts.slice(0, 50).map(entry =>
    row({ title: entry.target, subtitle: entry.modules.slice(0, 16).join(', ') + (entry.modules.length > 16 ? '…' : '') })).join('') : '';
  return input + section(t('offline.summary'), warnings +
    info([...Object.entries(report.counts).map(([name, value]) => [t(`offline.count.${name}`), value]), [t('offline.elapsed'), report.elapsed_ms]]) +
    `<div class="toolbar" style="flex-wrap:wrap">${button('offline-copy', t('offline.copy'))}${detail}</div>` +
    (rows ? `<p class="supporting">${e(t('offline.pathNotice'))}</p>${list(rows)}` : ''), { key: 'offline-summary' }) + offlineComparison(s);
}

const PAGES = { 'kernel-diagnostics': kernelDiagnosticPage, workspaces: workspacesPage, 'offline-report': offlineReport, status, modules, kasumi, features: featuresPage, hosts: hostsPage, settings: settingsPage, module: moduleDetail, lkm: lkmPage, hide: hidePage, rules: rulesPage, diagnostics, storage: storagePage, partitions: partitionsPage, logs: logsPage, conflicts: conflictsPage, 'mount-outcomes': mountOutcomesPage, about: aboutPage };
export function renderPage(s, islands = false) {
  return PAGES[s.route.view || s.route.tab](s, islands);
}
export function pageTitle(s) {
  if (s.route.view === 'module') return data(s, 'modules', []).find(module => module.id === s.route.id)?.name || t('ui.moduleInfo');
  return t(s.route.view ? VIEW_LABELS[s.route.view] : TABS.find(tab => tab.id === s.route.tab).label);
}
export function pageResources(route) {
  const byView = { 'kernel-diagnostics': ['system', 'lkm'], workspaces: ['workspaces', 'workspaceFixture'], 'offline-report': [], module: ['modules', 'system'], lkm: ['lkm'], hide: ['userRules', 'hideSuggestions', 'rules', 'system'], rules: ['rules'], diagnostics: ['system', 'meta', 'config'], storage: ['config', 'storage'], partitions: ['config', 'system'], logs: ['logs'], conflicts: ['conflicts', 'modules'], 'mount-outcomes': ['modules', 'lkm', 'system'], about: ['meta'] };
  return byView[route.view] || ({ status: ['meta', 'system', 'modules', 'storage', 'lkm', 'recovery'], modules: ['modules'], hosts: ['hosts', 'dns', 'config', 'system', 'lkm'], kasumi: ['config', 'system', 'lkm'], features: ['config', 'system', 'featureDiagnostics', 'evasion', 'policy'], settings: ['config', 'meta'] })[route.tab];
}
