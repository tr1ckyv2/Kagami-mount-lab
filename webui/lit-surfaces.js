// SPDX-License-Identifier: MIT
import { guard, html, live, nothing, render, repeat } from './assets/material.js';
import { t, modeLabel, getLanguage, patchHtml } from './ui.js';
import { FIELDS, configReady, configValue, logResultView, moduleFilterLabel, hostsPageModel, statusPageModel, diagnosticHistoryRows, mountOutcomesModel, kasumiOfflineModel, kernelDiagnosticView, mountHealthView, kasumiOverview, legacyKasumiLinks, legacyFeatureEvidence, legacyFeatureControls } from './pages.js';
import { patchLogSearch } from './log-view.js';
import { projectLinks, releaseLink } from './about-links.js';
import { buildNumber } from './updates.js';
import { bootReport } from './boot-report.js';
import { gallery } from './background.js';
import { LANGUAGE_OPTIONS } from './i18n.js';
import { workspaceStateLabels } from './workspaces.js';

const glyph = (name, extra = '', slot = nothing) => html`<svg class=${'icon' + (extra ? ' ' + extra : '')} viewBox="0 0 24 24"
  aria-hidden="true" slot=${slot}><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const section = (key, title, body, actions = nothing) => html`<section class="section" data-key=${key}><div class="section-heading"><h2>${title}</h2>${actions}</div>${body}</section>`;
const notice = (title, body = nothing, danger = false, action = nothing) => html`<div class=${danger ? 'notice danger' : 'notice'}
  role=${danger ? 'alert' : 'status'}>${glyph(danger ? 'circle-alert' : 'info')}<div><strong>${title}</strong>
  ${body === nothing ? nothing : html`<p>${body}</p>`}${action}</div></div>`;
const list = body => html`<div class="row-list">${body}</div>`;
const info = items => html`<dl class="info-list">${items.map(([label, value, code]) =>
  html`<div data-key=${label}><dt>${label}</dt><dd>${code ? html`<code dir="ltr">${value ?? '—'}</code>` : value ?? '—'}</dd></div>`)}</dl>`;
const iconButton = (action, name, label, disabled = false, value = nothing) => html`<md-icon-button data-action=${action}
  aria-label=${label} title=${label} ?disabled=${disabled} data-name=${value}>${glyph(name)}</md-icon-button>`;
const textButton = (action, label, disabled = false) => html`<md-text-button data-action=${action} ?disabled=${disabled}>${label}</md-text-button>`;
const resourceState = (s, key) => {
  const r = s.resources[key];
  return r.error ? html`<div data-key=${'resource-' + key}>${notice(t('ui.readFailed'),
    r.error + (r.ready ? ' · ' + t('ui.stale') : ''), true,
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
    ${record.error ? html`<small>${record.error}</small>` : nothing}</span>${failed ? html`<md-text-button data-action="retry-mutation"
      data-key=${key}>${t('ui.retry')}</md-text-button>` : nothing}</div>`;
};
const inputLabel = (symbol, body) => html`<span class="row-symbol">${glyph(symbol)}</span><span class="row-copy">${body}</span>`;

export function radioFields(options, selected, name = 'value') {
  return html`<div class="radio-list">${options.map(option => html`<label class="radio-option"><span class="row-copy">
    <strong>${option.label}</strong>${option.description ? html`<small>${option.description}</small>` : nothing}</span>
    <input type="radio" name=${name} value=${String(option.value)} .checked=${String(option.value) === String(selected)}
      ?disabled=${Boolean(option.disabled)}></label>`)}</div>`;
}
export function textInput(label, value, { name = 'value', type = 'text', hint = '', required = true, placeholder = '' } = {}) {
  return html`<label class="text-field"><span>${label}</span><input name=${name} type=${type} .value=${String(value ?? '')}
    ?required=${required} placeholder=${placeholder} autocomplete="off" spellcheck="false" dir="auto">
    ${hint ? html`<small>${hint}</small>` : nothing}</label>`;
}
export function litDialog(template) {
  return container => {
    // A new dialog owns a new draft, never the input nodes of the previous dialog.
    container.replaceChildren();
    const surface = container.ownerDocument.createElement('div');
    surface.style.display = 'contents';
    container.appendChild(surface);
    render(template, surface);
    return null;
  };
}

function storage(s) {
  return html`${resourceState(s, 'config')}${notice(t('ui.nextBoot'))}
    ${section('filesystems', t('config.fsType'), ordinarySettings(s, ['fs_type', 'overlay_writable']))}
    ${section('paths', t('ui.storage'), ordinarySettings(s,
      ['moduledir', 'work_dir', 'mirror_dir', 'mirror_img', 'mirror_img_size_mb', 'mountsource']))}`;
}
function partitions(s) {
  const names = s.resources.config.data?.partitions || [];
  const disabled = !configReady(s) || s.mutations['config:partitions']?.phase === 'saving';
  return html`${resourceState(s, 'config')}${notice(t('ui.nextBoot'))}<div class="actions">
    <md-filled-button data-action="partition-add" ?disabled=${disabled}>${glyph('plus', '', 'icon')}${t('ui.add')}</md-filled-button>
    <md-filled-tonal-button data-action="partition-scan" ?disabled=${disabled}>${glyph('search', '', 'icon')}${t('config.scanPartitions')}</md-filled-tonal-button></div>
    ${names.length ? list(repeat(names, name => name, name => html`<div class="rule-row" data-key=${name}>
      <code class="rule-content" dir="ltr">${name}</code>${iconButton('partition-remove', 'trash-2', t('ui.remove'), disabled, name)}</div>`))
      : html`<div class="empty-state">${glyph('boxes')}<p>${t('ui.empty')}</p></div>`}${mutation(s, 'config:partitions')}`;
}
export function renderModulesLayout(element, s) {
  const label = t('modules.search');
  const view = (id, title) => html`<md-text-button data-action="open-view" data-view=${id}>${title}</md-text-button>`;
  const action = (id, title, subtitle, icon) => html`<button class="list-row" type="button" data-key=${id} data-action=${id}>
    ${inputLabel(icon, html`<strong>${title}</strong><small>${subtitle}</small>`)}${glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`;
  render(html`<div class="toolbar" data-key="module-toolbar"><label class="search-field" data-key="search-module-search">
    ${glyph('search')}<input type="search" data-field="module-search" .value=${live(s.moduleSearch)}
    placeholder=${label} aria-label=${label} autocomplete="off" spellcheck="false"></label>
    ${iconButton('module-filter', 'filter', t('ui.filter'))}${iconButton('module-views', 'save', t('newUx.views'))}</div>
    <div class="list-heading" data-key="module-heading"><span>${moduleFilterLabel(s.moduleFilter)}</span><span class="module-list-actions">
      ${view('mount-outcomes', t('mountOutcomes.title'))}${view('conflicts', t('modules.checkConflicts'))}</span></div>
    ${resourceState(s, 'modules')}<div id="module-results" data-key="module-results"></div>
    <details class="section disclosure compact-details" data-key="apk-management"><summary>
      <span class="disclosure-label">${glyph('layers')}<span>${t('ui.apkManagement')}</span></span>${glyph('chevron-down')}</summary>
      <div class="disclosure-body">${list([action('apk-stage', 'Mount as system app', 'Choose an APK from Downloads', 'download'),
        action('apk-remove', 'Remove mounted APK', 'Applies after reboot', 'trash-2')])}</div></details>`, element);
}
function logs(s) {
  return html`<div class="segmented" data-key="log-type" role="group" aria-label=${t('nav.logs')}>${['system', 'kernel'].map(type =>
    html`<button data-action="log-type" data-type=${type} aria-pressed=${String(type === s.logType)}>${t('logs.' + type + 'Log')}</button>`)}</div>
    <div class="toolbar" data-key="log-toolbar"><label class="search-field" data-key="search-log-search">${glyph('search')}<input
      type="search" data-field="log-search" .value=${live(s.logSearch)} placeholder=${t('ui.searchLogs')} aria-label=${t('ui.searchLogs')}
      autocomplete="off" spellcheck="false"></label>
      ${iconButton('copy-logs', 'copy', t('ui.copy'), !s.resources.logs.ready || Boolean(s.resources.logs.error))}
      ${s.logType === 'system' ? iconButton('clear-logs', 'trash-2', t('logs.clear'), s.mutations['logs:clear']?.phase === 'saving') : nothing}</div>
    ${resourceState(s, 'logs')}${mutation(s, 'logs:clear')}<div id="log-results" data-key="log-results"></div>`;
}
function about(s) {
  const meta = s.resources.meta.data || {};
  const result = s.updateResults;
  const ciChannel = 'tr1ckyscrappylab';
  const telegram = [[t('info.ciBuilds'), ciChannel, 'download'], [t('info.discussionGroup'), 'tr1ckyscrappyworks', 'link']];
  return html`<div class="module-intro" data-key="brand"><button type="button" class="update-banner" data-action="check-updates" ?disabled=${s.checkingUpdates}>
    <img class="project-banner" src="./banner.jpg" alt="Kagami Mount Lab" width="1280" height="640"><span class="update-banner-footer" dir="ltr">
    <span class="update-banner-credit" aria-hidden="true">tr1ckyv2</span><span dir="auto" class="update-banner-label">${t(s.checkingUpdates
    ? 'updates.checking' : 'updates.check')}</span></span></button>
    <div class="toolbar"><span>${s.pinnedVersion ? t('newUx.pinnedVersion', { version: s.pinnedVersion }) : t('newUx.pinHint')}</span>
    ${textButton('toggle-update-pin', t(s.pinnedVersion ? 'newUx.unpin' : 'newUx.pin'), !s.pinnedVersion && !/^v?\d+\.\d+\.\d+$/.test(meta.version || ''))}</div>
    <div role="status" class="update-results">${result ? html`<div class="build-pair"><span>${t('updates.installedBuild')}<strong>${buildNumber}</strong></span>
      <span>${t('updates.latestBuild')}<strong>${result.build.number ? '#' + result.build.number : t('updates.unavailable')}</strong></span></div>
      <a data-action="open-about" href=${releaseLink} target="_blank" rel="noopener noreferrer">${result.release}</a>
      <a data-action="open-telegram" data-telegram=${ciChannel} href=${'https://t.me/' + ciChannel} target="_blank" rel="noopener noreferrer">${result.build.text || result.build}</a>
      ${result.releaseNotes ? html`<details data-key="release-notes"><summary>${t('newUx.releaseNotes', { version: result.releaseNotes.tag })}</summary>
        <p class="supporting">${t('newUx.releaseNotesScope')}</p><pre dir="auto" class="offline-help-text">${result.releaseNotes.text + (result.releaseNotes.truncated ? '\n…' : '')}</pre></details>` : nothing}` : nothing}</div>
    <h2>Kagami Mount Lab</h2><p>${t('ui.aboutDescription')}</p></div>${resourceState(s, 'meta')}${info([[t('ui.version'), meta.version],
      [t('updates.buildNumber'), buildNumber], [t('ui.author'), meta.author || 'Anatdx & tr1ckyv2']])}
    ${section('help-link', t('newUx.offlineHelp'), list(html`<button type="button" class="list-row" data-action="open-project-help">
      ${inputLabel('file-text', html`<strong>${t('newUx.openProjectHelp')}</strong>`)}${glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`))}
    ${section('telegram-links', 'Telegram', list(telegram.map(([label, username, name]) => html`<a class="list-row telegram-link"
      data-action="open-telegram" data-telegram=${username} href=${'https://t.me/' + username} target="_blank" rel="noopener noreferrer">
      ${inputLabel(name, html`<strong>${label}</strong><small>@${username}</small>`)}${glyph('external-link')}</a>`)))}
    ${section('project-links', t('info.links'), list(projectLinks.map(([label, url]) => html`<a class="list-row" data-action="open-about"
      href=${url} target="_blank" rel="noopener noreferrer">${inputLabel('link', html`<strong>${label}</strong>`)}${glyph('external-link')}</a>`)))}
    ${section('credits', t('info.acknowledgments'), html`<p class="supporting"><strong>Fork maintainer:</strong> tr1ckyv2</p>
      <p class="supporting"><strong>Original Kagami:</strong> Anatdx and upstream contributors</p><p class="supporting"><strong>WebUI lineage:</strong> KOWX712 · YukiZygisk</p>
      <p class="supporting"><strong>Default wallpaper:</strong> Dusk Basin (original Kagami artwork)</p>
      <p class="supporting">KernelSU · WebUI X · Kasumi · Magisk · KernelPatch · susfs4ksu · meta-hybrid_mount · meta-magic_mount</p>
      <p class="supporting"><strong>Interface libraries:</strong> Material Web · Lucide</p>`)}`;
}
const support = value => html`<p class="supporting">${value}</p>`;
const empty = (label, symbol) => html`<div class="empty-state">${glyph(symbol)}<p>${label}</p></div>`;
const badge = (label, tone = 'muted') => html`<span class=${'badge ' + tone}>${label}</span>`;
const reportRow = (title, subtitle) => html`<div class="list-row"><span class="row-copy"><strong>${title}</strong>
  ${subtitle ? html`<small>${subtitle}</small>` : nothing}</span></div>`;
const reportToolbar = (...buttons) => html`<div class="toolbar" style="flex-wrap:wrap">${buttons}</div>`;

function conflictRow(item, modules, symbol, key) {
  return html`<div class="list-row conflict-target" data-key=${key}><span class="row-symbol">${glyph(symbol)}</span>
    <span class="row-copy"><strong dir="ltr">${item.file}</strong><span class="conflict-owners">${repeat(item.modules, id => id, id =>
      modules.has(id) ? html`<button type="button" class="conflict-owner-link" data-action="module-detail" data-id=${id}
        aria-label=${t('ui.moduleInfo') + ': ' + id} dir="ltr">${id}</button>` : html`<small dir="ltr">${id}</small>`)}</span></span></div>`;
}
function conflicts(s) {
  const resource = s.resources.conflicts;
  const scope = support(t('conflictPreview.scope'));
  if (resource.loading || resource.error || !resource.ready) {
    const current = resource.loading ? { ready: false } : { ...resource, ready: false };
    return html`${scope}${resourceState({ resources: { conflicts: current } }, 'conflicts')}`;
  }
  const results = resource.data ?? [];
  const modules = new Set(s.resources.modules.error ? [] : (s.resources.modules.data ?? []).map(module => module.id));
  return html`${scope}${results.length ? list(repeat(results, item => (item.descendants ? 'group:' : 'exact:') + item.file, item =>
    !item.descendants ? conflictRow(item, modules, 'circle-alert', 'exact:' + item.file)
      : section('group:' + item.file, t('conflictPreview.fileAncestor'), list(html`
        ${conflictRow(item, modules, 'circle-alert', 'ancestor:' + item.file)}
        ${repeat(item.descendants, child => child.file, child => conflictRow(child, modules, 'file-text', 'descendant:' + child.file))}`))))
    : empty(t('modules.noConflicts'), 'shield-check')}`;
}
function mountOutcomes(s) {
  const { scope, availability, link, fields, rows } = mountOutcomesModel(s);
  const locale = getLanguage();
  return html`${support(scope)}<div class="mount-outcome-kasumi" data-key="mount-outcome-kasumi"
    data-lkm-status=${availability} data-engine-link=${link}>${info(fields)}</div>
    ${rows === null ? resourceState({ resources: { modules: { ...s.resources.modules, ready: false } } }, 'modules')
      : rows.length ? list(repeat(rows, row => row.module.id, ({ module, summary, reason, badges: b }) =>
        guard([locale, module.id, module.name, summary, reason, b.pending, b.framework, b.frameworkTone, b.state, b.label, b.tone],
          () => html`<article class="mount-outcome" data-key=${module.id} data-module=${module.id}>
          ${actionRow('module-detail', module.name, 'layers', { subtitle: summary, key: 'detail', id: module.id })}
          <div class="mount-outcome-status" data-key="outcome-status">${b.pending ? badge(b.pending) : nothing}
            ${b.framework ? badge(b.framework, b.frameworkTone) : nothing}
            <span data-key="runtime-status" data-runtime-state=${b.state}>${badge(b.label, b.tone)}</span>
            ${reason ? html`<small>${t(reason)}</small>` : nothing}</div></article>`))) : empty(t('ui.empty'), 'layers')}`;
}

function reportInputs(compare) {
  const prefix = compare ? 'offline-compare' : 'offline';
  // These inputs are intentionally uncontrolled: pending text and file selection
  // belong to the user and must not be reset by refreshing the result.
  return html`<label class="text-field"><span>${t(compare ? 'offline.diff.paste' : 'offline.paste')}</span>
    <textarea id=${prefix + '-json'} rows="4" maxlength="1000000" autocomplete="off" spellcheck="false"></textarea></label>
    <input id=${prefix + '-file'} type="file" accept=".json,application/json" hidden>
    ${reportToolbar(tonalButton(prefix + '-import', t(compare ? 'offline.diff.compare' : 'offline.preview')),
      tonalButton(prefix + '-file', t('offline.file')), tonalButton(prefix + '-clear', t('offline.clear')))}`;
}
function offlineComparison(s) {
  const input = section('offline-compare', t('offline.diff.title'), html`${support(t('offline.diff.description'))}
    ${reportInputs(true)}${s.offlineCompareError ? notice(t(s.offlineCompareError), nothing, true) : nothing}`);
  return html`${input}${guard([getLanguage(), s.offlineComparison, s.offlineComparePaths], () => offlineComparisonResult(s))}`;
}
function offlineComparisonResult(s) {
  const diff = s.offlineComparison;
  if (!diff) return nothing;
  const kasumi = diff.mode === 'kasumi-summary';
  const warning = kasumi ? notice(t('ksReport.diffScope')) : diff.mode === 'partial' ? notice(t('offline.diff.partial'), nothing, true)
    : diff.mode === 'counts' ? notice(t('offline.diff.countsOnly')) : nothing;
  const kasumiCounts = { operation_count: 'ksReport.operations', exact_conflicts: 'offline.count.conflicts',
    file_ancestor_conflicts: 'ksReport.fileDirectory', regressions: 'ksReport.regressions', candidate_found: 'offline.count.pass' };
  const statuses = { package: t('ksReport.package'), qemu: 'Stock ARM64 QEMU',
    package_sha256_check: 'ZIP SHA-256', vermagic_check: 'vermagic' };
  const verdict = value => value === 'passed' ? t('offline.count.pass') : value === 'failed' ? t('offline.count.fail')
    : value === 'unmeasured' ? t('offline.count.unmeasured') : value;
  const totals = Object.entries(diff.counts).map(([key, { before, after, delta }]) =>
    [t(kasumi ? kasumiCounts[key] : 'offline.count.' + key), `${before} → ${after}${delta === null ? '' : ` (${delta > 0 ? '+' : ''}${delta})`}`]);
  if (kasumi) totals.push(...Object.entries(diff.checks).map(([key, { before, after }]) =>
    [statuses[key], verdict(before) + ' → ' + verdict(after)]));
  const groups = Object.entries(diff.changes ?? {});
  const hasChanges = groups.some(([, rows]) => rows.length);
  const compact = modules => modules.slice(0, 12).join(', ') + (modules.length > 12 ? '…' : '');
  return html`${section('offline-comparison-result', t('offline.diff.result'), html`${warning}${info(totals)}
    ${groups.length ? info(groups.map(([key, rows]) => [t('offline.diff.' + key), rows.length])) : nothing}
    ${reportToolbar(tonalButton('offline-compare-copy', t('offline.diff.copy')), hasChanges
      ? tonalButton('offline-compare-toggle', t(s.offlineComparePaths ? 'offline.diff.hide' : 'offline.diff.show')) : nothing)}
    ${s.offlineComparePaths && hasChanges ? html`${support(t('offline.diff.previewLimit'))}
      ${groups.filter(([, rows]) => rows.length).map(([key, rows]) => html`<h3>${t('offline.diff.' + key)}</h3>
        ${list(repeat(rows.slice(0, 20), entry => entry.target, entry =>
          reportRow(entry.target, entry.modules ? compact(entry.modules) : compact(entry.before) + ' → ' + compact(entry.after))))}`)}` : nothing}`)}`;
}
function offlineReport(s) {
  const input = section('offline-report', t('offline.title'), html`${support(t('offline.description'))}${reportInputs(false)}
    ${s.offlineReportError ? notice(t('offline.invalid'), nothing, true) : nothing}`);
  return html`${input}${offlineReportResult(s)}`;
}
function offlineReportResult(s) {
  const report = s.offlineReport;
  if (!report) return nothing;
  const copy = tonalButton('offline-copy', t('offline.copy'));
  if (report.kind === 'kasumi-kmi-package-diff') {
    const rows = report.targets.map(entry => [entry.kernel_kmi, entry.difference + (entry.regressed ? ' · regressed' : '')
      + ': ' + entry.before.status + ' → ' + entry.after.status, true]);
    return html`${section(report.kind, 'Kasumi Next KMI package comparison', html`${support(t('ksReport.scope'))}
      ${info([...Object.entries(report.counts), ['Regressed targets', report.regressed_targets]])}${info(rows)}${copy}`)}`;
  }
  if (report.kind === 'kagami-rro-preflight') {
    return html`${section('rro-report', t('rro.title'), html`${support(t('rro.scope'))}${info([
      [t('rro.declaration'), t('rro.' + report.declaration)], [t('rro.observed'), t('rro.' + report.observed)],
      [t('rro.expected'), report.expected ? t('rro.' + report.expected) : null],
      [t('rro.comparison'), t('rro.' + report.comparison)],
    ])}${copy}`)}`;
  }
  if (report.kind === 'kasumi-next-support-summary' || report.kind === 'kasumi-next-plan-summary') {
    const { title, fields } = kasumiOfflineModel(report);
    return html`${section(report.kind, title, html`${support(t('ksReport.scope'))}${info(fields)}${copy}`)}
      ${offlineComparison(s)}`;
  }
  const hasConflicts = report.kind === 'kagami-module-inventory' && report.counts.conflicts > 0;
  const rows = s.offlineShowPaths ? report.conflicts.slice(0, 50) : [];
  return html`${section('offline-summary', t('offline.summary'), html`
    ${report.complete === false ? notice(t('offline.incomplete'), nothing, true) : nothing}
    ${report.details_truncated ? notice(t('offline.truncated')) : nothing}
    ${guard([getLanguage(), report], () => info([...Object.entries(report.counts).map(([name, value]) => [t('offline.count.' + name), value]), [t('offline.elapsed'), report.elapsed_ms]]))}
    ${reportToolbar(copy, !hasConflicts ? nothing : report.conflicts.length
      ? tonalButton('offline-toggle', t(s.offlineShowPaths ? 'offline.hidePaths' : 'offline.showPaths')) : support(t('offline.hiddenPaths')))}
    ${rows.length ? html`${support(t('offline.pathNotice'))}${list(repeat(rows, entry => entry.target, entry =>
      reportRow(entry.target, entry.modules.slice(0, 16).join(', ') + (entry.modules.length > 16 ? '…' : ''))))}` : nothing}`)}
    ${offlineComparison(s)}`;
}

function mountHealthLit(s) {
  // Route changes and completed requests replace the whole check snapshot.
  return guard([getLanguage(), Boolean(s.preview), s.mountHealthCheck], () => {
    const { check, details, fields, description } = mountHealthView(s);
    const pending = Boolean(check?.pending);
    return html`<div class="mount-health-panel" data-key="mount-health-panel">${support(t('mountHealth.scope'))}
      <md-filled-tonal-button data-action="check-mount-health" aria-busy=${String(pending)}
        ?disabled=${s.preview || pending}>${t('mountHealth.check')}</md-filled-tonal-button>
      ${pending ? html`<p role="status">${t('ui.loading')}</p>` : nothing}
      ${details ? html`<div role="status" data-key="mount-health-result">${support(description)}${info(fields)}</div>` : nothing}</div>`;
  });
}
function kernelDiagnosticsPage(s) {
  const { sections, history, loading, canExport } = kernelDiagnosticView(s);
  return html`${sections.slice(0, -1).map(([key, title, fields]) => section(key, title, info(fields)))}
    ${section('kernel-mount-health', t('mountHealth.check'), mountHealthLit(s))}
    ${section('kernel-diagnostic-actions', t('ui.diagnostics'), html`${info(sections.at(-1)[2])}
      ${history.length ? html`<h3>${t('kernelDiag.history')}</h3>${info(history)}` : nothing}
      <div class="toolbar kernel-diagnostic-actions">${tonalButton('refresh', t('ui.refresh'), loading)}
        ${tonalButton('copy-kernel-summary', t('kernelDiag.copy'))}
        ${tonalButton('export-diagnostics', t('kernelDiag.export'), !canExport)}</div>`)}`;
}

const views = { storage, partitions, logs, about, workspaces, conflicts,
  'mount-outcomes': mountOutcomes, 'offline-report': offlineReport, 'kernel-diagnostics': kernelDiagnosticsPage };
export function hasNativeSubpage(view) { return Object.hasOwn(views, view); }
export function renderNativeError(element) {
  render(notice(t('ui.readFailed'), nothing, true, textButton('retry-render', t('ui.retry'))), element);
}
export function renderNativeSubpage(element, state) {
  const view = state.route.view;
  if (!hasNativeSubpage(view)) return false;
  render(views[view](state), element);
  if (view === 'logs') patchLogSearch(element.querySelector('#log-results'), logResultView(state));
  return true;
}

function hostFeedCards(resource) {
  const feeds = resource.data?.feeds || [];
  const unique = new Set(feeds.map(feed => feed.url)).size === feeds.length;
  return repeat(feeds, (feed, index) => unique ? feed.url : index, ({ url, stamp, checked, succeeded, outcome, reason }) =>
    guard([getLanguage(), url, stamp, checked, succeeded, outcome, reason, resource.ready, Boolean(resource.error)], () => {
    const date = value => new Date(value * 1000).toLocaleString();
    const downloaded = stamp ? date(stamp) : t('hosts.never');
    const resultKey = { updated: 'hosts.feedUpdated', unchanged: 'hosts.feedUnchanged',
      failed: stamp ? 'hosts.feedFailedCached' : 'hosts.feedFailedEmpty' }[outcome];
    const headline = [resultKey && t(resultKey), reason && t('hosts.feedReason.' + reason), downloaded].filter(Boolean).join(' · ');
    let source = url;
    try { source = new URL(url).hostname || url; } catch { /* Keep the original source label. */ }
    return html`<details class="disclosure hosts-feed" data-key=${url}><summary><span class="row-copy"><strong
      dir="auto">${source}</strong><small>${headline}</small></span>${glyph('chevron-down')}</summary>
      ${info([[t('hosts.sources'), html`<code dir="ltr">${url}</code>`],
        ...(checked ? [[t('hostsOrigin.checked'), date(checked)]] : []),
        ...(succeeded ? [[t('hostsOrigin.succeeded'), date(succeeded)]] : [])])}
      ${outcome === 'failed' && reason && resource.ready && !resource.error ? html`<md-filled-tonal-button data-action="hosts-retry-source"
        data-url=${url} aria-label=${t('hosts.retrySource') + ': ' + url}>${t('hosts.retrySource')}</md-filled-tonal-button>` : nothing}</details>`;
  }));
}

const disclose = (key, title, icon, body) => html`<details class="section disclosure compact-details" data-key=${key}>
  <summary><span class="disclosure-label">${glyph(icon)}<span>${title}</span></span>${glyph('chevron-down')}</summary><div class="disclosure-body">${body}</div></details>`;
const pill = (label, tone = 'muted') => html`<span class=${'badge ' + tone}>${label}</span>`;
const actionRow = (action, title, icon, { subtitle, disabled, key, view, mode, pressed, trailing, id, busy } = {}) => html`
  <button class="list-row" type="button" data-action=${action} data-key=${key ?? nothing} data-view=${view ?? nothing}
    data-mode=${mode ?? nothing} data-id=${id ?? nothing} aria-pressed=${pressed == null ? nothing : String(pressed)}
    aria-busy=${busy ? 'true' : nothing} ?disabled=${Boolean(disabled)}>
    ${icon ? html`<span class="row-symbol">${glyph(icon)}</span>` : nothing}<span class="row-copy"><strong>${title}</strong>
    ${subtitle ? html`<small>${subtitle}</small>` : nothing}</span>
    ${trailing ?? glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`;
const tonalButton = (action, title, disabled = false, operation = nothing) => html`<md-filled-tonal-button
  data-action=${action} data-operation=${operation} ?disabled=${disabled}>${title}</md-filled-tonal-button>`;
const runtime = (key, icon, title, detail, tone = '', updated = '') => html`<div class=${'runtime-overview ' + tone}
  data-key=${key}><span class="runtime-symbol">${glyph(icon)}</span><div><h2>${title}</h2><p>${detail}</p>
  ${updated ? html`<small>${updated}</small>` : nothing}</div></div>`;

// A closed section does not need its Material controls or feed cards on
// first paint. Keep its nodes after the first open to retain nested details
// and focus across ordinary status refreshes. Each route root gets its own set.
const openedDetails = new WeakMap();
function detailsOpened(root) {
  const opened = openedDetails.get(root) ?? new Set();
  openedDetails.set(root, opened);
  return opened;
}
function openDetails(root, state, opened, key, tab, surface) {
  return event => {
    if (!event.currentTarget.open || opened.has(key) || !root.isConnected ||
        state.route.tab !== tab || state.route.view) return;
    opened.add(key);
    render(surface(state, root), root);
  };
}
function deferredDisclosure(root, state, opened, key, title, icon, content, tab, surface) {
  const onToggle = openDetails(root, state, opened, key, tab, surface);
  return html`<details class="section disclosure compact-details" data-key=${key} @toggle=${onToggle}>
    <summary><span class="disclosure-label">${glyph(icon)}<span>${title}</span></span>${glyph('chevron-down')}</summary>
    <div class="disclosure-body">${opened.has(key) ? content() : nothing}</div></details>`;
}

function hosts(s, root) {
  const language = getLanguage();
  const opened = detailsOpened(root);
  const hostDisclosure = (key, title, icon, content) =>
    deferredDisclosure(root, s, opened, key, title, icon, content, 'hosts', hosts);
  const { status, kasumiReady, bootFallback, automaticFallback, selected, mountNames, runtimeLabel,
    liveOperation, canToggle, hours, actions, note } = hostsPageModel(s);
  const hostsResource = s.resources.hosts;
  const dns = s.resources.dns;
  const dnsReady = dns.ready && !dns.error;
  const dnsConnection = dnsReady && dns.data.state === 'connected';
  return html`${resourceState(s, 'hosts')}
    ${guard([language, status.mounted, status.mode, status.prepared, runtimeLabel, bootFallback, liveOperation, canToggle], () => section('hosts-live', t('hosts.card.live'), html`
      ${runtime('hosts-live-status', 'activity', runtimeLabel === 'busy' ? t('hostsOrigin.busy') : t('hosts.card.' + runtimeLabel),
        mountNames[status.mounted] ?? t('hosts.card.unverifiedMount'))}
      ${info([[t('hosts.card.savedBackend'), mountNames[status.mode] ?? t('hosts.scheduleOff')],
        [t('hosts.card.preparedAtBoot'), mountNames[status.prepared]], [t('hosts.card.mountTarget'), status.mounted ? '/system/etc/hosts' : null, true]])}
      ${bootFallback ? html`<p class="supporting">Using OverlayFS fallback this boot.</p>` : nothing}
      <p class="supporting">${status.mounted === 'overlay' ? 'Live switching is unavailable for the staged OverlayFS copy.'
        : 'Live controls reuse this boot’s prepared list. Backend changes apply after reboot.'}</p>`,
      tonalButton('hosts-live', t(liveOperation === 'load' ? 'hosts.card.load' : 'hosts.card.unload'), !canToggle, liveOperation)))}
    ${guard([language, status.count], () => section('hosts-blocking', t('hosts.card.blockingRecords'),
      info([[t('hosts.card.uniqueDomains'), status.count?.toLocaleString()]])))}
    ${guard([language, hours, s.hostsEditorRead?.key], () => section(nothing, t('hosts.card.systemless'), list([...actions.map(([title, subtitle, action]) => {
      const busy = s.hostsEditorRead?.key === action;
      return actionRow(action, title, 'list', { subtitle, disabled: action === 'hosts-hours' && hours == null, busy,
        trailing: busy ? glyph('loader-circle', 'chevron spinning') : undefined });
    }),
      actionRow('hosts-import-preview', 'Preview Hosts backup', 'file-search')])))}
    ${hostDisclosure('hosts-downloads', t('hosts.lastDownload'), 'history', () => hostFeedCards(hostsResource))}
    ${hostDisclosure('hosts-advanced', t('ui.advancedOptions'), 'sliders-horizontal', () => html`
      ${section(nothing, t('hosts.card.protocol'), html`${list([['off', t('hosts.scheduleOff')],
        ['kasumi', kasumiReady ? 'Kasumi Next (Recommended)' : 'Kasumi Next (Load Kernel Module First)'],
        ['overlay', 'OverlayFS'], ['magic', 'Magic Mount']].map(([value, label]) =>
        actionRow('hosts-protocol', label, '', { mode: value, pressed: value === selected,
          subtitle: value === 'overlay' && automaticFallback ? t('hosts.card.automaticFallback') : '',
          trailing: value === selected ? glyph('check') : html`<span></span>`,
          disabled: !hostsResource.ready || Boolean(hostsResource.error || (status.conflict && value !== 'off') || (value === 'kasumi' && !kasumiReady)) })))}
      <p class="supporting">${status.conflict ? `Remove ${status.conflict} to enable hosts.`
        : automaticFallback && !bootFallback ? 'OverlayFS will be used at boot if Kasumi Next is unavailable.' : t('ui.nextBoot')}</p>`)}
      ${note ? html`<p class="hosts-note">${note}</p>` : nothing}
      ${dnsConnection ? runtime('dns-connected', 'activity', 'Connected', t(`dns.profile.${dns.data.applied}`) + ' (IPv4)') : nothing}
      ${section('dns-routing', t('dns.title'), html`${dnsReady ? info([[t('dns.saved'), t(`dns.profile.${dns.data.profile}`)],
        [t('dns.boot'), t(`dns.state.${dns.data.state}`)], [t('dns.applied'), dns.data.applied ? t(`dns.profile.${dns.data.applied}`) : null]])
        : resourceState(s, 'dns')}<p class="supporting">${t('dns.note')}</p>`,
        tonalButton('dns-editor', t('dns.configure'), !dnsReady))}`)}`;
}

function bootIssue(s) {
  const report = bootReport(s.resources);
  if (!report.signals.length) return nothing;
  return section('boot-error', t('boot.title'), html`<p class="supporting">${t('boot.scope')}</p>
    <ul>${report.signals.map(signal => html`<li>${t(`boot.signal.${signal}`)}</li>`)}</ul>
    ${info([[t('ui.bootResult'), t(`boot.mount.${report.mount_status}`)], [t('boot.exit'), report.mount_exit_code],
      [t('ui.unconfirmedBoots'), report.unconfirmed_boots == null || report.threshold == null ? null : `${report.unconfirmed_boots} / ${report.threshold}`]])}
    ${info(Object.entries(report.cleanup_preview ?? {}).map(([backend, result]) => [backend === 'magic' ? 'Magic Mount' : 'OverlayFS',
      result ? t('boot.cleanupPreview', result) : t('ui.unverified')]))}
    <div class="toolbar" style="flex-wrap:wrap">${tonalButton('copy-boot-report', t('boot.copy'))}${tonalButton('open-boot-logs', t('boot.openLogs'))}</div>`);
}

function status(s) {
  const v = statusPageModel(s);
  const { system, storage, lkm, recovery, ready, recoveryReady, recoveryDisabled, protectionState, tone,
    title, meta, result, stage, count, kernelMounts, kasumiPaths, total, stats, bootBackends, timing,
    backendState, stagedCount, mounted } = v;
  const installed = count('modules');
  const locale = getLanguage();
  const disk = storage.percent ?? null;
  return html`${s.preview ? notice(t('ui.preview'), t('ui.previewNote')) : nothing}
    ${runtime('overview', ready && !recoveryDisabled ? 'shield-check' : 'circle-alert', title, t('ui.bootResult') + ': ' + stage, tone, s.updated)}
    ${stagedCount ? section('staged-modules', t('ui.nextBoot'), list(actionRow('modules-pending', t('ui.pendingActivation'), 'layers',
      { subtitle: stagedCount.toLocaleString() }))) : nothing}
    ${section('boot-protection', t('ui.bootProtection'), html`${info([[t('nav.status'), t(protectionState)],
      [t('ui.unconfirmedBoots'), recoveryReady ? `${recovery.boot_attempts} / ${recovery.max_attempts}` : '—']])}
      ${recoveryDisabled ? notice(t('ui.recoveryTitle'), t('ui.recoveryDesc'), true, html`<md-filled-button data-action="recovery-reset"
        ?disabled=${s.mutations['recovery:reset']?.phase === 'saving'}>${t('ui.recoveryReset')}</md-filled-button>`) : nothing}
      ${mutation(s, 'recovery:reset')}${resourceState(s, 'recovery')}${list(actionRow('boot-inventory', t('bootInventory.title'), 'activity'))}`)}
    ${bootIssue(s)}${resourceState(s, 'system')}${resourceState(s, 'modules')}${resourceState(s, 'lkm')}
    ${guard([locale, installed, mounted], () => html`<div class="metrics" data-key="metrics"><div class="metric"
      data-key="mounted-count">${glyph('layers')}<strong>${mounted}</strong><span>${t('ui.moduleCount')}</span></div><div class="metric"
      data-key="module-count">${glyph('boxes')}<strong>${installed}</strong><span>${t('ui.moduleTotal')}</span></div></div>`)}
    ${disclose('status-technical', t('ui.statusDetails'), 'activity', html`
      ${guard([locale, total, kernelMounts, kasumiPaths, stage, result, meta.selected_metamodule, stats, ready,
        system.kasumiAvailable, Boolean(s.resources.lkm.error), lkm.builtin, lkm.loaded],
      () => section('mounts', t('ui.mountDetails'), html`<div class="mount-summary" data-key="mount-summary"><div class="mount-summary-header">
        <div class="mount-summary-total"><span class="row-symbol">${glyph('layers')}</span><div><strong>${total ?? '—'}</strong><small>${t('status.totalMountsAndMappings')}</small></div></div>
        <div class="mount-summary-stage"><small>${t('ui.bootResult')}</small>${pill(stage, result === '0' ? 'success' : /^[1-9][0-9]{0,2}$/.test(result) ? 'danger' : 'muted')}</div></div>
        <dl class="mount-summary-breakdown"><div><dt>${t('status.kernelMounts')}</dt><dd>${kernelMounts ?? '—'}</dd></div>
        <div><dt>${t('status.kasumiMappedPaths')}</dt><dd>${kasumiPaths ?? '—'}</dd></div></dl></div>
        <details class="disclosure mount-breakdown" data-key="mount-breakdown"><summary><span>${t('status.mountTechnicalDetails')}</span>${glyph('chevron-down')}</summary>
        ${info([[t('ui.selectedHook'), meta.selected_metamodule || t('ui.unknown'), true], ...(stats && 'unclassified_mounts' in stats
          ? [[t('status.fileMounts'), stats.files_mounted], [t('status.directoryMounts'), stats.dirs_mounted],
            [t('status.unclassifiedMounts'), stats.unclassified_mounts], [t('status.tmpfsMounts'), stats.tmpfs_mounts]] : []),
          ['OverlayFS', stats?.overlayfs_mounts], ['Kasumi Next', ready ? t(system.kasumiAvailable ? 'ui.available' : 'ui.unavailable') : null],
          [t('ui.lkmManagement'), s.resources.lkm.error ? t('ui.unknown') : lkm.builtin ? t('ui.builtin') : lkm.loaded === true
            ? t('kasumi.lkm.loaded') : lkm.loaded === false ? t('kasumi.lkm.notLoaded') : null]])}</details>`))}
      ${guard([locale, timing?.apks, timing?.hosts, timing?.mount, timing?.scan], () => timing
        ? section('boot-timing', t('boot.timing'), info(Object.entries(timing).map(([key, ms]) =>
          [t(`boot.timing.${key}`), ms.toLocaleString() + ' ms']))) : nothing)}
      ${bootBackends ? section('boot-backends', t('status.bootBackends'), info([['Magic Mount', backendState(bootBackends.magic)],
        ['OverlayFS', backendState(bootBackends.overlay)], ['Kasumi Next', backendState(bootBackends.kasumi)],
        [t('status.magicSymlinks'), bootBackends.magic?.module_symlinks_created]])) : nothing}
      ${section('storage', t('status.storage'), html`${resourceState(s, 'storage')}${guard([locale, disk, storage.used, storage.size, storage.mode],
        () => html`<div class="storage-panel"><div><strong>${disk == null ? '—' : Number(disk).toFixed(0) + '%'}</strong>
        <span>${storage.used || '—'} / ${storage.size || '—'} · ${storage.mode || t('ui.unknown')}</span></div>
        <progress max="100" value=${Math.max(0, Math.min(100, disk ?? 0))} aria-label=${t('status.storage')}></progress></div>`)}`)}
      ${guard([locale, system.kernel, system.selinux, system.mountBase], () => html`<details class="section disclosure" data-key="system-details"><summary>${t('status.kernel')}${glyph('chevron-down')}</summary>
      ${info([[t('status.kernel'), system.kernel, true], [t('status.selinux'), system.selinux], [t('ui.mountBase'), system.mountBase, true]])}</details>`)}
      ${guard([locale, system.detectedPartitions], () => html`<details class="section disclosure" data-key="partition-details"><summary>${t('status.partitions')}${glyph('chevron-down')}</summary>
      ${info((system.detectedPartitions || []).map(part => [part.name, `${part.mount_point} · ${part.fs_type}`, true]))}</details>`)}`)}
    ${guard([locale], () => disclose('status-diagnostics', t('ui.diagnostics'), 'logs', list([
      actionRow('copy-diagnostics', t('ui.copyDiagnostics'), 'copy'), actionRow('copy-support-report', t('ui.copySupportReport'), 'copy'),
      actionRow('open-view', t('nav.logs'), 'logs', { view: 'logs', key: 'link-logs', subtitle: t('logs.systemLog') }),
      actionRow('open-view', t('offline.title'), 'logs', { view: 'offline-report', key: 'link-offline-report', subtitle: t('offline.description') })])))}`;
}
function kasumiPrimary(s) {
  const { link, connection, availability, mismatch, builtin, protocol, checked } = kasumiOverview(s);
  const locale = getLanguage();
  return html`${resourceState(s, 'system')}${resourceState(s, 'config')}
    ${guard([locale, link, mismatch, builtin], () => html`${mismatch ? notice(t('status.kasumiMismatch'), nothing, true) : nothing}
      <div class=${'runtime-overview' + (mismatch ? ' danger' : '')} data-key="kasumi-status">
        <span class="runtime-symbol">${glyph('cpu')}</span><div><h2>Kasumi Next</h2>
        <p>${link}${builtin ? ' · ' + t('ui.builtin') : nothing}</p></div></div>`)}
    ${section('kernel-compatibility', t('kernelDiag.title'), html`<div class="kernel-diagnostic-surface" data-key="kernel-overview"
      data-connection=${connection}>
      ${guard([locale, availability, protocol, checked], () => info([[t('kernelDiag.module'), availability],
        [t('kernelDiag.protocol'), protocol], [t('kernelDiag.checked'), checked]]))}
      ${list(actionRow('open-view', t('kernelDiag.view'), 'activity', { view: 'kernel-diagnostics', key: 'link-kernel-diagnostics' }))}
      ${mountHealthLit(s)}</div>`)}
    <div data-legacy-surface="kasumi-links" style="display:contents"></div>`;
}

function featuresPrimary(s) {
  return html`${resourceState(s, 'config')}${resourceState(s, 'system')}
    ${guard([getLanguage()], () => section('feature-diagnostics', t('Feature diagnostics'), html`
      ${support(t('Run a read-only check of each feature on the running kernel and show whether its control is applied.'))}
      <div data-legacy-surface="feature-evidence" style="display:contents"></div>`))}
    ${disclose('feature-advanced', t('ui.advancedOptions'), 'sliders-horizontal',
      html`<div data-legacy-surface="feature-controls" style="display:contents"></div>`)}`;
}

const primary = { status, hosts, settings, kasumi: kasumiPrimary, features: featuresPrimary };
const legacySurfaces = { kasumi: [['kasumi-links', legacyKasumiLinks]],
  features: [['feature-evidence', legacyFeatureEvidence], ['feature-controls', legacyFeatureControls]] };
export function hasNativePrimary(tab) { return Object.hasOwn(primary, tab); }
export function renderNativePrimary(root, state) {
  if (state.route.view || !hasNativePrimary(state.route.tab)) return false;
  const { tab } = state.route;
  render(primary[tab](state, root), root);
  for (const [name, markup] of legacySurfaces[tab] ?? []) {
    patchHtml(root.querySelector(`[data-legacy-surface="${name}"]`), markup(state), true);
  }
  return true;
}

function ordinarySettings(s, keys) {
  return html`<div class="setting-list">${keys.map(key => {
    const field = FIELDS[key];
    const value = configValue(s, key);
    const disabled = !configReady(s) || s.mutations['config:' + key]?.phase === 'saving';
    const heading = t(field.title);
    const summary = field.type === 'mode' ? modeLabel(value) : field.choices
      ? t(field.choices.find(([id]) => id === value)?.[1] ?? String(value ?? 'ui.unknown')) : String(value ?? '');
    return html`<div class="setting-item" data-key=${'field-' + key}>${field.type === 'switch'
      ? html`<label class=${disabled ? 'setting-row disabled' : 'setting-row'}>${inputLabel(field.icon,
        html`<strong id=${'label-' + key}>${heading}</strong>`)}<md-switch data-field=${key} aria-labelledby=${'label-' + key}
        .selected=${live(Boolean(value))} ?disabled=${disabled}></md-switch></label>`
      : html`<button class="list-row" type="button" data-action="config-edit" data-field=${key} ?disabled=${disabled}>
        ${inputLabel(field.icon, html`<strong>${heading}</strong><small>${summary || t('ui.default')}</small>`)}${glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`}
      ${mutation(s, 'config:' + key)}</div>`;
  })}</div>`;
}

function settings(s, root) {
  const opened = detailsOpened(root);
  const locale = getLanguage();
  const blocked = s.preview || !s.diagnosticReady || s.diagnosticBusy || s.diagnosticExport;
  const exportLabel = t(s.diagnosticExport ? 'diag.exporting' : s.diagnosticOptIn ? 'diag.downloads' : 'diag.loggingPaused');
  const backgroundStatus = s.backgroundBusy ? t('appearance.loading')
    : s.backgroundName || (s.backgroundSet ? t('appearance.backgroundStored') : 'Dusk Basin');
  const last = s.diagnosticLast;
  const warmingGallery = () => guard([locale, s.backgroundName, Boolean(s.backgroundBusy)], () => html`<div class="gallery">
    <strong>${t('appearance.wallpapers')}</strong><small>${t('appearance.wallpapersHint')}</small>
    <div>${repeat(gallery, name => name, name => html`<button type="button" data-action="gallery" data-name=${name}
      aria-pressed=${String(s.backgroundName === name)} ?disabled=${Boolean(s.backgroundBusy)}>${name}</button>`)}</div></div>`);
  const background = html`<details class="background-options" data-key="background"
    @toggle=${openDetails(root, s, opened, 'background', 'settings', settings)}><summary class="background-copy">
    <span class="background-swatch" aria-hidden="true"></span><span class="row-copy"><strong>${t('appearance.backgroundImage')}</strong>
    <small role="status">${backgroundStatus}</small>${s.backgroundError
      ? html`<small role="alert" class="field-error">${s.backgroundError}</small>` : nothing}</span>${glyph('chevron-down')}</summary>
    ${opened.has('background') ? html`<p class="supporting">${t('appearance.backgroundLimits')}</p>${warmingGallery()}<div class="background-buttons">
    ${tonalButton('choose-background', t(s.backgroundSet ? 'appearance.changeImage' : 'appearance.chooseImage'), s.backgroundBusy)}
    ${s.backgroundSet || s.backgroundError ? textButton('reset-background', t('appearance.resetImage'), s.backgroundBusy) : nothing}</div>` : nothing}</details>`;
  return html`${section('preferences', t('ui.preferences'), list(html`
    ${actionRow('preference', t('ui.theme'), 'moon', { key: 'theme', subtitle: t(`ui.theme.${s.theme}`) })}
    <label class="list-row" data-key="glass-blur">${inputLabel('layers', html`<strong id="blur-label">${t('appearance.blur')}</strong>
      <small id="blur-hint">${t('appearance.blurHint')}</small>`)}<md-switch data-ui-blur aria-labelledby="blur-label"
      aria-describedby="blur-hint" .selected=${live(!s.blur)}></md-switch></label>
    ${actionRow('accessibility-appearance', t('newUx.accessibility'), 'monitor')}
    ${actionRow('preference', t('ui.language'), 'languages', { key: 'language',
      subtitle: LANGUAGE_OPTIONS.find(option => option.value === s.language)?.label })}${background}`))}
    ${section('diagnose-export', t('ui.diagnostics'), html`<p class="supporting">${t('diag.description')}</p>${list(html`
      <label class="list-row" data-key="diagnostic-pause">${inputLabel('logs', html`<strong id="diag-pause-label">${t('diag.pauseLogs')}</strong>
      <small id="diag-pause-hint">${t('diag.pauseHint')}</small>`)}<md-switch data-ui-diagnostic-pause aria-labelledby="diag-pause-label"
        aria-describedby="diag-pause-hint" .selected=${live(!s.diagnosticOptIn)} ?disabled=${blocked}></md-switch></label>
      ${actionRow('export-diagnostics', t('diag.export'), 'download', { key: 'export-diagnostics', subtitle: exportLabel, disabled: blocked || !s.diagnosticOptIn })}`)}
      ${guard([locale, Boolean(s.preview), last?.at, last?.result, last?.file], () => {
        const history = s.preview ? [] : diagnosticHistoryRows(last);
        return history.length ? info(history) : nothing;
      })}`)}
    ${deferredDisclosure(root, s, opened, 'settings-advanced', t('ui.advancedOptions'), 'sliders-horizontal', () => html`${resourceState(s, 'config')}
      ${section('mount-settings', t('ui.mounting'), html`${ordinarySettings(s, ['mount_backend', 'overlayfs_enabled', 'magic_mount_enabled'])}
      ${list([actionRow('open-view', t('ui.storage'), 'hard-drive', { key: 'link-storage', view: 'storage', subtitle: t('config.fsType') }),
        actionRow('open-view', t('config.partitions'), 'folder', { key: 'link-partitions', view: 'partitions', subtitle: String(s.resources.config.data?.partitions?.length ?? '—') })])}
      <p class="supporting">${t('ui.nextBoot')}</p>`)}
      ${section('checkpoint', t('ui.checkpoint'), html`<p class="supporting">${t('ui.checkpointScope')}</p>
        ${list([actionRow('checkpoint-create', t('ui.checkpointCreate'), 'save', { disabled: !configReady(s) }),
          actionRow('checkpoint-restore', t('ui.checkpointRestore'), 'history', { disabled: !configReady(s) })])}
        ${mutation(s, 'config:checkpoint')}${mutation(s, 'config:restore-checkpoint')}`)}
      ${section('workspaces-link', 'QA workspaces', list(actionRow('open-view', 'Android workspaces', 'layers',
        { key: 'link-workspaces', view: 'workspaces', subtitle: 'Separate app data for testing' })))}
      <details class="section disclosure" data-key="logging-settings"><summary>${t('ui.advancedLogging')}${glyph('chevron-down')}</summary>
        ${ordinarySettings(s, ['debug', 'verbose', 'enable_kernel_debug'])}${list(actionRow('save-logging-report',
          t('diag.saveToDownloads'), 'download', { key: 'save-logging-report', subtitle: exportLabel, disabled: blocked || !s.diagnosticOptIn }))}
      </details>`, 'settings', settings)}
    ${section('about-link', t('info.title'), list(actionRow('open-view', 'Kagami Mount Lab', 'info',
      { key: 'link-about', view: 'about', subtitle: s.resources.meta.data?.version || '—' })))}`;
}

function workspaces(s) {
  const r = s.resources.workspaces;
  if (s.preview) return notice('Android QA workspaces', 'An Android device is required.');
  const ready = r.ready && !r.error && !r.loading;
  const busy = Object.entries(s.mutations).some(([key, op]) => key.startsWith('workspace:') && op.phase === 'saving');
  const observed = s.resources.workspaceFixture;
  const published = observed?.ready && !observed.error ? observed.data : 'unverified';
  const data = r.data || [];
  return html`<p class="supporting">Android manages app data and permissions. Fixtures are public and change after a reboot. Never put secrets in the fixture path.</p>
    <p class="supporting">Published this boot: ${published || 'unverified'} · <code dir="ltr">/system/etc/kagami-workspace/fixture.json</code></p>
    <div class="toolbar"><md-filled-button data-action="workspace-create" ?disabled=${!ready || busy}>Create workspace</md-filled-button></div>
    ${resourceState(s, 'workspaces')}${data.length ? repeat(data, item => item.alias, item => {
      const registered = ['active', 'registered'].includes(item.state);
      const disabled = !ready || busy || (!registered && item.state !== 'created');
      const button = (action, label, blocked = false) => html`<md-filled-tonal-button data-action=${'workspace-' + action}
        data-workspace=${item.alias} ?disabled=${disabled || blocked}>${label}</md-filled-tonal-button>`;
      return section('workspace-' + item.alias, item.alias, html`<p class="supporting"><code dir="ltr">${item.package}</code>
        · Android user ${item.user_id ?? '—'} · ${workspaceStateLabels[item.state]}</p>
        <p class="supporting">Fixture: ${item.fixture}${item.selected ? ' · selected for next boot' : ''}</p>
        <div class="toolbar" style="flex-wrap:wrap">${button('register', 'Register app', registered)}${button('fixture', 'Fixture preset')}
        ${button('select', 'Switch user', !registered)}${button('launch', 'Switch and launch', !registered)}
        <md-text-button data-action="workspace-remove" data-workspace=${item.alias} ?disabled=${disabled || item.state === 'active'}>Remove workspace</md-text-button></div>`);
    }) : ready ? notice('No workspaces yet', 'Create a workspace for an app already installed in the owner profile.') : nothing}`;
}
