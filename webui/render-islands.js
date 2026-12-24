// SPDX-License-Identifier: MIT
import { html, render } from './assets/preact.js';

const pictogram = (name, css = 'icon') => html`<svg class=${css} viewBox="0 0 24 24" aria-hidden="true"><use href=${'./assets/icons.svg#' + name}></use></svg>`;
const chip = (text, tone = 'muted') => html`<span class=${'badge ' + tone}>${text}</span>`;

const rowSymbol = html`<span class="row-symbol">${pictogram('layers')}</span>`;
const rowChevron = pictogram('chevron-right', 'icon chevron');
const rowCopy = ({ id, name, version, badges: b }) => html`<span class="row-copy"><strong title=${name}>${name}</strong><small>${version ? id + ' · ' + version : id}</small><span
  class="module-meta">${b.pending ? chip(b.pending) : null}${b.framework ? chip(b.framework, b.frameworkTone) : null}<span
  data-key="runtime-status" data-runtime-state=${b.state}>${chip(b.label, b.tone)}</span></span></span>`;

// Reinsert a filtered-out card instead of rebuilding its children. Cache
// belongs to one Modules viewport and is kept only while the list is small
// enough; large lists append rows as plain DOM nodes so each animation frame
// only builds the new batch instead of re-rendering the whole visible list.
const ROW_CACHE_LIMIT = 256;
const SVG_NS = 'http://www.w3.org/2000/svg';
const renderedRows = new WeakMap();
const iconTemplates = new WeakMap();

function iconNode(doc, name, css = 'icon') {
  let templates = iconTemplates.get(doc);
  if (!templates) {
    templates = new Map();
    iconTemplates.set(doc, templates);
  }
  const key = name + '|' + css;
  let template = templates.get(key);
  if (!template) {
    template = doc.createElementNS(SVG_NS, 'svg');
    template.setAttribute('class', css);
    template.setAttribute('viewBox', '0 0 24 24');
    template.setAttribute('aria-hidden', 'true');
    const use = doc.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', './assets/icons.svg#' + name);
    template.append(use);
    templates.set(key, template);
  }
  return template.cloneNode(true);
}

function badgeNode(doc, text, tone = 'muted') {
  const span = doc.createElement('span');
  span.className = 'badge ' + tone;
  span.textContent = text;
  return span;
}

function fillLightRow(doc, button, row) {
  const { id, name, version, badges: b } = row;
  button.className = 'list-row module-row module-row-lightweight';
  button.dataset.rowRuntime = b.state;
  button.dataset.action = 'module-detail';
  button.dataset.id = id;
  button.dataset.key = id;
  const symbol = doc.createElement('span');
  symbol.className = 'row-symbol';
  symbol.append(iconNode(doc, 'layers'));
  const copy = doc.createElement('span');
  copy.className = 'row-copy';
  const strong = doc.createElement('strong');
  strong.title = name;
  strong.textContent = name;
  const small = doc.createElement('small');
  small.textContent = version ? id + ' · ' + version : id;
  const meta = doc.createElement('span');
  meta.className = 'module-meta';
  if (b.pending) meta.append(badgeNode(doc, b.pending));
  if (b.framework) meta.append(badgeNode(doc, b.framework, b.frameworkTone));
  const runtime = doc.createElement('span');
  runtime.dataset.key = 'runtime-status';
  runtime.dataset.runtimeState = b.state;
  runtime.append(badgeNode(doc, b.label, b.tone));
  meta.append(runtime);
  copy.append(strong, small, meta);
  button.replaceChildren(symbol, copy, iconNode(doc, 'chevron-right', 'icon chevron'));
  renderedRows.set(button, row);
}

function createLightRow(doc, row) {
  const button = doc.createElement('button');
  button.type = 'button';
  fillLightRow(doc, button, row);
  return button;
}

