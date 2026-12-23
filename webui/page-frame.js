// SPDX-License-Identifier: MIT
import { html, nothing, render } from './assets/preact.js';
import { t } from './ui.js';

export function mountPageShell(app) {
  app.replaceChildren(); // Remove the static boot placeholder once.
  render(html`<nav class="side-nav" id="side-nav" aria-label="Kagami Mount Lab"><div class="side-brand"><span
    class="brand-mark" aria-hidden="true"></span><span class="side-brand-name">Kagami Mount Lab</span></div><div
    id="side-links" class="side-links"></div><div id="side-actions" class="side-actions"></div></nav><div
    class="menu-scrim" id="menu-scrim" data-action="close-menu" hidden></div><div class="workspace"><div
    class="page"></div></div>`, app);
}

const glyph = symbol => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use
  href=${'./assets/icons.svg#' + symbol}></use></svg>`;

export function renderPageFrame(frame, route, title, preview, loading, menuOpen = false) {
  const back = route.view ? t('ui.back') : '';
  const refresh = t('ui.refresh');
  const menu = t('nav.menu');
  // The route key lets Preact create a fresh viewport for the current route
  // while reusing the heading and its refresh button across renders.
  const routeKey = JSON.stringify([route.tab, route.view, route.id]);
  render(html`<header class="page-heading" id="page-heading"><button type="button" class="menu-button"
    data-action="menu" aria-label=${menu} title=${menu} aria-controls="side-nav"
    aria-expanded=${menuOpen ? 'true' : 'false'}>${glyph('menu')}</button>${back
    ? html`<md-icon-button data-action="back" aria-label=${back} title=${back}>${glyph('arrow-left')}</md-icon-button>`
    : nothing}<h1 id="page-title">${title}</h1>${preview
    ? html`<span class="preview-badge">${t('ui.preview')}</span>` : nothing}<md-icon-button
    data-action="refresh" aria-label=${refresh} title=${refresh} disabled=${loading}
    aria-busy=${loading ? 'true' : nothing}>${glyph('refresh-cw')}</md-icon-button></header><main
    key=${routeKey} id="page-content" tabindex="-1" aria-labelledby="page-title" data-page-tab=${route.tab}
    data-page-view=${route.view || nothing}></main>`, frame);
  return frame.querySelector('main');
}
