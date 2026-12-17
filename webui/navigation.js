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
    get savedScrollTop() {
      return (current.view === 'module' ? moduleScroll : scroll).get(routeKey(current)) || 0;
    },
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

// Touch navigation uses the same route and scroll restoration as the dock.
export function installTabSwipe(scroller, navigation, blocked) {
  // Cards and disclosure summaries are valid swipe surfaces. Leave real
  // editors, switches, sliders and selectable terminal text to the browser.
  const reserved = 'input, textarea, select, pre, [contenteditable], [role="switch"], [role="slider"], md-switch';
  let gesture, transition, swipeClickUntil = 0;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const clear = () => { gesture = undefined; };
  scroller.addEventListener('touchstart', event => {
    clear();
    swipeClickUntil = 0;
    if (event.touches.length !== 1 || navigation.route.view || blocked() || event.target.closest(reserved)) return;
    const { identifier, clientX, clientY } = event.touches[0];
    // Leave the system Back gesture alone at either physical edge.
    const width = scroller.ownerDocument.documentElement.clientWidth;
    if (clientX < 24 || clientX > width - 24) return;
    gesture = { identifier, x: clientX, y: clientY, at: event.timeStamp,
      route: navigation.route, scrollTop: scroller.scrollTop };
  }, { passive: true });
  scroller.addEventListener('touchmove', event => {
    if (!gesture) return;
    if (event.touches.length !== 1) return clear();
    const { clientX, clientY } = event.touches[0];
    const dx = Math.abs(clientX - gesture.x), dy = Math.abs(clientY - gesture.y);
    if (dy > 12 && dy >= dx) clear();
  }, { passive: true });
  scroller.addEventListener('touchcancel', clear, { passive: true });
  scroller.addEventListener('touchend', event => {
    const start = gesture;
    clear();
    if (!start || event.touches.length || navigation.route !== start.route || blocked() ||
      Math.abs(start.scrollTop - scroller.scrollTop) > 4 || event.timeStamp - start.at > 750) return;
    const touch = Array.from(event.changedTouches).find(touch => touch.identifier === start.identifier);
    if (!touch) return;
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    if (Math.abs(dx) < 72 || Math.abs(dx) < 1.6 * Math.abs(dy)) return;
    const direction = scroller.ownerDocument.documentElement.dir === 'rtl' ? -1 : 1;
    const index = TABS.findIndex(tab => tab.id === start.route.tab);
    const next = TABS[index + (dx < 0 ? direction : -direction)];
    if (!next) return;
    // Only suppress a compatibility click from this gesture. The next
    // touch is independent, and keyboard and mouse clicks still work.
    swipeClickUntil = performance.now() + 450;
    navigation.tab(next.id);
    if (navigation.route.tab !== next.id) return;
    transition?.cancel();
    if (reducedMotion.matches || scroller.ownerDocument.documentElement.dataset.motion === 'reduced') return;
    const content = scroller.querySelector('#page-content');
    const offset = dx < 0 ? 28 : -28;
    transition = content?.animate?.([
      { transform: `translateX(${offset}px)`, opacity: .78 },
      { transform: 'translateX(0)', opacity: 1 },
    ], { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' });
  }, { passive: true });
  scroller.addEventListener('click', event => {
    if (performance.now() >= swipeClickUntil || event.detail === 0 ||
      event.sourceCapabilities?.firesTouchEvents === false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}

// Native scrolling stays in the workspace. Only the page stretches at its edges.
export function installEdgeStretch(scroller) {
  const page = scroller.querySelector('.page');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const reduceMotion = () => reduced.matches || scroller.ownerDocument?.documentElement?.dataset.motion === 'reduced';
  let lastY = null;
  let pull = 0;
  let pageHeight = 1;
  let topEdge = false;
  let painted = false;
  let frame;
  const cancelPaint = () => {
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    frame = undefined;
  };
  function paint() {
    frame = undefined;
    if (!pull || reduceMotion()) return release();
    // Read once per gesture before the first write. No style mutations
    // between touch events that land in the same display frame.
    if (!painted) {
      pageHeight = Math.max(page.offsetHeight, 1);
      page.style.transition = 'none';
      painted = true;
    }
    const origin = topEdge ? 'center bottom' : 'center top';
    if (page.style.transformOrigin !== origin) page.style.transformOrigin = origin;
    const distance = 32 * pull / (pull + 80);
    page.style.transform = 'scaleY(' + (1 - distance / pageHeight) + ')';
  }
  function release() {
    lastY = null;
    cancelPaint();
    pull = 0;
    if (!painted) return;
    painted = false;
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
    topEdge = top;
    pull = Math.min(180, pull + Math.abs(delta));
    if (frame === undefined) frame = requestAnimationFrame(paint);
  }, { passive: true });
  for (const type of ['touchend', 'touchcancel']) scroller.addEventListener(type, release, { passive: true });
  return () => {
    lastY = null;
    cancelPaint();
    pull = 0;
    if (!painted && !page.style.transition) return;
    painted = false;
    page.style.transition = '';
    page.style.transform = '';
    page.style.transformOrigin = '';
  };
}
