// SPDX-License-Identifier: MIT
import { html, render, repeat } from './assets/preact.js';

const pictogram = (name, css = 'icon') => html`<svg class=${css} viewBox="0 0 24 24" aria-hidden="true"><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const chip = (text, tone = 'muted') => html`<span class=${'badge ' + tone}>${text}</span>`;

const rowSymbol = html`<span class="row-symbol">${pictogram('layers')}</span>`;
const rowChevron = pictogram('chevron-right', 'icon chevron');
const rowCopy = ({ id, name, version, badges: b }) => html`<span class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>`;

const moduleRow = ({ id, name, version, badges: b }, lightweight) => html`<button type="button"
  class=${lightweight ? 'list-row module-row module-row-lightweight' : 'list-row module-row'}
  data-row-runtime=${b.state}
  data-action="module-detail" data-id=${id} data-key=${id}>${rowSymbol}${rowCopy({ id, name, version, badges: b })}${rowChevron}${lightweight ? null : html`<md-ripple></md-ripple>`}</button>`;

// Reinsert a filtered-out card instead of rebuilding its children. Cache
// belongs to one Modules viewport and is kept only while the list is small
// enough; large lists keep their flat keyed rendering.
const ROW_CACHE_LIMIT = 256;
function cachedModuleRow(doc, cache, row) {
  let card = cache.get(row.id);
  if (!card) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'list-row module-row';
    button.dataset.action = 'module-detail';
    button.dataset.id = row.id;
    button.dataset.key = row.id;
    card = { button, row: undefined };
  }
  if (card.row !== row) {
    card.button.dataset.rowRuntime = row.badges.state;
    // Render only the card content so the card element itself stays cached.
    render(html`${rowSymbol}${rowCopy(row)}${rowChevron}<md-ripple></md-ripple>`, card.button);
    card.row = row;
  }
  cache.delete(row.id);
  cache.set(row.id, card);
  if (cache.size > ROW_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    const stale = cache.get(oldest);
    cache.delete(oldest);
    if (stale?.button?.parentNode) stale.button.remove();
  }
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
    state = { rows: [], visible: 0, next: undefined, heading: undefined, emptyLabel: undefined,
      cache: new Map(), useCache: true, lightweight: false, mode: null, headingEl: null, listEl: null, emptyEl: null };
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
    state.emptyLabel = undefined;
    state.visible = 0;
    state.cache.clear();
    state.mode = null;
    state.headingEl = null;
    state.listEl = null;
    state.emptyEl = null;
    // Only the existing app-generated, escaped notice reaches this branch.
    element.replaceChildren();
    const template = element.ownerDocument.createElement('template');
    template.innerHTML = view.fallback || '';
    element.append(template.content);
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
  // Once a large or ambiguous snapshot appears, keep the row shape stable so
  // filtering cannot discard focus by changing row owners.
  state.lightweight ||= (view.totalRows ?? rows.length) > ROW_CACHE_LIMIT;
  state.useCache &&= unique && !state.lightweight;
  if (!state.useCache) state.cache.clear();
  const doc = element.ownerDocument;

  function paintCached() {
    if (state.mode !== 'cache') {
      element.replaceChildren();
      state.mode = 'cache';
      state.headingEl = null;
      state.listEl = null;
      state.emptyEl = null;
    }
    let heading = state.headingEl;
    if (!heading || heading.parentNode !== element) {
      heading = doc.createElement('p');
      heading.className = 'supporting';
      heading.setAttribute('role', 'status');
      heading.textContent = view.heading ?? '';
      element.replaceChildren(heading);
      state.headingEl = heading;
      state.listEl = null;
      state.emptyEl = null;
    } else if (heading.textContent !== String(view.heading ?? '')) {
      heading.textContent = view.heading ?? '';
    }
    if (!rows.length) {
      state.listEl?.remove();
      state.listEl = null;
      if (!state.emptyEl || state.emptyEl.parentNode !== element) {
        const empty = doc.createElement('div');
        empty.className = 'empty-state';
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'icon');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', './assets/icons.svg#boxes');
        svg.append(use);
        const label = doc.createElement('p');
        label.textContent = view.emptyLabel ?? '';
        empty.append(svg, label);
        element.append(empty);
        state.emptyEl = empty;
      }
      return;
    }
    state.emptyEl?.remove();
    state.emptyEl = null;
    let list = state.listEl;
    if (!list || list.parentNode !== element) {
      list = doc.createElement('div');
      list.className = 'row-list';
      element.append(list);
      state.listEl = list;
    }
    const busy = String(state.visible < rows.length);
    if (list.getAttribute('aria-busy') !== busy) list.setAttribute('aria-busy', busy);
    const visibleRows = state.visible === rows.length ? rows : rows.slice(0, state.visible);
    const desired = visibleRows.map(row => cachedModuleRow(doc, state.cache, row));
    for (const child of Array.from(list.children)) {
      if (!desired.includes(child)) child.remove();
    }
    for (let i = 0; i < desired.length; i++) {
      const node = desired[i];
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
    }
  }

  function paintTree() {
    if (state.mode !== 'tree') {
      element.replaceChildren();
      state.mode = 'tree';
      state.headingEl = null;
      state.listEl = null;
      state.emptyEl = null;
    }
    const count = state.visible;
    const list = count === rows.length ? rows : rows.slice(0, count);
    render(html`<p class="supporting" role="status">${view.heading}</p>${rows.length
      ? html`<div class="row-list" aria-busy=${count < rows.length ? 'true' : 'false'}>${
        repeat(list, key, row => moduleRow(row, state.lightweight))}</div>`
      : html`<div class="empty-state">${pictogram('boxes')}<p>${view.emptyLabel}</p></div>`}`, element);
  }

  function paint() {
    if (state.useCache) paintCached();
    else paintTree();
  }
  function fill() {
    state.next = undefined;
    if (!element.isConnected) return;
    try {
      const end = Math.min(rows.length, state.visible + CACHED_BATCH);
      // Cached cards already own their content. Catch up faster on a
      // broadened filter without enlarging the cold batch.
      let cachedEnd = state.visible;
      if (state.useCache) {
        while (cachedEnd < end && state.cache.get(rows[cachedEnd].id)?.row === rows[cachedEnd]) cachedEnd++;
      }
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
