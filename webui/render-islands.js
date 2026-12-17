// SPDX-License-Identifier: MIT
import { html, live, morphdom, render, repeat, unsafeHTML } from './assets/material.js';
import { storagePanelBody } from './pages.js';
import { t } from './ui.js';

const pictogram = (name, css = 'icon') => html`<svg class=${css} viewBox="0 0 24 24" aria-hidden="true"><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const chip = (text, tone = 'muted') => html`<span class=${'badge ' + tone}>${text}</span>`;

const moduleRow = ({ id, name, version, badges: b }) => html`<button type="button" class="list-row module-row"
  data-action="module-detail" data-id=${id} data-key=${id}><span class="row-symbol">${pictogram('layers')}</span><span
  class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>${pictogram('chevron-right', 'icon chevron')}<md-ripple></md-ripple></button>`;

export function renderModuleList(element, view) {
  if (!view.rows) {
    // Only the existing app-generated, escaped notice reaches this branch.
    render(unsafeHTML(view.fallback), element);
    return;
  }
  const unique = new Set(view.rows.map(row => row.id)).size === view.rows.length;
  render(html`<p class="supporting" role="status">${view.heading}</p>${view.rows.length
    ? html`<div class="row-list">${repeat(view.rows, (row, index) => unique ? row.id : index, moduleRow)}</div>`
    : html`<div class="empty-state">${pictogram('boxes')}<p>${view.emptyLabel}</p></div>`}`, element);
}

export function renderDiagnosticSwitch(element, state) {
  const disabled = state.preview || !state.diagnosticReady || state.diagnosticBusy || state.diagnosticExport;
  render(html`<span class="row-symbol">${pictogram('logs')}</span><span class="row-copy"><strong
    id="diag-pause-label">${t('diag.pauseLogs')}</strong><small id="diag-pause-hint">${t('diag.pauseHint')}</small></span>
    <md-switch data-ui-diagnostic-pause aria-labelledby="diag-pause-label" aria-describedby="diag-pause-hint"
      .selected=${live(!state.diagnosticOptIn)} ?disabled=${disabled}></md-switch>`, element);
}

const storageMarkup = new WeakMap();
export function renderStoragePanel(element, storage) {
  const markup = storagePanelBody(storage);
  if (storageMarkup.get(element) === markup) return;
  const target = element.ownerDocument.createElement('div');
  target.innerHTML = markup;
  morphdom(element, target, { childrenOnly: true,
    onBeforeElUpdated: (current, next) => !current.isEqualNode(next) });
  storageMarkup.set(element, markup);
}
