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

function iconNode(doc, name, css = 'icon') {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', css);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = doc.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', './assets/icons.svg#' + name);
  svg.append(use);
  return svg;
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
      cache: new Map(), useCache: true, lightweight: false, mode: null, headingEl: null, listEl: null, emptyEl: null,
      paintedRowsRef: null, paintedCount: 0 };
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
    state.paintedRowsRef = null;
    state.paintedCount = 0;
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
      state.paintedRowsRef = null;
      state.paintedCount = 0;
    }
    let heading = state.headingEl;
    if (!heading || heading.parentNode !== element) {
      heading = doc.createElement('p');
      heading.className = 'supporting';
      heading.setAttribute('role', 'status');
      element.append(heading);
      state.headingEl = heading;
    }
    if (heading.textContent !== String(view.heading ?? '')) heading.textContent = view.heading ?? '';
    if (!rows.length) {
      state.listEl?.remove();
      state.listEl = null;
      state.paintedRowsRef = null;
      state.paintedCount = 0;
      if (!state.emptyEl || state.emptyEl.parentNode !== element) {
        const empty = doc.createElement('div');
        empty.className = 'empty-state';
        empty.append(iconNode(doc, 'boxes'));
        const label = doc.createElement('p');
        label.textContent = view.emptyLabel ?? '';
        empty.append(label);
        element.append(empty);
        state.emptyEl = empty;
      } else {
        const label = state.emptyEl.querySelector('p');
        if (label) label.textContent = view.emptyLabel ?? '';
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
      state.paintedRowsRef = null;
      state.paintedCount = 0;
    }
    const target = state.visible === rows.length ? rows : rows.slice(0, state.visible);
    const busy = String(target.length < rows.length);
    if (list.getAttribute('aria-busy') !== busy) list.setAttribute('aria-busy', busy);
    const active = doc.activeElement;
    const activeRow = active && active.matches?.('[data-action="module-detail"]') && element.contains(active) ? active : null;
    if (state.paintedRowsRef === rows && state.paintedCount === list.children.length && state.paintedCount <= target.length) {
      if (target.length > state.paintedCount) {
        const fragment = doc.createDocumentFragment();
        for (let index = state.paintedCount; index < target.length; index++) fragment.append(createLightRow(doc, target[index]));
        list.append(fragment);
      }
    } else {
      let keep = 0;
      while (keep < list.children.length && keep < target.length) {
        const node = list.children[keep];
        const row = target[keep];
        if (node.dataset.id !== row.id) break;
        if (renderedRows.get(node) !== row) fillLightRow(doc, node, row);
        keep++;
      }
      while (list.children.length > keep) list.lastElementChild.remove();
      if (keep < target.length) {
        const fragment = doc.createDocumentFragment();
        for (let index = keep; index < target.length; index++) fragment.append(createLightRow(doc, target[index]));
        list.append(fragment);
      }
    }
    state.paintedRowsRef = rows;
    state.paintedCount = target.length;
    if (activeRow && !element.contains(activeRow)) {
      for (const child of list.children) {
        if (child.dataset.id === activeRow.dataset.id) { child.focus({ preventScroll: true }); break; }
      }
    }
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
