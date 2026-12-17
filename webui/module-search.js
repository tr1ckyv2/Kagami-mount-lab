// SPDX-License-Identifier: MIT
import { moduleResultsMarkup } from './pages.js';
import { invalidatePatchedHtml, patchHtml } from './ui.js';

const snapshots = new WeakMap();

export function resetModuleSearch(element) {
  if (element) snapshots.delete(element);
}

// The list is a flat sequence of keyed buttons, not a general purpose DOM
// diff. Keep the same CSS, focus, ripple, scroll and full-render fallback.
export function patchModuleSearch(element, view) {
  const { rows } = view;
  const keys = new Set(rows?.map(row => row.id));
  const safe = rows?.length && keys.size === rows.length && !keys.has('');
  function fallback() {
    snapshots.delete(element);
    patchHtml(element, moduleResultsMarkup(view), true);
    const [heading, list] = element.children;
    if (!safe || !list?.matches('.row-list') || list.children.length !== rows.length) return;
    const entries = new Map();
    for (let i = 0; i < rows.length; i++) {
      const { id, html } = rows[i], node = list.children[i];
      if (node.dataset.key !== id) return;
      entries.set(id, { node, html });
    }
    snapshots.set(element, { heading, list, entries });
  }
  const old = snapshots.get(element);
  if (!safe || !old || element.firstElementChild !== old.heading ||
      old.heading.nextElementSibling !== old.list || old.list.children.length !== old.entries.size) return fallback();

  const changed = rows.filter(row => old.entries.get(row.id)?.html !== row.html);
  const fresh = new Map();
  if (changed.length) {
    const template = element.ownerDocument.createElement('template');
    template.innerHTML = changed.map(row => row.html).join('');
    const children = [...template.content.children];
    if (children.length !== changed.length) return fallback();
    for (let i = 0; i < changed.length; i++) {
      const { id, html } = changed[i], node = children[i];
      if (node.dataset.key !== id) return fallback();
      fresh.set(id, { node, html });
    }
  }
  invalidatePatchedHtml(element);
  if (old.heading.textContent !== view.heading) old.heading.textContent = view.heading;
  for (const [id, entry] of old.entries) {
    if (!keys.has(id) || fresh.has(id)) entry.node.remove();
  }
  let cursor = old.list.firstElementChild;
  const entries = new Map();
  for (const { id } of rows) {
    const entry = fresh.get(id) || old.entries.get(id);
    if (entry.node !== cursor) old.list.insertBefore(entry.node, cursor);
    cursor = entry.node.nextElementSibling;
    entries.set(id, entry);
  }
  old.entries = entries;
}
