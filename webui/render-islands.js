// SPDX-License-Identifier: MIT
import { guard, html, render, repeat, unsafeHTML } from './assets/material.js';

const pictogram = (name, css = 'icon') => html`<svg class=${css} viewBox="0 0 24 24" aria-hidden="true"><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const chip = (text, tone = 'muted') => html`<span class=${'badge ' + tone}>${text}</span>`;

const moduleRow = ({ id, name, version, badges: b }) => html`<button type="button" class="list-row module-row"
  data-action="module-detail" data-id=${id} data-key=${id}><span class="row-symbol">${pictogram('layers')}</span><span
  class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>${pictogram('chevron-right', 'icon chevron')}<md-ripple></md-ripple></button>`;

// Mount ordinary rows in small batches so the visible list paints before
// the off-screen cards. Every matching row is still mounted for keyboard
// navigation and native find; no fixed row height is assumed.
const ROW_BATCH = 24;
const lists = new WeakMap();

export function renderModuleList(element, view, { eager = false, onError } = {}) {
  let state = lists.get(element);
  if (!state) {
    state = { rows: [], visible: 0, next: undefined };
    lists.set(element, state);
  }
  if (view.rows && (!eager || state.visible === view.rows.length) &&
      state.heading === view.heading && state.emptyLabel === view.emptyLabel &&
      view.rows.length === state.rows.length && view.rows.every((row, i) => row === state.rows[i])) return;
  if (state.next !== undefined) cancelAnimationFrame(state.next);
  state.next = undefined;
  if (!view.rows) {
    state.rows = [];
    state.heading = undefined;
    state.visible = 0;
    // Only the existing app-generated, escaped notice reaches this branch.
    render(unsafeHTML(view.fallback), element);
    return;
  }

  const rows = view.rows;
  // Keep the already rendered prefix across refreshes or a widened query.
  // Do not postpone a restored deep scroll position or a focused row.
  let prefix = 0;
  while (prefix < Math.min(state.visible, rows.length) && state.rows[prefix]?.id === rows[prefix].id) prefix++;
  const active = element.ownerDocument.activeElement;
  const focusId = element.contains(active) ? active.dataset.id : undefined;
  const focused = focusId === undefined ? -1 : rows.findIndex(row => row.id === focusId);
  state.rows = rows;
  state.heading = view.heading;
  state.emptyLabel = view.emptyLabel;
  state.visible = eager ? rows.length : Math.min(rows.length, Math.max(ROW_BATCH, prefix, focused + 1));
  const unique = new Set(rows.map(row => row.id)).size === rows.length;
  const key = (row, index) => unique ? row.id : index;
  function paint() {
    const count = state.visible;
    const list = count === rows.length ? rows : rows.slice(0, count);
    render(html`<p class="supporting" role="status">${view.heading}</p>${rows.length
      ? html`<div class="row-list" aria-busy=${count < rows.length ? 'true' : 'false'}>${
        repeat(list, key, row => guard([row], () => moduleRow(row)))}</div>`
      : html`<div class="empty-state">${pictogram('boxes')}<p>${view.emptyLabel}</p></div>`}`, element);
  }
  function fill() {
    state.next = undefined;
    if (!element.isConnected) return;
    try {
      state.visible = Math.min(rows.length, state.visible + ROW_BATCH);
      paint();
      if (state.visible < rows.length) state.next = requestAnimationFrame(fill);
    } catch (error) {
      if (onError) onError(error);
      else throw error;
    }
  }
  paint();
  if (state.visible < rows.length) {
    state.next = requestAnimationFrame(() => {
      state.next = element.isConnected ? requestAnimationFrame(fill) : undefined;
    });
  }
}
