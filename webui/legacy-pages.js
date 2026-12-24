// SPDX-License-Identifier: MIT
/*
 * Preact views for the remaining Kasumi Next surfaces and subpages.
 *
 * The model helpers live in pages.js so tests and the native surfaces share
 * one source of truth. Only the markup lives here, rendered by Preact.
 */
import { html, nothing } from './assets/preact.js';
import { t, getLanguage, modeLabel } from './ui.js';
import { moduleRole } from './module-views.js';
import { POLICY_OWNER_LABELS } from './policy.js';
import { lkmErrorText, FIELDS, VIEW_LABELS, configValue, configReady, isNativeModule, moduleBadgeView } from './pages.js';

const data = (s, name, fallback = {}) => s.resources[name].data ?? fallback;
const glyph = (name, extra = '', slot = nothing) => html`<svg class=${'icon' + (extra ? ' ' + extra : '')} viewBox="0 0 24 24"
  aria-hidden="true" slot=${slot}><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const section = (key, title, body, actions = nothing) => html`<section class="section" data-key=${key}><div class="section-heading"><h2>${title}</h2>${actions}</div>${body}</section>`;
const notice = (title, body = nothing, tone = '', action = nothing) => {
  const kind = tone === true ? 'danger' : tone;
  return html`<div class=${'notice' + (kind ? ' ' + kind : '')} role=${kind === 'danger' ? 'alert' : 'status'}>${glyph(kind === 'danger' ? 'circle-alert' : 'info')}<div><strong>${title}</strong>
    ${body == null ? nothing : html`<p>${body}</p>`}${action}</div></div>`;
};
const list = body => html`<div class="row-list">${body}</div>`;
const info = items => html`<dl class="info-list">${items.map(([label, value, code]) =>
  html`<div data-key=${label}><dt>${label}</dt><dd>${code ? html`<code dir="ltr">${value ?? '—'}</code>` : value ?? '—'}</dd></div>`)}</dl>`;
const badge = (label, tone = 'muted') => html`<span class=${'badge ' + tone}>${label}</span>`;
const empty = (label, symbol = 'boxes') => html`<div class="empty-state">${glyph(symbol)}<p>${label}</p></div>`;
const button = (action, label, attrs = {}, variant = 'tonal', symbol = '') => {
  const Tag = variant === 'filled' ? 'md-filled-button' : variant === 'text' ? 'md-text-button' : 'md-filled-tonal-button';
  return html`<${Tag} ...${attrs} data-action=${action}>${symbol ? glyph(symbol, '', 'icon') : nothing}${label}</${Tag}>`;
};
const iconButton = (action, symbol, label, attrs = {}) => html`<md-icon-button data-action=${action}
  aria-label=${label} title=${label} ...${attrs}>${glyph(symbol)}</md-icon-button>`;
const resourceState = (s, key) => {
  const r = s.resources[key];
  return r.error ? html`<div data-key=${'resource-' + key}>${notice(t('ui.readFailed'), r.error + (r.ready ? ' · ' + t('ui.stale') : ''), 'danger',
    html`<md-text-button data-action="retry-resource" data-resource=${key}>${t('ui.retry')}</md-text-button>`)}</div>`
    : !r.ready ? html`<div class="loading-state" data-key=${'resource-' + key} role="status">${glyph('loader-circle', 'spinning')} ${t('ui.loading')}</div>` : nothing;
};
const mutation = (s, key) => {
  const record = s.mutations[key];
  if (!record) return nothing;
  const pending = record.phase === 'saving';
  const failed = ['error', 'applyFailed', 'unconfirmed', 'unknown'].includes(record.phase);
  return html`<div class=${failed ? 'save-status error' : 'save-status'} data-key=${'save-' + key} role="status">${glyph(pending
    ? 'loader-circle' : failed ? 'circle-alert' : 'check', pending ? 'spinning' : '')}<span>${t(record.label)}
    ${record.error ? html`<small>${key === 'lkm:load' ? lkmErrorText(s, record.error) : record.error}</small>` : nothing}</span>${failed ? html`<md-text-button data-action="retry-mutation"
      data-key=${key}>${t('ui.retry')}</md-text-button>` : nothing}</div>`;
};
const disclose = (title, key, body, symbol = 'sliders-horizontal') => html`<details class="section disclosure compact-details" data-key=${key}><summary>
  <span class="disclosure-label">${glyph(symbol)}<span>${title}</span></span>${glyph('chevron-down')}</summary><div class="disclosure-body">${body}</div></details>`;
const actionRow = (action, title, symbol, { subtitle, disabled, key, view, pressed, trailing, id, field } = {}) => html`<button
  class="list-row" type="button" data-action=${action} data-key=${key ?? nothing} data-view=${view ?? nothing}
  data-id=${id ?? nothing} data-field=${field ?? nothing}
  aria-pressed=${pressed == null ? nothing : String(pressed)} disabled=${Boolean(disabled)}>
  ${symbol ? html`<span class="row-symbol">${glyph(symbol)}</span>` : nothing}<span class="row-copy"><strong>${title}</strong>
  ${subtitle ? html`<small>${subtitle}</small>` : nothing}</span>${trailing ?? glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`;
const viewRow = (view, title, subtitle, symbol) => actionRow('open-view', title || t(VIEW_LABELS[view]), symbol,
  { subtitle, view, key: 'link-' + view });

const featureAvailability = {
  enable_mount_hide: 'mount_hide', enable_maps_spoof: 'maps_spoof',
  enable_statfs_spoof: 'statfs_spoof', enable_selinux_fix: 'selinux_fix',
  enable_overlay_xattr_hide: 'overlay_xattr_hide', enable_kstat_spoof: 'kstat_spoof',
  enable_merge_dir: 'merge_dir', enable_managed_hide: 'managed_hide',
  enable_rule_bypass: 'rule_bypass', enable_safe_rule_retire: 'safe_rule_retire',
  enable_process_camo: 'process_camo', enable_property_spoof: 'property_spoof',
  enable_uname_spoof: 'uname_spoof', enable_cmdline_spoof: 'cmdline_spoof',
  enable_whiteout: 'whiteout', enable_statx_override: 'statx_override',
  enable_dpath_clean: 'dpath_clean', enable_quiesce: 'quiesce',
};
function featureAvailabilityLabel(s, key) {
  const name = featureAvailability[key];
  if (!name) return '';
  const system = s.resources.system;
  const names = system?.data?.features?.names;
  if (!system?.ready || system.error || system.data?.kasumiMismatch || !Array.isArray(names)) return t('ui.featureAvailabilityUnknown');
  return system.data?.kasumiAvailable === false || !names.includes(name) ? t('ui.featureUnavailableThisBoot') : '';
}
function setting(s, key) {
  const field = FIELDS[key];
  const disabled = !configReady(s) || s.mutations[`config:${key}`]?.phase === 'saving';
  const value = configValue(s, key);
  const summary = field.type === 'mode' ? modeLabel(value) : field.choices
    ? t(field.choices.find(([choice]) => choice === value)?.[1] ?? String(value ?? 'ui.unknown')) : String(value ?? '');
  const description = field.description ? t(field.description) : '';
  const availability = featureAvailabilityLabel(s, key);
  return html`<div class="setting-item" data-key=${'field-' + key}>${field.type === 'switch'
    ? html`<label class=${disabled ? 'setting-row disabled' : 'setting-row'}><span class="row-symbol">${glyph(field.icon)}</span><span
      class="row-copy"><strong id=${'label-' + key}>${t(field.title)}</strong>${description ? html`<small>${description}</small>` : nothing}${availability
      ? html`<span class="badges" id=${'availability-' + key}>${badge(availability, 'warning')}</span>` : nothing}</span><md-switch
      data-field=${key} aria-labelledby=${'label-' + key} aria-describedby=${availability ? 'availability-' + key : nothing}
      selected=${Boolean(value)} disabled=${Boolean(disabled)}></md-switch></label>`
    : actionRow('config-edit', t(field.title), field.icon, { subtitle: summary || t('ui.default'), key: 'field-' + key, field: key, disabled })}
    ${mutation(s, `config:${key}`)}</div>`;
}
const settings = (s, keys) => html`<div class="setting-list">${keys.map(key => setting(s, key))}</div>`;

function bypassSwitch(s, checked, field, attrs = {}, disabled = false, compact = false) {
  const system = s.resources.system;
  const supported = system.ready && !system.error && system.data.features?.names?.includes('rule_bypass');
  return html`<label class="setting-row"><span class="row-copy"><strong>${t('bypass.title')}</strong>${compact ? nothing
    : html`<small>${t(supported ? 'bypass.description' : 'bypass.unsupported')}</small>`}</span><md-switch data-field=${field}
    ...${attrs} aria-label=${t('bypass.title')} selected=${Boolean(checked)} disabled=${Boolean(disabled || (!supported && !checked))}></md-switch></label>`;
}
const moduleBadges = (module, readFailed = false) => {
  const b = moduleBadgeView(module, readFailed);
  return html`${b.pending ? badge(b.pending) : nothing}${b.framework ? badge(b.framework, b.frameworkTone) : nothing}<span
    data-key="runtime-status" data-runtime-state=${b.state}>${badge(b.label, b.tone)}</span>`;
};
const isXposedFramework = module => moduleRole(module) === 'ui.xposedFramework';
function nativeDiagnostics(module, readFailed) {
  if (!isNativeModule(module)) return nothing;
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
  return section('native-diagnostics', t(xposed ? 'ui.xposedCompatibility' : 'ui.nativeDiagnostics'),
    html`${info(fields)}<p class="supporting">${t('ui.nativeDiagnosticsScope')}</p>`);
}

export function legacyKasumiLinks(s) {
  const lkm = data(s, 'lkm');
  return disclose(t('ui.advancedOptions'), 'kasumi-links', list(
    html`${viewRow('lkm', '', lkm.builtin ? t('ui.builtin') : t('ui.external'), 'cpu')}${viewRow('hide', '', t('hideRules.subtitle'), 'eye-off')}${viewRow('rules', '', '', 'list')}${viewRow('diagnostics', '', t('kasumi.hooks.title'), 'terminal')}`), 'cpu');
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
  if (!resource.ready || resource.error) return null;
  return (resource.data?.features || []).map(item => {
    const status = item.status || 'unknown';
    const statusLabel = status === 'ok' ? 'Working' : status === 'disabled' ? 'Off' : status === 'unsupported' ? 'Unsupported' : 'Unverified';
    return html`<div class="list-row" data-key=${'feature-check-' + item.id}><span class="row-symbol">${glyph('activity')}</span><span
      class="row-copy"><strong>${FEATURE_NAMES[item.id] || item.id}</strong><small dir="auto">${item.evidence || ''}</small></span>${badge(statusLabel, FEATURE_STATUS_TONE[status] || 'warning')}</div>`;
  });
}
export function legacyFeatureEvidence(s) {
  const resource = s.resources.featureDiagnostics;
  const rows = featureDiagnosticRows(s);
  const diagnostic = resource?.loading ? html`<p role="status">${t('Checking features…')}</p>`
    : resource?.error ? resourceState(s, 'featureDiagnostics')
    : rows ? list(rows)
    : html`<p class="supporting">${t('Run feature diagnostics to check the current kernel state.')}</p>`;
  return html`<div class="toolbar">${button('features-diagnose', t('Run feature diagnostics'), { disabled: Boolean(resource?.loading) }, 'tonal', 'refresh-cw')}</div>${diagnostic}`;
}

function evasionRulesSection(s) {
  const resource = s.resources.evasion;
  const ready = resource.ready && !resource.error;
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('evasion:') && value.phase === 'saving');
  const disabled = !ready || !configReady(s) || busy;
  const profile = ready ? resource.data : { camo: [], property: [], whiteouts: [] };
  const group = (title, count, content, action, actionLabel, extra = nothing) => html`<h3 class="evasion-group-title">${title} (${count})</h3>
    ${content || html`<p class="supporting">${`No ${title.toLowerCase()} yet.`}</p>`}
    <div class="toolbar">${button(action, actionLabel, { disabled }, 'tonal', 'plus')}${extra}</div>`;
  const camoRows = profile.camo.map(rule => html`<div class="rule-row" data-key=${'evasion-camo-' + rule.uid + '-' + rule.origComm}>
      <div class="rule-content"><code dir="ltr">${rule.origComm}</code><span>${`Masked as ${rule.maskedComm} · UID ${rule.uid}`}</span></div>
      ${iconButton('evasion-camo-remove', 'trash-2', 'Remove', { 'data-uid': rule.uid, 'data-orig': rule.origComm, disabled, 'aria-label': `Remove camouflage rule for ${rule.origComm}` })}
    </div>`);
  const propertyRows = profile.property.map(rule => html`<div class="rule-row" data-key=${'evasion-property-' + rule.name}>
      <div class="rule-content"><code dir="ltr">${rule.name}</code><span>${`${rule.value || '(empty)'}${rule.flags === 2 ? ' · prefix match' : ''}`}</span></div>
      ${iconButton('evasion-property-remove', 'trash-2', 'Remove', { 'data-name': rule.name, disabled, 'aria-label': `Remove property rule ${rule.name}` })}
    </div>`);
  const whiteoutRows = profile.whiteouts.map(path => html`<div class="rule-row" data-key=${'evasion-whiteout-' + path}>
      <div class="rule-content"><code dir="ltr">${path}</code><span>Ignore module files at this path</span></div>
      ${iconButton('evasion-whiteout-remove', 'trash-2', 'Remove', { 'data-path': path, disabled, 'aria-label': `Remove whiteout ${path}` })}
    </div>`);
  const body = html`<p class="supporting">Rules are stored in <code dir="ltr">/data/adb/kagami_mount_lab/stealth.profile</code> and sent to the kernel as soon as you save. Adding a rule turns on its feature switch.</p>
    ${resourceState(s, 'evasion')}
    <div class="evasion-rule-group" data-key="evasion-camo-group">${group('Camouflage rules', profile.camo.length, camoRows, 'evasion-camo-add', 'Add camouflage rule')}</div>
    <div class="evasion-rule-group" data-key="evasion-property-group">${group('Property rules', profile.property.length, propertyRows, 'evasion-property-add', 'Add property rule', button('evasion-property-preset', 'Add standard build properties', { disabled }, 'text', 'sliders-horizontal'))}</div>
    <div class="evasion-rule-group" data-key="evasion-whiteout-group">${group('Whiteout rules', profile.whiteouts.length, whiteoutRows, 'evasion-whiteout-add', 'Add whiteout rule')}</div>
    ${Object.keys(s.mutations).filter(key => key.startsWith('evasion:')).map(key => mutation(s, key))}`;
  return section('evasion-rules', 'Evasion rules', body);
}

function policySection(s) {
  const config = data(s, 'config');
  const resource = s.resources.policy;
  const runtime = resource.ready && !resource.error ? resource.data : null;
  const editable = configReady(s) && !s.resources.config.error;
  const busy = Object.keys(s.mutations).some(key => key.startsWith('config:policy') && s.mutations[key].phase === 'saving');
  const disabled = !editable || busy;
  const policy = config.policy || {};
  const allow = Array.isArray(policy.allow_uids) ? policy.allow_uids : [];
  const deny = Array.isArray(policy.deny_uids) ? policy.deny_uids : [];
  const runtimeText = runtime ? `${runtime.effective_owner} · allow ${runtime.allow_count} · deny ${runtime.deny_count}`
    : resource.loading ? 'Loading…' : 'Unavailable';
  const rows = (kind, uids) => uids.length
    ? list(uids.map(uid => html`<div class="rule-row" data-key=${`policy-${kind}-${uid}`}><code class="rule-content" dir="ltr">${uid}</code>${iconButton('policy-uid-remove', 'trash-2', 'Remove', { 'data-kind': kind, 'data-uid': uid, disabled, 'aria-label': `Remove UID ${uid} from ${kind} list` })}</div>`))
    : html`<p class="supporting">${kind === 'allow' ? 'No concealed app UIDs.' : 'No excluded app UIDs.'}</p>`;
  const owner = policy.owner || 'auto';
  const ownerLabel = POLICY_OWNER_LABELS[owner] || owner;
  const listWarning = owner === 'kernelsu' && (allow.length || deny.length)
    ? notice('UID lists still apply to KernelSU policy', [
        allow.length ? `Allow list (${allow.length}): only its UIDs can be concealed.` : '',
        deny.length ? `Deny list (${deny.length}): its UIDs are always excluded.` : '',
      ].filter(Boolean).join(' '), 'warning') : nothing;
  const check = s.policyCheck;
  const checkLabels = { spoof: 'Concealed (SPOOF)', view: 'Visible (VIEW)', none: 'Not concealed (NONE)' };
  const liveLabel = check && check.provider_live
    ? `${check.effective_owner === 'apatch' ? 'APatch exclude' : 'KernelSU unmount'} live answer: ${check.provider_result === 1 ? 'yes' : 'no'}`
    : 'Live provider answer: not queried';
  const checkNotice = check ? notice(`UID ${check.uid} · ${checkLabels[check.scope] || check.scope}`,
    `${liveLabel} · effective owner: ${check.effective_owner} · allow list match: ${check.in_allow ? 'yes' : 'no'} · deny list match: ${check.in_deny ? 'yes' : 'no'} · module ${check.enabled ? 'enabled' : 'disabled'}`,
    check.scope === 'spoof' ? '' : 'warning') : nothing;
  const body = html`<p class="supporting">KernelSU and APatch are queried live per UID; their lists are not copied into these fields. Allow and deny UID lists still apply: a non-empty allow list limits concealment to its UIDs; deny UIDs always win. Manual mode conceals only allow-listed UIDs.</p>
    ${resourceState(s, 'policy')}
    ${listWarning}
    ${info([['Runtime policy', runtimeText], ['Configured owner', ownerLabel]])}
    ${actionRow('policy-owner', 'Policy owner', 'shield', { subtitle: ownerLabel, disabled, key: 'policy-owner' })}
    <div class="toolbar">${button('policy-check-uid', 'Check UID decision', { disabled: !runtime }, 'tonal', 'search')}</div>
    ${checkNotice}
    <h3 class="evasion-group-title">Concealed apps (allow list) (${allow.length})</h3>
    ${rows('allow', allow)}
    <div class="toolbar">${button('policy-add-allow', 'Add app to allow list', { disabled }, 'tonal', 'plus')}${button('policy-add-detectors', 'Add root detector apps', { disabled }, 'text', 'search')}</div>
    <h3 class="evasion-group-title">Excluded apps (deny list) (${deny.length})</h3>
    ${rows('deny', deny)}
    <div class="toolbar">${button('policy-add-deny', 'Add app to deny list', { disabled }, 'tonal', 'plus')}</div>
    ${Object.keys(s.mutations).filter(key => key.startsWith('config:policy')).map(key => mutation(s, key))}`;
  return section('kasumi-policy', 'App concealment policy', body);
}

export function legacyFeatureControls(s) {
  const system = data(s, 'system');
  return html`${section('feature-engine', t('ui.behavior'), settings(s, ['kasumi_enabled', 'enable_stealth']))}
    ${policySection(s)}
    ${section('feature-visibility', t('ui.protection'), settings(s, ['enable_mount_hide', 'enable_overlay_xattr_hide', 'enable_maps_spoof', 'enable_statfs_spoof', 'enable_selinux_fix']))}
    ${section('feature-rules', t('Rule engine'), settings(s, ['enable_kstat_spoof', 'enable_merge_dir', 'enable_managed_hide', 'enable_rule_bypass', 'enable_safe_rule_retire']))}
    ${section('feature-evasion', t('Evasion'), settings(s, ['enable_process_camo', 'enable_property_spoof', 'enable_uname_spoof', 'enable_cmdline_spoof', 'enable_whiteout', 'enable_statx_override', 'enable_dpath_clean']))}
    ${evasionRulesSection(s)}
    ${section('feature-lifecycle', t('Lifecycle'), settings(s, ['enable_quiesce']))}
    ${section('feature-list', t('ui.features'), html`<div class="chips">${(system.features?.names || []).map(name => badge(name))}${(system.features?.names || []).length ? nothing : t('ui.empty')}</div>`)}
    <details class="section disclosure" data-key="hooks"><summary>${t('kasumi.hooks.title')}${glyph('chevron-down')}</summary><pre class="terminal" dir="ltr">${system.hooks || t('ui.noHooks')}</pre></details>`;
}

export function renderLegacySurface(name, s) {
  if (name === 'kasumi-links') return legacyKasumiLinks(s);
  if (name === 'feature-evidence') return legacyFeatureEvidence(s);
  if (name === 'feature-controls') return legacyFeatureControls(s);
  return nothing;
}

export function moduleDetail(s) {
  const module = data(s, 'modules', []).find(item => item.id === s.route.id);
  if (!module) return html`${resourceState(s, 'modules')}${s.resources.modules.ready ? empty(t('ui.moduleMissing')) : nothing}`;
  const disabled = module.skipMount || Boolean(s.resources.modules.error) || Object.entries(s.mutations)
    .some(([key, value]) => key.startsWith(`module:${module.id}:`) && value.phase === 'saving');
  const runtime = module.runtime;
  const backend = s.resources.modules.error || runtime?.error ? t('ui.mountReadFailed') : runtime?.backend === 'none' ? t('ui.none') : modeLabel(runtime?.backend);
  const nativeRuntime = !s.resources.modules.error && !runtime?.error && runtime?.backend === 'native';
  const mountDetails = nativeRuntime ? [[t('ui.kagamiBackend'), t('ui.none')]] : [[t('ui.runtimeMode'), backend]];
  if (runtime?.error) mountDetails.push([t('ui.lastError'), runtime.error.message]);
  const nativeFramework = isXposedFramework(module) && isNativeModule(module);
  const readFailed = Boolean(s.resources.modules.error);
  return html`${resourceState(s, 'modules')}<div class="module-intro" data-key="module-intro"><span class="large-symbol">${glyph('layers')}</span><h2>${module.name}</h2><p>${module.description}</p><div class="badges">${badge(module.version || '—')}${moduleBadges(module, readFailed)}</div></div>
    ${nativeDiagnostics(module, readFailed)}
    ${nativeFramework ? nothing : section('module-mode', t('ui.mounting'), html`${list(actionRow('module-mode', t('ui.configMode'), 'git-branch', { subtitle: modeLabel(module.mode), key: 'config-mode', id: module.id, disabled }))}${mutation(s, `module:${module.id}:mode`)}${bypassSwitch(s, module.bypass, 'module_bypass', { 'data-id': module.id }, disabled || module.nativeOnly)}${mutation(s, `module:${module.id}:bypass`)}<p class="supporting">${t(module.skipMount ? 'ui.skipMountScope' : module.nativeOnly ? 'ui.nativeMountScope' : 'ui.mountBackendNextBoot')}</p>${info(mountDetails)}`)}
    ${nativeFramework ? nothing : section('module-rules', t('modules.rules'), html`${module.rules.length
      ? html`<div class="row-list">${module.rules.map(rule => html`<div class="rule-row" data-key=${rule.path}><button class="rule-content" data-action="rule-edit" data-id=${module.id} data-path=${rule.path} disabled=${Boolean(disabled || module.nativeOnly)}><code dir="ltr">${rule.path}</code><span>${modeLabel(rule.mode)}${module.bypass || rule.bypass ? ` · ${t('bypass.title')}` : ''}</span></button>${iconButton('rule-remove', 'trash-2', t('ui.remove'), { 'data-id': module.id, 'data-path': rule.path, disabled })}</div>`)}</div>`
      : empty(t('ui.empty'), 'list')}${Object.keys(s.mutations).filter(key => key.startsWith(`module:${module.id}:rule`)).map(key => mutation(s, key))}`,
      button('rule-add', t('modules.addRule'), { 'data-id': module.id, disabled: Boolean(disabled || module.nativeOnly) }, 'tonal', 'plus'))}
    ${section('local-module-help', t('newUx.offlineHelp'), html`<p class="supporting">${t('newUx.localHelpHint')}</p>${button('read-local-help', t('newUx.chooseHelp'), {}, 'text')}`)}
    ${section('module-info', t('ui.moduleInfo'), info([[t('ui.id'), module.id, true], [t('ui.author'), module.author || '—'], ...(moduleRole(module) ? [[t('ui.moduleRole'), t(moduleRole(module))]] : []), [t('modules.path'), module.path, true]]))}`;
}

export function lkmPage(s) {
  const lkm = data(s, 'lkm');
  const ready = s.resources.lkm.ready && !s.resources.lkm.error;
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('lkm:') && value.phase === 'saving');
  const controls = ready && !lkm.builtin && lkm.external_management !== false;
  return html`${resourceState(s, 'lkm')}${lkm.builtin ? notice(t('ui.builtin'), t('ui.builtinDesc')) : nothing}
    ${info([[t('ui.lkmManagement'), !ready ? t('ui.unknown') : lkm.builtin ? t('ui.builtin') : t(lkm.loaded ? 'kasumi.lkm.loaded' : 'kasumi.lkm.notLoaded')], [t('ui.detectedKmi'), lkm.detected_kmi || '—', true], [t('ui.asset'), lkm.asset || '—', true]])}
    ${controls ? html`<div class="actions" data-key="lkm-actions">${button(lkm.loaded ? 'lkm-unload' : 'lkm-load', t(lkm.loaded ? 'kasumi.lkm.unload' : 'kasumi.lkm.load'), { disabled: busy }, 'filled', 'power')}</div>${section('lkm-settings', t('ui.behavior'), html`<div class="setting-list"><label class="setting-row"><span class="row-symbol">${glyph('rotate-ccw')}</span><span class="row-copy"><strong id="label-autoload">${t('kasumi.lkm.autoload')}</strong><small>${t('ui.autoloadDesc')}</small></span><md-switch data-field="lkm_autoload" aria-labelledby="label-autoload" selected=${Boolean(lkm.autoload)} disabled=${Boolean(busy)}></md-switch></label>${actionRow('kmi-edit', t('kasumi.lkm.kmiOverride'), 'cpu', { subtitle: lkm.kmi_override || t('ui.default'), key: 'kmi-edit', disabled: busy })}</div>`)}` : nothing}
    ${['lkm:load', 'lkm:unload', 'lkm:autoload', 'lkm:kmi'].map(key => mutation(s, key))}
    ${ready && lkm.last_error ? notice(t('ui.lastError'), lkmErrorText(s, lkm.last_error), 'danger') : nothing}
    ${lkm.unload?.attempted ? section('unload-details', t('kasumi.lkm.unload'), info(Object.entries(lkm.unload).filter(([, value]) => typeof value !== 'object').map(([key, value]) => [key, String(value)]))) : nothing}`;
}

export function hidePage(s) {
  const saved = data(s, 'userRules', []).map(rule => typeof rule === 'string' ? { path: rule, bypass: false } : rule);
  const active = data(s, 'rules', []);
  const disabled = !s.resources.userRules.ready || Boolean(s.resources.userRules.error);
  const busy = Object.entries(s.mutations).some(([key, value]) => key.startsWith('hide:') && value.phase === 'saving');
  const suggestions = data(s, 'hideSuggestions', []);
  const pendingSuggestions = Array.isArray(suggestions) ? suggestions.filter(path => !saved.some(rule => rule.path === path)) : [];
  const suggestResource = s.resources.hideSuggestions;
  const suggestionContent = pendingSuggestions.length
    ? html`<div class="chips">${pendingSuggestions.map(path => html`<button class="chip" data-action="hide-add" data-path=${path} disabled=${Boolean(disabled || busy)}><code dir="ltr">${path}</code></button>`)}</div>`
    : html`<p class="supporting">${!suggestResource.ready && !suggestResource.error ? 'Scanning device paths…' : 'No new root trace files found.'}</p>`;
  return html`${resourceState(s, 'userRules')}${resourceState(s, 'rules')}${section('hide-paths', t('hideRules.userRules'), saved.length
    ? list(saved.map(({ path, bypass }) => html`<div class="rule-row" data-key=${path}><details class="disclosure hide-options"><summary><span
      class="hide-summary"><code dir="ltr">${path}</code><span class="badges">${bypass ? badge(t('bypass.global')) : nothing}${badge(t(!s.resources.rules.error && s.resources.rules.ready && active.some(rule => rule.path === path && rule.type === 'HIDE') ? 'ui.hideActive' : 'ui.hidePending'))}</span></span>${glyph('chevron-down')}</summary>${bypassSwitch(s, bypass, 'hide_bypass', { 'data-path': path }, disabled || busy, true)}</details>${iconButton('hide-remove', 'trash-2', t('ui.remove'), { 'data-path': path, disabled: disabled || busy })}</div>`))
    : s.resources.userRules.ready ? empty(t('hideRules.noUserRules'), 'eye-off') : nothing,
    button('hide-add', t('ui.add'), { disabled: disabled || busy }, 'tonal', 'plus'))}
    ${Object.keys(s.mutations).filter(key => key.startsWith('hide:')).map(key => mutation(s, key))}
    ${section('hide-suggestions', 'Root trace suggestions', html`<p class="supporting">Existing root trace files from the NoMount-Suite scan list. Only files found on this device are suggested.</p>${suggestResource.error ? resourceState(s, 'hideSuggestions') : suggestionContent}`,
      button('hide-rescan', 'Scan again', { disabled: Boolean(busy || suggestResource.loading) }, 'text', 'refresh-cw'))}
    ${section('quick-paths', t('ui.quickPaths'), html`<div class="chips">${['/dev/scene', '/dev/cpuset/scene-daemon', '/sdcard/Download/advanced', '/sdcard/MT2', '/data/adb/magisk'].map(path => html`<button class="chip" data-action="hide-add" data-path=${path} disabled=${Boolean(disabled || busy || saved.some(rule => rule.path === path))}><code dir="ltr">${path}</code></button>`)}</div>`)}`;
}

export function rulesPage(s) {
  const rules = data(s, 'rules', []);
  return html`${resourceState(s, 'rules')}${rules.length ? html`<div class="rule-details">${rules.map((rule, index) => html`<details class="disclosure" data-key=${`rule-${index}-${rule.path}`}><summary><span><code dir="ltr">${rule.path}</code><small>${rule.type} · ${t(rule.isUserDefined ? 'ui.userRule' : 'ui.moduleRule')}</small>${rule.bypass === true ? badge(t('bypass.global')) : nothing}</span>${glyph('chevron-down')}</summary>${info([[t('ui.type'), rule.type], [t('ui.target'), rule.target || '—', true], [t('ui.source'), rule.source || '—', true]])}</details>`)}</div>`
    : s.resources.rules.ready ? empty(t('ui.noActiveRules'), 'list') : nothing}`;
}

export function diagnosticsPage(s) {
  const system = data(s, 'system');
  return html`${resourceState(s, 'system')}${info([[t('ui.logPath'), data(s, 'meta').log_file || data(s, 'config').logfile || '—', true]])}${section('hooks', t('kasumi.hooks.title'), html`<pre class="terminal" dir="ltr">${system.hooks || t('ui.noHooks')}</pre>`)}`;
}

export const legacyViews = { module: moduleDetail, lkm: lkmPage, hide: hidePage, rules: rulesPage, diagnostics: diagnosticsPage };
