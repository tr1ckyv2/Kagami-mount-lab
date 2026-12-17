// SPDX-License-Identifier: MIT
import { guard, html, render, repeat, unsafeHTML } from './assets/material.js';

const pictogram = (name, css = 'icon') => html`<svg class=${css} viewBox="0 0 24 24" aria-hidden="true"><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const chip = (text, tone = 'muted') => html`<span class=${'badge ' + tone}>${text}</span>`;

const moduleRowContent = ({ id, name, version, badges: b }) => html`<span class="row-symbol">${pictogram('layers')}</span><span
  class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>${pictogram('chevron-right', 'icon chevron')}<md-ripple></md-ripple>`;

// Keep the high-volume uncached path on one flat template per card.
const moduleRow = ({ id, name, version, badges: b }, lightweight) => html`<button type="button"
  class=${lightweight ? 'list-row module-row module-row-lightweight' : 'list-row module-row'}
  data-row-runtime=${b.state}
  data-action="module-detail" data-id=${id} data-key=${id}><span class="row-symbol">${pictogram('layers')}</span><span
  class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>${pictogram('chevron-right', 'icon chevron')}${lightweight ? null : html`<md-ripple></md-ripple>`}</button>`;

// Reinsert a filtered-out card instead of rebuilding its Material children.
// Cache belongs to a single Modules viewport and is kept only while the list
// is small enough; large lists retain their normal keyed Lit rendering.
const ROW_CACHE_LIMIT = 256;
function cachedModuleRow(element, cache, row) {
  let card = cache.get(row.id);
  if (!card) {
    const button = element.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'list-row module-row';
    button.dataset.action = 'module-detail';
    button.dataset.id = row.id;
    button.dataset.key = row.id;
    card = { button, row: undefined };
  }
  if (card.row !== row) {
    render(moduleRowContent(row), card.button);
    card.row = row;
  }
  // Keep the most useful detached cards, but never retain an unbounded list.
  cache.delete(row.id);
  cache.set(row.id, card);
  if (cache.size > ROW_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return card.button;
}

// Mount ordinary rows in small batches so the visible list paints before
// the off-screen cards. Every matching row is still mounted for keyboard
// navigation and native find; no fixed row height is assumed.
const ROW_BATCH = 24;
const CACHED_BATCH = 64;
const lists = new WeakMap();

export function renderModuleList(element, view, { eager = false, onError } = {}) {
  let state = lists.get(element);
  if (!state) {
    state = { rows: [], visible: 0, next: undefined, cache: new Map(), useCache: true, lightweight: false };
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
    state.cache.clear();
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
  // Once a large or ambiguous snapshot appears, do not swap the rendering
  // strategy during filtering: changing row owners would discard focus.
  state.lightweight ||= (view.totalRows ?? rows.length) > ROW_CACHE_LIMIT;
  state.useCache &&= unique && !state.lightweight;
  if (!state.useCache) state.cache.clear();
  const rowTemplate = state.useCache
    ? row => guard([row, true], () => cachedModuleRow(element, state.cache, row))
    : row => guard([row, state.lightweight], () => moduleRow(row, state.lightweight));
  function paint() {
    const count = state.visible;
    const list = count === rows.length ? rows : rows.slice(0, count);
    render(html`<p class="supporting" role="status">${view.heading}</p>${rows.length
      ? html`<div class="row-list" aria-busy=${count < rows.length ? 'true' : 'false'}>${
        repeat(list, key, rowTemplate)}</div>`
      : html`<div class="empty-state">${pictogram('boxes')}<p>${view.emptyLabel}</p></div>`}`, element);
  }
  function fill() {
    state.next = undefined;
    if (!element.isConnected) return;
    try {
      const end = Math.min(rows.length, state.visible + CACHED_BATCH);
      // Cached cards already own their text, SVG, and ripple nodes. Catch
      // up faster on a broadened filter without enlarging the cold batch.
      let cachedEnd = state.visible;
      while (cachedEnd < end && state.cache.get(rows[cachedEnd].id)?.row === rows[cachedEnd]) cachedEnd++;
      state.visible = Math.min(rows.length, Math.max(cachedEnd, state.visible + ROW_BATCH));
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
