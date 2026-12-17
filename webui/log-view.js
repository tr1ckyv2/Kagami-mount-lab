// SPDX-License-Identifier: MIT
import { e, patchHtml, invalidatePatchedHtml } from './ui.js';

// Keep the existing 100-line containment blocks. Slice the original text,
// not escaped HTML, so interactive filtering can bypass the HTML parser.
export function logChunks(text) {
  const chunks = [];
  let start = 0, lines = 0;
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', end + 1)) {
    if (++lines !== 100) continue;
    chunks.push({ text: text.slice(start, end + 1), lines });
    start = end + 1;
    lines = 0;
  }
  if (chunks.length && start < text.length) chunks.push({ text: text.slice(start), lines: lines + 1 });
  return chunks;
}

export function logMarkup(view) {
  if (view.markup === undefined) {
    const content = view.chunks.length
      ? view.chunks.map(chunk => `<span class="log-lines" style="--log-lines:${chunk.lines}">${e(chunk.text)}</span>`).join('')
      : e(view.text);
    view.markup = `<pre class="terminal" dir="ltr">${content}</pre>`;
  }
  return view.markup;
}

const renderedLog = new WeakMap();
export function patchLogSearch(element, view) {
  // The Logs surface exclusively owns this subtree. An unchanged view never
  // needs to traverse all visible and offscreen text blocks on refresh.
  if (renderedLog.get(element) === view) return;
  // The existing HTML path handles CR/NUL normalization and the parser's
  // special first-newline rule for <pre>. Empty states keep their markup.
  if (view.text === undefined || view.text.startsWith('\n') || /[\r\0]/.test(view.text)) {
    renderedLog.delete(element);
    return patchHtml(element, logMarkup(view), true);
  }
  invalidatePatchedHtml(element);
  const document = element.ownerDocument;
  let pre = element.firstChild;
  if (element.childNodes.length !== 1 || pre?.nodeName !== 'PRE' || pre.className !== 'terminal' || pre.dir !== 'ltr') {
    pre = document.createElement('pre');
    pre.className = 'terminal';
    pre.dir = 'ltr';
    element.replaceChildren(pre);
  }
  if (!view.chunks.length) {
    const node = pre.firstChild;
    if (pre.childNodes.length === 1 && node.nodeType === 3) {
      if (node.data !== view.text) node.data = view.text;
    } else {
      pre.textContent = view.text;
    }
    renderedLog.set(element, view);
    return;
  }
  let child = pre.firstChild;
  for (const chunk of view.chunks) {
    const next = child?.nextSibling;
    if (child?.nodeName !== 'SPAN' || child.className !== 'log-lines') {
      const span = document.createElement('span');
      span.className = 'log-lines';
      if (child) child.replaceWith(span);
      else pre.append(span);
      child = span;
    }
    const count = String(chunk.lines);
    if (child.style.getPropertyValue('--log-lines') !== count) child.style.setProperty('--log-lines', count);
    const node = child.firstChild;
    if (child.childNodes.length === 1 && node.nodeType === 3) {
      if (node.data !== chunk.text) node.data = chunk.text;
    } else {
      child.textContent = chunk.text;
    }
    child = next;
  }
  while (child) {
    const next = child.nextSibling;
    child.remove();
    child = next;
  }
  renderedLog.set(element, view);
}
