// SPDX-License-Identifier: MIT
import { html, live, nothing, render, repeat } from './assets/material.js';
import { t, modeLabel } from './ui.js';
import { FIELDS, configReady, configValue, logResultView, moduleFilterLabel } from './pages.js';
import { patchLogSearch } from './log-view.js';
import { projectLinks, releaseLink } from './about-links.js';
import { buildNumber } from './updates.js';

const glyph = (name, extra = '', slot = nothing) => html`<svg class=${'icon' + (extra ? ' ' + extra : '')} viewBox="0 0 24 24"
  aria-hidden="true" slot=${slot}><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const section = (key, title, body) => html`<section class="section" data-key=${key}><div class="section-heading"><h2>${title}</h2></div>${body}</section>`;
const notice = (title, body = nothing, danger = false, action = nothing) => html`<div class=${danger ? 'notice danger' : 'notice'}
  role=${danger ? 'alert' : 'status'}>${glyph(danger ? 'circle-alert' : 'info')}<div><strong>${title}</strong>
  ${body === nothing ? nothing : html`<p>${body}</p>`}${action}</div></div>`;
const list = body => html`<div class="row-list">${body}</div>`;
const info = items => html`<dl class="info-list">${items.map(([label, value]) =>
  html`<div data-key=${label}><dt>${label}</dt><dd>${value ?? '—'}</dd></div>`)}</dl>`;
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
  const controls = keys => html`<div class="setting-list">${keys.map(key => {
    const f = FIELDS[key];
    const value = configValue(s, key);
    const disabled = !configReady(s) || s.mutations['config:' + key]?.phase === 'saving';
    const subtitle = f.choices ? t(f.choices.find(([id]) => id === value)?.[1] ?? String(value ?? 'ui.unknown')) : String(value ?? '');
    return html`<div class="setting-item" data-key=${'field-' + key}>${f.type === 'switch'
      ? html`<label class=${disabled ? 'setting-row disabled' : 'setting-row'}>${inputLabel(f.icon,
        html`<strong id=${'label-' + key}>${t(f.title)}</strong>`)}<md-switch data-field=${key} aria-labelledby=${'label-' + key}
          .selected=${live(Boolean(value))} ?disabled=${disabled}></md-switch></label>`
      : html`<button type="button" class="list-row" data-action="config-edit" data-field=${key} ?disabled=${disabled}>${inputLabel(f.icon,
        html`<strong>${t(f.title)}</strong><small>${subtitle || t('ui.default')}</small>`)}${glyph('chevron-right', 'chevron')}<md-ripple></md-ripple></button>`}
      ${mutation(s, 'config:' + key)}</div>`;
  })}</div>`;
  return html`${resourceState(s, 'config')}${notice(t('ui.nextBoot'))}
    ${section('filesystems', t('config.fsType'), controls(['fs_type', 'overlay_writable']))}
    ${section('paths', t('ui.storage'), controls(['moduledir', 'work_dir', 'mirror_dir', 'mirror_img', 'mirror_img_size_mb', 'mountsource']))}`;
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
const views = { storage, partitions, logs, about };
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

export function renderHostsFeeds(element, resource) {
  const feeds = resource.data?.feeds || [];
  const unique = new Set(feeds.map(feed => feed.url)).size === feeds.length;
  render(repeat(feeds, (feed, index) => unique ? feed.url : index, ({ url, stamp, checked, succeeded, outcome, reason }) => {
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
  }), element);
}