// The bridge creates fresh objects on refresh. Compare the fields rendered by
// rowCopy and fillLightRow, including localized labels and badge colors.
function sameRow(a, b) {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id || a.name !== b.name || a.version !== b.version) return false;
  const x = a.badges, y = b.badges;
  return x.pending === y.pending && x.framework === y.framework && x.frameworkTone === y.frameworkTone &&
    x.state === y.state && x.label === y.label && x.tone === y.tone;
}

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
  if (!sameRow(card.row, row)) {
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
// the off-screen cards, then grow the batch on later display frames to reach
// the full list in a few refresh cycles. Every matching row is still mounted
// for keyboard navigation and native find; no fixed row height is assumed.
const ROW_BATCH = 24;
const ROW_BATCH_MAX = 128;
const CACHED_BATCH = 64;
const lists = new WeakMap();

export function renderModuleList(element, view, { eager = false, onError } = {}) {
  let state = lists.get(element);
  if (!state) {
    state = { rows: [], visible: 0, next: undefined, batch: ROW_BATCH, heading: undefined, emptyLabel: undefined,
      cache: new Map(), useCache: true, headingEl: null, listEl: null, emptyEl: null };
    lists.set(element, state);
  }
  const large = (view.totalRows ?? view.rows?.length ?? 0) > ROW_CACHE_LIMIT;
  if (view.rows && !(large && state.useCache) && (!eager || state.visible === view.rows.length) &&
      state.heading === view.heading && state.emptyLabel === view.emptyLabel &&
      view.rows.length === state.rows.length && view.rows.every((row, i) => sameRow(row, state.rows[i]))) return;
  if (state.next !== undefined) cancelAnimationFrame(state.next);
  state.next = undefined;
  state.batch = ROW_BATCH;
  if (!view.rows) {
    state.rows = [];
    state.heading = undefined;
    state.emptyLabel = undefined;
    state.visible = 0;
    state.cache.clear();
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
  state.batch = ROW_BATCH;
  state.visible = eager ? rows.length : Math.min(rows.length, Math.max(ROW_BATCH, prefix, focused + 1));
  const doc = element.ownerDocument;
  // Once the list outgrows the cache or has ambiguous keys, stay lightweight.
  // Do not allocate an ID set for a large snapshot on every keystroke.
  if (state.useCache && (large || new Set(rows.map(row => row.id)).size !== rows.length)) {
    state.useCache = false;
    state.cache.clear();
    state.listEl?.remove();
    state.listEl = null;
  }

  // Both row types share the same heading and empty state. Update them once
  // per view, including when a different query also produces zero matches.
  if (state.headingEl?.parentNode !== element) {
    const heading = doc.createElement('p');
    heading.className = 'supporting';
    heading.setAttribute('role', 'status');
    element.replaceChildren(heading);
    state.headingEl = heading;
  }
  if (state.headingEl.textContent !== String(view.heading ?? '')) state.headingEl.textContent = view.heading ?? '';
  if (!rows.length) {
    state.listEl?.remove();
    state.listEl = null;
    if (state.emptyEl?.parentNode !== element) {
      const empty = doc.createElement('div');
      empty.className = 'empty-state';
      empty.append(iconNode(doc, 'boxes'), doc.createElement('p'));
      element.append(empty);
      state.emptyEl = empty;
    }
    state.emptyEl.querySelector('p').textContent = view.emptyLabel ?? '';
    return;
  }
  state.emptyEl?.remove();
  state.emptyEl = null;
  if (state.listEl?.parentNode !== element) {
    state.listEl = doc.createElement('div');
    state.listEl.className = 'row-list';
    element.append(state.listEl);
  }
  const list = state.listEl;
  function appendBatch(start) {
    if (start >= state.visible) return;
    const fragment = doc.createDocumentFragment();
    for (let i = start; i < state.visible; i++) {
      fragment.append(state.useCache ? cachedModuleRow(doc, state.cache, rows[i]) : createLightRow(doc, rows[i]));
    }
    list.append(fragment);
  }

  // A new query or snapshot can change existing rows. Later frames only
  // append the next batch, without copying or scanning the painted prefix.
  function reconcile() {
    if (!list.childElementCount) return appendBatch(0);
    if (state.useCache) {
      const desired = new Set();
      for (let i = 0; i < state.visible; i++) desired.add(cachedModuleRow(doc, state.cache, rows[i]));
      for (const child of Array.from(list.children)) {
        if (!desired.has(child)) child.remove();
      }
      let index = 0;
      for (const node of desired) {
        if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null);
        index++;
      }
      return;
    }
    let keep = 0;
    while (keep < list.childElementCount && keep < state.visible) {
      const node = list.children[keep];
      const row = rows[keep];
      if (node.dataset.id !== row.id) break;
      if (!sameRow(renderedRows.get(node), row)) fillLightRow(doc, node, row);
      keep++;
    }
    while (list.childElementCount > keep) list.lastElementChild.remove();
    appendBatch(keep);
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
        while (cachedEnd < end && sameRow(state.cache.get(rows[cachedEnd].id)?.row, rows[cachedEnd])) cachedEnd++;
      }
      const start = state.visible;
      const batch = Math.min(ROW_BATCH_MAX, state.batch);
      state.visible = Math.min(rows.length, Math.max(cachedEnd, start + batch));
      state.batch = Math.min(ROW_BATCH_MAX, batch * 2);
      appendBatch(start);
      if (state.visible < rows.length) state.next = requestAnimationFrame(fill);
      else list.setAttribute('aria-busy', 'false');
    } catch (error) {
      if (onError) onError(error);
      else throw error;
    }
  }
  const busy = String(state.visible < rows.length);
  if (list.getAttribute('aria-busy') !== busy) list.setAttribute('aria-busy', busy);
  reconcile();
  if (focused >= 0 && doc.activeElement !== list.children[focused]) {
    list.children[focused]?.focus({ preventScroll: true });
  }
  if (state.visible < rows.length) {
    state.next = requestAnimationFrame(() => {
      state.next = element.isConnected ? requestAnimationFrame(fill) : undefined;
    });
  }
}
