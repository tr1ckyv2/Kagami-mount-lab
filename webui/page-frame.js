// SPDX-License-Identifier: MIT
import { html, keyed, nothing, render } from './assets/material.js';
import { t } from './ui.js';

export function mountPageShell(app) {
  app.replaceChildren(); // Remove the static boot placeholder once.
  render(html`<nav class="side-nav" aria-label="Kagami Mount Lab"><div class="side-brand"><span
    class="brand-mark" aria-hidden="true"></span><span class="side-brand-name">Kagami Mount Lab</span></div><div
    id="side-links"></div></nav><div class="workspace"><div class="page"></div></div><nav
    class="bottom-nav" id="bottom-links" aria-label="Kagami Mount Lab"></nav>`, app);
}

const glyph = symbol => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use
  href=${'./assets/icons.svg#' + symbol}></use></svg>`;

export function renderPageFrame(frame, route, title, preview, loading) {
  const back = route.view ? t('ui.back') : '';
  const refresh = t('ui.refresh');
  // Lit owns the page frame and creates the viewport for the current route.
  // Each viewport's children remain owned by the existing card/form renderer.
  render(html`<header class="page-heading" id="page-heading">${back
    ? html`<md-icon-button data-action="back" aria-label=${back} title=${back}>${glyph('arrow-left')}</md-icon-button>`
    : nothing}<h1 id="page-title">${title}</h1>${preview
    ? html`<span class="preview-badge">${t('ui.preview')}</span>` : nothing}<md-icon-button
    data-action="refresh" aria-label=${refresh} title=${refresh} ?disabled=${loading}
    aria-busy=${loading ? 'true' : nothing}>${glyph('refresh-cw')}</md-icon-button></header>${keyed(
      JSON.stringify([route.tab, route.view, route.id]),
      html`<main id="page-content" tabindex="-1" aria-labelledby="page-title" data-page-tab=${route.tab}
        data-page-view=${route.view || nothing}></main>`
    )}`, frame);
  return frame.querySelector('main');
}
