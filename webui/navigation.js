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

// Drag the side drawer with a horizontal finger gesture from anywhere.
// The drawer follows the finger like a system shade, then settles open or
// closed from the release position and speed.
export function installMenuSwipe(app, { open, close, blocked }) {
  // Cards and disclosure summaries are valid drag surfaces. Leave editors,
  // switches, sliders and selectable terminal text to the browser.
  const reserved = 'input, textarea, select, pre, [contenteditable], [role="switch"], [role="slider"], md-switch';
  const AXIS_LOCK = 10;
  const FLING = 0.35;
  let gesture, dragging = false, swipeClickUntil = 0;
  const clamp = value => Math.min(1, Math.max(0, value));
  const clear = () => { gesture = undefined; };
  function scrollsHorizontally(target) {
    for (let node = target; node && node !== app; node = node.parentElement) {
      if (node.scrollWidth <= node.clientWidth + 1) continue;
      const overflow = getComputedStyle(node).overflowX;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
    return false;
  }
  function beginDrag() {
    const doc = app.ownerDocument;
    const nav = doc.getElementById('side-nav');
    const scrim = doc.getElementById('menu-scrim');
    const width = nav?.offsetWidth || 300;
    gesture.nav = nav;
    gesture.scrim = scrim;
    gesture.width = width;
    gesture.span = width * 1.08;
    gesture.progress = gesture.wasOpen ? 1 : 0;
    gesture.samples = [];
    dragging = true;
    app.classList.add('menu-dragging');
  }
  function paint(progress) {
    const { nav, scrim, span, dir } = gesture;
    if (nav) nav.style.transform = 'translateX(' + (dir * (progress - 1) * span) + 'px)';
    if (scrim) scrim.style.opacity = String(progress);
  }
  function finish(openMenu) {
    const current = gesture;
    dragging = false;
    gesture = undefined;
    app.classList.remove('menu-dragging');
    if (current?.nav) current.nav.style.transform = '';
    if (current?.scrim) current.scrim.style.opacity = '';
    swipeClickUntil = performance.now() + 450;
    if (openMenu) open(); else close();
  }
  function releaseVelocity(start, endDx, endTime) {
    let oldest;
    for (const sample of start.samples || []) {
      if (endTime - sample.time <= 100) { oldest = sample; break; }
    }
    if (!oldest) return 0;
    const span = endTime - oldest.time;
    if (span <= 0) return 0;
    return (endDx - oldest.dx) / span;
  }
  app.addEventListener('touchstart', event => {
    clear();
    swipeClickUntil = 0;
    if (event.touches.length !== 1 || blocked() || event.target.closest(reserved)) return;
    const { identifier, clientX, clientY } = event.touches[0];
    const dir = app.ownerDocument.documentElement.dir === 'rtl' ? -1 : 1;
    gesture = { id: identifier, x: clientX, y: clientY, dir, time: event.timeStamp,
      wasOpen: app.classList.contains('menu-open') };
  }, { passive: true });
  app.addEventListener('touchmove', event => {
    if (!gesture) return;
    if (dragging) {
      if (event.touches.length !== 1) return finish(gesture.wasOpen);
      const touch = Array.from(event.touches).find(item => item.identifier === gesture.id);
      if (!touch) return;
      const dx = (touch.clientX - gesture.x) * gesture.dir;
      if (event.cancelable) event.preventDefault();
      const progress = clamp(gesture.progress + dx / gesture.width);
      gesture.samples.push({ time: event.timeStamp, dx });
      if (gesture.samples.length > 8) gesture.samples.shift();
      paint(progress);
      return;
    }
    if (event.touches.length !== 1) return clear();
    const touch = Array.from(event.touches).find(item => item.identifier === gesture.id);
    if (!touch) return;
    const dx = (touch.clientX - gesture.x) * gesture.dir;
    const dy = touch.clientY - gesture.y;
    if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return;
    // Vertical scroll wins. A closed drawer only opens and an open drawer
    // only closes, so a sideways drag never fights the page direction.
    if (Math.abs(dy) >= Math.abs(dx)) return clear();
    if (gesture.wasOpen ? dx > 0 : dx < 0) return clear();
    if (scrollsHorizontally(event.target)) return clear();
    const start = gesture;
    beginDrag();
    if (event.cancelable) event.preventDefault();
    const progress = clamp(start.progress + dx / start.width);
    gesture.samples.push({ time: event.timeStamp, dx });
    paint(progress);
  }, { passive: false });
  app.addEventListener('touchcancel', () => {
    if (dragging) finish(gesture.wasOpen); else clear();
  }, { passive: true });
  app.addEventListener('touchend', event => {
    if (!gesture) return;
    const start = gesture;
    if (!dragging) return clear();
    const touch = Array.from(event.changedTouches).find(item => item.identifier === start.id);
    if (!touch) return finish(start.wasOpen);
    const dx = (touch.clientX - start.x) * start.dir;
    const progress = clamp(start.progress + dx / start.width);
    const velocity = releaseVelocity(start, dx, event.timeStamp);
    // Moving more than 40% toward the other side, or a quick flick, decides.
    const threshold = start.wasOpen ? 0.6 : 0.4;
    const openMenu = velocity > FLING ? true : velocity < -FLING ? false : progress > threshold;
    finish(openMenu);
  }, { passive: true });
  app.addEventListener('click', event => {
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
