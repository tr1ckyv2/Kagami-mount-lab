// SPDX-License-Identifier: MIT
import { html, render, repeat, unsafeHTML } from './assets/material.js';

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
