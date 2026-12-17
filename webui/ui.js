// SPDX-License-Identifier: MIT
// Material layout primitives adapted from YukiZygisk / KOWX712/ksu-webui-demo.
import { getTranslations, isRtlLanguage } from './i18n.js';
import { getMessages } from './messages.js';

let language = 'en';
let activeMessages;
let activeTranslations;
const nestedLabels = new Map();
export function getLanguage() { return language; }
export function setLanguage(value) {
  if (language !== value || !activeTranslations) {
    language = value;
    // Switch both catalogs and discard the previous language's resolved labels.
    activeTranslations = getTranslations(language);
    activeMessages = getMessages(language);
    nestedLabels.clear();
  }
  const root = document.documentElement;
  const direction = isRtlLanguage(value) ? 'rtl' : 'ltr';
  if (root.lang !== value) root.lang = value;
  if (root.dir !== direction) root.dir = direction;
}
function lookupNestedLabel(key) {
  const cached = nestedLabels.get(key);
  if (cached !== undefined) return cached;
  activeTranslations ??= getTranslations(language);
  const label = key.split('.').reduce((value, part) => value?.[part], activeTranslations);
  // Only known catalog entries are cached, never unknown keys or substitutions.
  if (typeof label === 'string') nestedLabels.set(key, label);
  return label;
}
export function t(key, values = {}) {
  activeMessages ??= getMessages(language);
  const result = String(activeMessages?.[key] ?? lookupNestedLabel(key) ?? key);
  // Most labels contain no placeholders.
  return result.includes('{') ? result.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? `{${name}}`)) : result;
}
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
export const e = escapeHtml;
export function icon(name, className = '', slot = '') {
  return `<svg class="icon ${e(className)}" viewBox="0 0 24 24" aria-hidden="true"${slot ? ` slot="${e(slot)}"` : ''}><use href="./assets/icons.svg#${e(name)}"></use></svg>`;
}
export function attrs(values = {}) {
  return Object.entries(values).filter(([, value]) => value !== undefined && value !== false)
    .map(([key, value]) => `${key}="${e(value === true ? '' : value)}"`).join(' ');
}
export function iconButton(action, symbol, label, data = {}) {
  return `<md-icon-button ${attrs({ 'data-action': action, 'aria-label': label, title: label, ...data })}>${icon(symbol)}</md-icon-button>`;
}
export function button(action, label, data = {}, variant = 'tonal', symbol = '') {
  const tag = variant === 'filled' ? 'md-filled-button' : variant === 'text' ? 'md-text-button' : 'md-filled-tonal-button';
  return `<${tag} ${attrs({ 'data-action': action, ...data })}>${symbol ? icon(symbol, '', 'icon') : ''}${e(label)}</${tag}>`;
}
export function row({ title, subtitle = '', symbol = '', action = '', data = {}, trailing = '', key = '', disabled = false }) {
  const tag = action ? 'button' : 'div';
  return `<${tag} class="list-row" ${attrs({ type: action ? 'button' : undefined, 'data-key': key || undefined, 'data-action': action || undefined, disabled, ...data })}>
    ${symbol ? `<span class="row-symbol">${icon(symbol)}</span>` : ''}
    <span class="row-copy"><strong>${e(title)}</strong>${subtitle ? `<small>${e(subtitle)}</small>` : ''}</span>
    ${trailing || (action ? icon('chevron-right', 'chevron') : '')}${action ? '<md-ripple></md-ripple>' : ''}</${tag}>`;
}
export function section(title, body, { action = '', key = '', className = '' } = {}) {
  return `<section class="section ${e(className)}" ${attrs({ 'data-key': key || undefined })}><div class="section-heading"><h2>${e(title)}</h2>${action}</div>${body}</section>`;
}
export function info(items) {
  return `<dl class="info-list">${items.map(([label, value, code]) => `<div data-key="${e(label)}"><dt>${e(label)}</dt><dd>${code ? `<code dir="ltr">${e(value ?? '—')}</code>` : e(value ?? '—')}</dd></div>`).join('')}</dl>`;
}
export function badge(label, tone = 'muted') { return `<span class="badge ${e(tone)}">${e(label)}</span>`; }
export function empty(label = t('ui.empty'), symbol = 'boxes') { return `<div class="empty-state">${icon(symbol)}<p>${e(label)}</p></div>`; }
export function notice(title, body = '', tone = '', extra = '') {
  return `<div class="notice ${e(tone)}" role="${tone === 'danger' ? 'alert' : 'status'}">${icon(tone === 'danger' ? 'circle-alert' : 'info')}<div><strong>${e(title)}</strong>${body ? `<p>${e(body)}</p>` : ''}${extra}</div></div>`;
}
export function resourceState(resource, key) {
  if (resource.error) return `<div data-key="resource-${e(key)}">${notice(t('ui.readFailed'), `${resource.error}${resource.ready ? ` · ${t('ui.stale')}` : ''}`, 'danger', button('retry-resource', t('ui.retry'), { 'data-resource': key }, 'text'))}</div>`;
  if (!resource.ready) return `<div class="loading-state" data-key="resource-${e(key)}" role="status">${icon('loader-circle', 'spinning')} ${e(t('ui.loading'))}</div>`;
  return '';
}
export function modeLabel(mode) {
  return ({ auto: t('modules.modeAuto'), overlay: 'OverlayFS', overlayfs: 'OverlayFS', magic: 'Magic Mount', kasumi: 'Kasumi Next', none: t('modules.modeNone'), native: t('ui.nativePayload'), hide: t('ui.hide') })[mode] || mode || t('ui.unknown');
}
export function search(field, value, placeholder) {
  return `<label class="search-field" data-key="search-${e(field)}">${icon('search')}<input type="search" data-field="${e(field)}" value="${e(value)}" placeholder="${e(placeholder)}" aria-label="${e(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
}
export function radioOptions(options, selected, name = 'value') {
  return `<div class="radio-list">${options.map(option => `<label class="radio-option"><span class="row-copy"><strong>${e(option.label)}</strong>${option.description ? `<small>${e(option.description)}</small>` : ''}</span><input type="radio" name="${e(name)}" value="${e(option.value)}" ${String(option.value) === String(selected) ? 'checked' : ''} ${option.disabled ? 'disabled' : ''}></label>`).join('')}</div>`;
}
export function textField(label, value, { name = 'value', type = 'text', hint = '', required = true, placeholder = '' } = {}) {
  return `<label class="text-field"><span>${e(label)}</span><input ${attrs({ name, value, type, required, placeholder, autocomplete: 'off', spellcheck: 'false', dir: 'auto' })}>${hint ? `<small>${e(hint)}</small>` : ''}</label>`;
}

// Patch light DOM in place. Search inputs, disclosure state and custom-element
// instances survive telemetry updates; dialog drafts live outside this tree.
const renderedMarkup = new WeakMap();
const renderedRegions = new WeakMap();
function clearRendered(node) {
  renderedMarkup.delete(node);
  renderedRegions.delete(node);
}
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function tagEnd(markup, start) {
  let quote = '';
  for (let index = start; index < markup.length; index++) {
    const char = markup[index];
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === '>') return index;
  }
  return -1;
}
function tagNameAt(markup, start) {
  let end = start;
  while (end < markup.length && /[A-Za-z0-9:-]/.test(markup[end])) end++;
  return markup.slice(start, end).toLowerCase();
}
// Split generated, balanced markup into complete top-level nodes. Any
// unexpected input returns null and uses the browser parser for the whole page.
function splitTopLevel(markup) {
  const chunks = [];
  let index = 0;
  while (index < markup.length) {
    if (markup[index] !== '<') {
      const next = markup.indexOf('<', index);
      const end = next === -1 ? markup.length : next;
      chunks.push(markup.slice(index, end));
      index = end;
      continue;
    }
    if (markup.startsWith('<!--', index)) {
      const end = markup.indexOf('-->', index + 4);
      if (end === -1) return null;
      chunks.push(markup.slice(index, end + 3));
      index = end + 3;
      continue;
    }
    if (markup[index + 1] === '/') return null;
    const start = index;
    const end = tagEnd(markup, index + 1);
    if (end === -1) return null;
    const tagName = tagNameAt(markup, index + 1);
    index = end + 1;
    if (markup[end - 1] === '/' || voidTags.has(tagName)) {
      chunks.push(markup.slice(start, index));
      continue;
    }
    let depth = 1;
    while (depth > 0) {
      const nextTag = markup.indexOf('<', index);
      if (nextTag === -1) return null;
      if (markup.startsWith('<!--', nextTag)) {
        const commentEnd = markup.indexOf('-->', nextTag + 4);
        if (commentEnd === -1) return null;
        index = commentEnd + 3;
        continue;
      }
      const close = tagEnd(markup, nextTag + 1);
      if (close === -1) return null;
      if (markup[nextTag + 1] === '/') depth--;
      else {
        const name = tagNameAt(markup, nextTag + 1);
        if (!name) return null;
        if (markup[close - 1] !== '/' && !voidTags.has(name)) depth++;
      }
      index = close + 1;
    }
    chunks.push(markup.slice(start, index));
  }
  return chunks;
}
function nodeKey(node) { return node.nodeType === 1 ? node.getAttribute('data-key') || node.id : ''; }
function sameKind(a, b) { return a.nodeType === b.nodeType && a.nodeName === b.nodeName && nodeKey(a) === nodeKey(b); }
function reconcile(oldNode, newNode) {
  if (oldNode.nodeType !== 1) {
    if (oldNode.nodeValue !== newNode.nodeValue) oldNode.nodeValue = newNode.nodeValue;
    return;
  }
  const activeInput = oldNode === document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(oldNode.tagName);
  if (oldNode.tagName === 'INPUT' && !activeInput && oldNode.value !== newNode.value) oldNode.value = newNode.value;
  if (oldNode.tagName === 'MD-SWITCH') {
    const selected = newNode.hasAttribute('selected');
    if (oldNode.selected !== selected) oldNode.selected = selected;
  }
  // A parent refresh can replace independently patched search results.
  clearRendered(oldNode);
  // Unchanged subtrees exit before attribute writes, child walks and SVG/ripple
  // reconciliation. Inputs and switches were synchronized above.
  if (typeof oldNode.isEqualNode === 'function' && oldNode.isEqualNode(newNode)) return;
  const oldAttributes = oldNode.attributes;
  for (let i = oldAttributes.length - 1; i >= 0; i--) {
    const name = oldAttributes[i].name;
    if (!newNode.hasAttribute(name) && !(name === 'open' && oldNode.tagName === 'DETAILS')) oldNode.removeAttribute(name);
  }
  const newAttributes = newNode.attributes;
  for (let i = 0; i < newAttributes.length; i++) {
    const { name, value } = newAttributes[i];
    if (activeInput && name === 'value') continue;
    if (oldNode.getAttribute(name) !== value) oldNode.setAttribute(name, value);
  }
  // Child DOM within a declared island belongs to its dedicated renderer.
  if (!newNode.hasAttribute('data-webui-island')) morphChildren(oldNode, newNode);
}
function morphChildren(parent, desired, first = parent.firstChild, stop = null) {
  if (first === stop && desired.nodeType === 11) {
    // An empty region needs no diff: move the inert template's detached nodes
    // into place in one operation, without cloning freshly parsed subtrees.
    if (desired.firstChild) parent.insertBefore(desired, stop);
    return;
  }
  let cursor = first;
  let keyed = null;
  let consumed = null;
  for (let next = desired.firstChild, following; next; next = following) {
    following = next.nextSibling;
    let match = cursor !== stop ? cursor : null;
    if (!match || !sameKind(match, next)) {
      const key = nodeKey(next);
      match = null;
      if (key && cursor && cursor !== stop) {
        // Fast path for unchanged order does not build an index. When rows move,
        // index only the remaining siblings; already placed nodes are not candidates.
        if (!keyed) {
          keyed = new Map();
          consumed = new WeakSet();
          for (let child = cursor; child && child !== stop; child = child.nextSibling) {
            const childKey = nodeKey(child);
            if (!childKey) continue;
            const kind = child.nodeName + '\0' + childKey;
            const bucket = keyed.get(kind);
            if (bucket) bucket.nodes.push(child);
            else keyed.set(kind, { nodes: [child], offset: 0 });
          }
        }
        const bucket = keyed.get(next.nodeName + '\0' + key);
        if (bucket) {
          while (bucket.offset < bucket.nodes.length && consumed.has(bucket.nodes[bucket.offset])) bucket.offset++;
          match = bucket.nodes[bucket.offset++] ?? null;
        }
      }
      if (match) parent.insertBefore(match, cursor);
      else {
        parent.insertBefore(next, cursor);
        continue;
      }
    }
    if (consumed) consumed.add(match);
    reconcile(match, next);
    cursor = match.nextSibling;
  }
  while (cursor && cursor !== stop) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}
// For sparse telemetry updates, skip large stable islands between changes.
// Only reconcile positionally after the browser confirms the changed roots
// still match. Insertions, moves and parser normalization use the regular diff.
function patchSparseRegions(element, before, after, start, end) {
  if (before.length !== after.length) return false;
  const spans = [];
  let from = start, last = start;
  for (let index = start + 1; index < end; index++) {
    if (before[index] === after[index]) continue;
    let gap = 0;
    for (let stable = last + 1; stable < index; stable++) {
      if (after[stable].startsWith('<')) gap += after[stable].length;
    }
    if (gap >= 384) {
      spans.push([from, last + 1]);
      if (spans.length >= 4) return false;
      from = index;
    }
    last = index;
  }
  if (!spans.length) return false;
  spans.push([from, end]);
  let expected = 0;
  let markup = '';
  for (const [left, right] of spans) {
    // Avoid joining loose text at span boundaries into a single DOM node.
    if (!after[left].startsWith('<') || !after[right - 1].startsWith('<')) return false;
    markup += after.slice(left, right).join('');
    expected += right - left;
  }
  const template = document.createElement('template');
  template.innerHTML = markup;
  if (template.content.childNodes.length !== expected) return false;
  const updates = [];
  let next = template.content.firstChild;
  for (const [left, right] of spans) {
    for (let index = left; index < right; index++, next = next.nextSibling) {
      const current = element.childNodes[index];
      if (!sameKind(current, next)) return false;
      if (before[index] !== after[index]) updates.push([current, next]);
    }
  }
  for (const [current, next] of updates) reconcile(current, next);
  return true;
}
export function invalidatePatchedHtml(element) {
  clearRendered(element);
}
// Opt in only for small, trusted, repeatedly used shell fragments, such as
// ordinary dialog buttons. Cache inert DOM, never an attached node or a draft.
const shellTemplates = new WeakMap();
function parseRegion(element, markup, reuse) {
  const owner = element.ownerDocument ?? document;
  const cacheable = reuse && markup.length <= 1024;
  let cache = cacheable ? shellTemplates.get(owner) : undefined;
  if (cache?.has(markup)) {
    const content = cache.get(markup);
    cache.delete(markup);
    cache.set(markup, content);
    return content.cloneNode(true);
  }
  const template = owner.createElement('template');
  template.innerHTML = markup;
  if (cacheable) {
    if (!cache) shellTemplates.set(owner, cache = new Map());
    if (cache.size === 8) cache.delete(cache.keys().next().value);
    cache.set(markup, template.content.cloneNode(true));
  }
  return template.content;
}
export function patchHtml(element, markup, skipUnchanged = false, reuseShell = false) {
  if (skipUnchanged && renderedMarkup.get(element) === markup) return;
  const previous = skipUnchanged ? renderedRegions.get(element) : undefined;
  const chunks = skipUnchanged ? splitTopLevel(markup) : null;
  let patched = false;
  if (previous?.chunks && chunks && previous.chunks.length === element.childNodes.length) {
    const before = previous.chunks;
    const max = Math.min(before.length, chunks.length);
    let prefix = 0;
    while (prefix < max && before[prefix] === chunks[prefix]) prefix++;
    let suffix = 0;
    while (suffix < max - prefix && before[before.length - 1 - suffix] === chunks[chunks.length - 1 - suffix]) suffix++;
    if (patchSparseRegions(element, before, chunks, prefix, chunks.length - suffix)) {
      patched = true;
    } else if (prefix + suffix > 0) {
      // Only the changed middle region is parsed. Unchanged top-level sections
      // keep their DOM nodes without a template parse, attribute sync or walk.
      const middle = chunks.slice(prefix, chunks.length - suffix).join('');
      const start = prefix < before.length ? element.childNodes[prefix] : null;
      const stop = suffix ? element.childNodes[before.length - suffix] : null;
      if (middle) {
        morphChildren(element, parseRegion(element, middle, reuseShell), start, stop);
      } else {
        let cursor = start;
        while (cursor && cursor !== stop) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
      }
      patched = true;
    }
  }
  if (!patched) {
    morphChildren(element, parseRegion(element, markup, reuseShell));
  }
  if (skipUnchanged) {
    renderedMarkup.set(element, markup);
    renderedRegions.set(element, { chunks });
  } else clearRendered(element);
}
