// SPDX-License-Identifier: MIT
import { TABS, VIEW_PARENTS } from './pages.js';

export function createNavigation({ onRoute, onDialogBack }) {
  let pendingTab = null;
  let backing = false;
  const scroll = new Map();
  const moduleScroll = new Map();
  const moduleScrollLimit = 64;
  let scrollFrame;
  const routeKey = route => `${route.tab}/${route.view || ''}/${route.id || ''}`;
  const legacyTabs = { overview: 'status', config: 'settings', info: 'settings', logs: 'status' };
  const params = new URLSearchParams(location.search);
  let tab = legacyTabs[params.get('tab')] || params.get('tab') || 'status';
  if (!TABS.some(item => item.id === tab)) tab = 'status';
  let view = params.get('view') || ({ info: 'about', logs: 'logs' })[params.get('tab')] || '';
  if (!VIEW_PARENTS[view]) view = '';
  if (view) tab = VIEW_PARENTS[view];
  let current = { tab, view, id: view === 'module' ? params.get('id') || '' : '' };
  function url(route) {
    const target = new URL(location.href);
    target.searchParams.set('tab', route.tab);
    for (const name of ['view', 'id']) {
      if (route[name]) target.searchParams.set(name, route[name]); else target.searchParams.delete(name);
    }
    return target;
  }
  function entry(route, depth, dialog = false) { return { kagami: true, route, depth, dialog }; }
  history.scrollRestoration = 'manual';
  if (!history.state?.kagami) {
    const parent = { tab, view: '', id: '' };
    history.replaceState(entry(parent, 0), '', url(parent));
    if (view) history.pushState(entry(current, 1), '', url(current));
  }
  function publish(route) {
    const previous = current;
    const scroller = document.querySelector('.workspace');
    const key = routeKey(previous);
    if (key === routeKey(route)) {
      onRoute(current, false);
      return;
    }
    // A route we left before the restore frame never owned the scroll offset.
    if (scrollFrame === undefined) {
      const positions = previous.view === 'module' ? moduleScroll : scroll;
      positions.delete(key);
      positions.set(key, scroller?.scrollTop || 0);
      if (positions === moduleScroll && positions.size > moduleScrollLimit) positions.delete(positions.keys().next().value);
    } else {
      cancelAnimationFrame(scrollFrame);
    }
    current = route;
    onRoute(route, true);
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = undefined;
      if (current !== route) return;
      const saved = route.view === 'module' ? moduleScroll : scroll;
      scroller?.scrollTo({ top: saved.get(routeKey(route)) || 0, behavior: 'instant' });
    });
  }
  window.addEventListener('pagehide', () => {
    if (scrollFrame === undefined) return;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = undefined;
  });
  window.addEventListener('popstate', () => {
    backing = false;
    if (onDialogBack() === false) {
      history.pushState(entry(current, (history.state?.depth || 0) + 1, true), '', url(current));
      return;
    }
    if (pendingTab) {
      const route = { tab: pendingTab, view: '', id: '' };
      pendingTab = null;
      history.replaceState(entry(route, 0), '', url(route));
      publish(route);
      return;
    }
    const route = history.state?.kagami ? history.state.route : { tab: 'status', view: '', id: '' };
    publish(route);
  });
  return {
    get route() { return current; },
    tab(next) {
      if (backing || !TABS.some(item => item.id === next)) return;
      const depth = history.state?.depth || 0;
      if (!depth && !current.view && current.tab === next) return;
      if (depth) { backing = true; pendingTab = next; history.go(-depth); return; }
      const route = { tab: next, view: '', id: '' };
      history.replaceState(entry(route, 0), '', url(route));
      publish(route);
    },
    open(view, id = '') {
      if (backing || !VIEW_PARENTS[view]) return;
      const route = { tab: VIEW_PARENTS[view], view, id };
      history.pushState(entry(route, (history.state?.depth || 0) + 1), '', url(route));
      publish(route);
    },
    back() { if (!backing) { backing = true; history.back(); } },
    openDialog() { history.pushState(entry(current, (history.state?.depth || 0) + 1, true), '', url(current)); },
    recoverDialog() { if (history.state?.dialog) this.back(); },
  };
}

// Native scrolling stays in the workspace. Only the page stretches at its edges.
export function installEdgeStretch(scroller) {
  const page = scroller.querySelector('.page');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const reduceMotion = () => reduced.matches || scroller.ownerDocument?.documentElement?.dataset.motion === 'reduced';
  let lastY = null;
  let pull = 0;
  let pageHeight = 1;
  function release() {
    lastY = null;
    if (!pull) return;
    pull = 0;
    page.style.transition = reduceMotion() ? '' : 'transform 260ms cubic-bezier(.2,.8,.3,1)';
    page.style.transform = '';
  }
  scroller.addEventListener('touchstart', event => {
    release();
    if (event.touches.length === 1 && !reduceMotion() && !event.target.closest('textarea, pre, input, [contenteditable]')) {
      lastY = event.touches[0].clientY;
    }
  }, { passive: true });
  scroller.addEventListener('touchmove', event => {
    if (lastY === null) return;
    if (event.touches.length !== 1 || reduceMotion()) return release();
    const y = event.touches[0].clientY;
    const delta = y - lastY;
    lastY = y;
    if (!delta) return;
    const scrollTop = scroller.scrollTop;
    const top = delta > 0 && scrollTop <= 0;
    // The bottom dimensions can trigger layout. Only read them while pulling up.
    const bottom = delta < 0 && scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if (!top && !bottom) {
      if (pull) release();
      return;
    }
    if (!pull) pageHeight = Math.max(page.offsetHeight, 1);
    pull = Math.min(180, pull + Math.abs(delta));
    page.style.transition = 'none';
    page.style.transformOrigin = top ? 'center bottom' : 'center top';
    const distance = 32 * pull / (pull + 80);
    page.style.transform = 'scaleY(' + (1 - distance / pageHeight) + ')';
  }, { passive: true });
  for (const type of ['touchend', 'touchcancel']) scroller.addEventListener(type, release, { passive: true });
  return () => {
    lastY = null;
    if (!pull && !page.style.transition) return;
    pull = 0;
    page.style.transition = '';
    page.style.transform = '';
    page.style.transformOrigin = '';
  };
}
