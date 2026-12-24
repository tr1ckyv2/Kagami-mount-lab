import { previewHostsImport } from './hosts-import.js';
// SPDX-License-Identifier: MIT
import { trace, noteInteraction, observeFrames, suspendTrace, setSessionLogging, isSessionLogging } from './session-log.js';
import { cardClass } from './diagnostic-classes.js';
import { moduleFilters, savedViews, saveView, viewSettings } from './module-views.js';
import { projectGuide, readLocalHelp } from './offline-help.js';
import { renderModuleList } from './render-islands.js';
import { checkUpdates } from './updates.js';
// Kagami interface, adapted from YukiZygisk and KOWX712/ksu-webui-demo.
// Authors: KOWX712 and Anatdx.
import './controls.js';
import { html, nothing, render as renderTemplate } from './assets/preact.js';
import { backgroundController } from './background.js';
import { api, BUILTIN_PARTITIONS, getRuntimeMode } from './api.js';
import { enableEdgeToEdge, hasAsyncExec } from './assets/kernelsu.js';
import { LANGUAGE_OPTIONS } from './i18n.js';
import { renderLanguageOptions, scheduleLanguageOptions, renderThemeOptions } from './language-dialog.js';
import { mountPageShell, renderPageFrame } from './page-frame.js';
import { hasNativeSubpage, renderNativeSubpage, renderNativeError, renderDialog, radioFields, textInput, renderModulesLayout, hasNativePrimary, renderNativePrimary } from './preact-surfaces.js';
import { createFrameNotifier, createStore } from './state.js';
import { DNS_PROFILES } from './dns.js';
import { createNavigation, installEdgeStretch, installMenuSwipe } from './navigation.js';
import { supportReport } from './support-report.js';
import { bootReport } from './boot-report.js';
import { kernelDiagnosticSummary, kernelDiagnosticExport } from './kernel-diagnostics.js';
import { mountHealth } from './mount-health.js';
import { backendPreviewModes, importedModuleResult, MAX_BOOT_REVIEW_BYTES, moduleConflictSummary, mountReviewEvidence, mountReviewLabel } from './mount-review.js';
import { compareOfflineReports, MAX_REPORT_LENGTH, parseOfflineReport, redactOfflineComparison, redactOfflineReport } from './offline-report.js';
import { lkmErrorText, TABS, FIELDS, configReady, configValue, hostsKasumiReady, hostsScheduleHours, pageTitle, pageResources, moduleResultView, clearLogSearchIndex } from './pages.js';
import { defaultOriginalComm, normalizeRulePath, validateCamoRule, validatePropertyRule, validateWhiteoutPath } from './evasion.js';
import { validatePolicyUid, updatePolicyUid, POLICY_OWNER_LABELS } from './policy.js';
import { isDetectorPackage } from './presets.js';
import { t, getLanguage, setLanguage, modeLabel } from './ui.js';

function preference(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function storePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Host storage may be disabled. */ }
}
const renderUpdates = createFrameNotifier(render);
const store = createStore(api, () => { if (!document.hidden) renderUpdates.enqueue(); });
const state = store.state;
state.language = preference('kagami_static_language', 'en');
if (!LANGUAGE_OPTIONS.some(option => option.value === state.language)) state.language = 'en';
state.blur = preference('kagami_static_blur', 'on') !== 'off';
state.theme = preference('kagami_static_theme', 'system');
if (!['system', 'light', 'dark'].includes(state.theme)) state.theme = 'system';
state.contrast = preference('kagami_contrast', 'off') === 'on';
state.reducedMotion = preference('kagami_reduced_motion', 'off') === 'on';
const viewsKey = 'kagami_module_views';
try { state.savedModuleViews = savedViews(JSON.parse(preference(viewsKey, '[]'))); }
catch { state.savedModuleViews = []; }
state.moduleOrder = 'default';
const pinnedKey = 'kagami_pinned_version';
const savedPin = preference(pinnedKey, '');
state.pinnedVersion = /^v?\d+\.\d+\.\d+$/.test(savedPin) && savedPin.length < 25 ? savedPin : '';
state.preview = getRuntimeMode() === 'mock';
const ciWelcomeKey = 'kagami_ci_welcome_seen';
const ciTelegramChannel = 'tr1ckyscrappylab';
let ciWelcomeShown = false;
state.diagnosticOptIn = false;
state.diagnosticReady = false;
state.diagnosticBusy = false;
window.addEventListener('error', () => trace('script', 'error'));
window.addEventListener('unhandledrejection', () => trace('promise', 'error'));
const diagnosticHistoryKey = 'kagami_diagnostic_last_attempt';
try {
  state.diagnosticLast = JSON.parse(preference(diagnosticHistoryKey, 'null'));
} catch {
  state.diagnosticLast = null;
}
async function refreshDiagnosticLogging(requested) {
  if (state.preview || state.diagnosticBusy || state.diagnosticExport) return;
  state.diagnosticBusy = true;
  if (requested === false) setSessionLogging(false);
  if (requested !== undefined) render();
  try {
    const prior = state.diagnosticOptIn;
    const enabled = await api.diagnosticLogging(requested);
    state.diagnosticOptIn = enabled;
    state.diagnosticReady = true;
    setSessionLogging(enabled);
    if (enabled) observeFrames(state.route.tab);
    if (enabled && !prior) {
      trace('start', 'open');
      trace('performance', state.blur ? 'off' : 'on');
    }
  } catch {
    state.diagnosticOptIn = false;
    setSessionLogging(false);
    // A failed write can be retried without ever assuming logging is enabled.
    state.diagnosticReady = requested !== undefined;
    if (requested !== undefined) showToast(t('diag.loggingError'));
  } finally {
    state.diagnosticBusy = false;
    renderUpdates.enqueue();
  }
}
function saveDiagnosticAttempt(result, file = '') {
  trace('export', result);
  state.diagnosticLast = { result, file, at: new Date().toISOString() };
  storePreference(diagnosticHistoryKey, JSON.stringify(state.diagnosticLast));
}
state.moduleSearch = '';
state.moduleFilter = 'all';
state.logSearch = '';
state.policyCheck = null;
state.route = { tab: 'status', view: '', id: '' };
const dialog = document.getElementById('editor');
const dialogBody = document.getElementById('dialog-body');
let dialogModel = null;
let mounted = false;
let postRenderQueued = false;
let toastTimer;
let pollTimer;
let pollGeneration = 0;
let routeGeneration = 0;
let dialogRequest = 0;
let pendingDialogRead;
let resetEdgeStretch;
let activeMutation = null;

function syncMonetPalette() {
  const root = document.documentElement;
  if (state.preview || state.theme !== 'dark' ||
      !globalThis.CSS?.supports('color', 'color-mix(in srgb, black, white)')) {
    delete root.dataset.monet;
    return;
  }
  const accent = getComputedStyle(root).getPropertyValue('--primary').trim();
  if (accent && CSS.supports('color', accent) && !/^(transparent|currentcolor|inherit|initial|unset|revert(?:-layer)?)$/i.test(accent)) {
    root.dataset.monet = 'true';
  } else {
    delete root.dataset.monet;
  }
}
function applyPreferences() {
  setLanguage(state.language);
  document.documentElement.dataset.blur = state.blur ? 'on' : 'off';
  document.documentElement.dataset.contrast = state.contrast ? 'high' : 'normal';
  document.documentElement.dataset.motion = state.reducedMotion ? 'reduced' : 'system';
  if (state.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = state.theme;
  syncMonetPalette();
}
// Some Android hosts recreate the WebView origin on restart. Keep the
// fast local defaults, but restore only explicit choices from module storage.
const appearanceWrites = new Map();
async function restoreDeviceAppearance() {
  if (state.preview) return;
  let saved;
  try { saved = await api.getAppearancePreferences(); } catch { return; }
  let changed = false;
  if (typeof saved.performance === 'boolean' && !appearanceWrites.has('performance')) {
    changed ||= state.blur === saved.performance;
    state.blur = !saved.performance;
    storePreference('kagami_static_blur', state.blur ? 'on' : 'off');
  }
  if (typeof saved.motion === 'boolean' && !appearanceWrites.has('motion')) {
    changed ||= state.reducedMotion !== saved.motion;
    state.reducedMotion = saved.motion;
    storePreference('kagami_reduced_motion', saved.motion ? 'on' : 'off');
  }
  if (changed) {
    applyPreferences();
    resetEdgeStretch?.();
    renderUpdates.enqueue();
  }
}
function persistDeviceAppearance(key, value) {
  if (state.preview) return Promise.resolve();
  const previous = appearanceWrites.get(key) || Promise.resolve();
  // Preserve the order of quick repeated taps; a stale read cannot undo one.
  const save = previous.then(() => api.setAppearancePreference(key, value));
  let completion;
  completion = save.catch(() => {
    if (appearanceWrites.get(key) === completion) showToast(t('appearance.deviceSaveFailed'));
  });
  appearanceWrites.set(key, completion);
  return completion;
}
let navLanguage = '';
let menuOpen = false;
const desktopNav = matchMedia('(min-width: 840px)');
const markCurrent = (element, current) => {
  if (!element) return;
  if (current) element.setAttribute('aria-current', 'page');
  else element.removeAttribute('aria-current');
};
// The menu structure is static per language. Route changes only move the
// active marker, so typing and refreshes never rebuild or reparse the nav.
function updateSideNavigation() {
  const links = document.getElementById('side-links');
  const actions = document.getElementById('side-actions');
  if (!links || !actions) return;
  const language = getLanguage();
  if (navLanguage !== language) {
    navLanguage = language;
    renderTemplate(html`${TABS.filter(tab => tab.id !== 'settings').map(tab => {
      const label = t(tab.label);
      return html`<button type="button" class="nav-item" data-tab=${tab.id} aria-label=${label}
        title=${label}><span class="nav-icon"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use
        href=${'./assets/icons.svg#' + tab.icon}></use></svg></span><span class="nav-label">${label}</span></button>`;
    })}`, links);
    const settingsLabel = t('nav.settings');
    const aboutLabel = t('info.title');
    renderTemplate(html`<button type="button" class="nav-item nav-action" data-tab="settings"
      aria-label=${settingsLabel} title=${settingsLabel}><span class="nav-icon"><svg class="icon" viewBox="0 0 24 24"
      aria-hidden="true"><use href="./assets/icons.svg#settings-2"></use></svg></span></button><button type="button"
      class="nav-item nav-action" data-action="open-view" data-view="about" aria-label=${aboutLabel}
      title=${aboutLabel}><span class="nav-icon"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use
      href="./assets/icons.svg#info"></use></svg></span></button>`, actions);
  }
  const { tab, view } = state.route;
  for (const button of links.children) markCurrent(button, button.dataset.tab === tab && view !== 'about');
  markCurrent(actions.querySelector('[data-tab="settings"]'), tab === 'settings' && view !== 'about');
  markCurrent(actions.querySelector('[data-view="about"]'), tab === 'settings' && view === 'about');
}
function syncMenuState() {
  const app = document.getElementById('app');
  if (!app) return;
  const narrow = !desktopNav.matches;
  if (!narrow) menuOpen = false;
  const open = narrow && menuOpen;
  app.classList.toggle('menu-open', open);
  const button = document.querySelector('[data-action="menu"]');
  if (button) button.setAttribute('aria-expanded', String(open));
  const nav = document.getElementById('side-nav');
  if (nav) {
    nav.toggleAttribute('inert', narrow && !open);
    if (narrow && !open) nav.setAttribute('aria-hidden', 'true');
    else nav.removeAttribute('aria-hidden');
  }
  const scrim = document.getElementById('menu-scrim');
  if (scrim) scrim.hidden = !open;
  const workspace = document.querySelector('.workspace');
  if (workspace) workspace.toggleAttribute('inert', open);
}
function setMenu(open, { focus = false, restoreFocus = false } = {}) {
  const wasOpen = menuOpen;
  menuOpen = open && !desktopNav.matches;
  syncMenuState();
  if (menuOpen) {
    const nav = document.getElementById('side-nav');
    const current = nav?.querySelector('[aria-current="page"]');
    (focus ? current || nav?.querySelector('.nav-item') : null)?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (wasOpen && restoreFocus) {
    const button = document.querySelector('[data-action="menu"]');
    if (button?.getClientRects().length) button.focus({ preventScroll: true });
  }
}
desktopNav.addEventListener?.('change', () => {
  if (desktopNav.matches) menuOpen = false;
  syncMenuState();
});
let pageFrame;
const isSettingsIdle = () => !document.hidden && !dialog.open && state.route.tab === 'settings' && !state.route.view;
function mountApp() {
  const app = document.getElementById('app');
  app.className = '';
  mountPageShell(app);
  pageFrame = app.querySelector('.page');
  document.querySelector('.workspace').addEventListener('scroll', () => noteInteraction('scroll'), { passive: true });
  const workspace = document.querySelector('.workspace');
  resetEdgeStretch = installEdgeStretch(workspace);
  installMenuSwipe(workspace, () => setMenu(true), () => desktopNav.matches || menuOpen || dialog.open || document.hidden ||
    document.activeElement?.matches('input:not([type=radio]):not([type=checkbox]), textarea, [contenteditable]'));
  installDockTaps(document.getElementById('side-nav'));
  mounted = true;
  syncMenuState();
  render();
}
function render() {
  if (!mounted || document.hidden) return;
  renderUpdates.cancel();
  searchUpdates.cancel();
  const renderStart = performance.now();
  const title = pageTitle(state);
  const documentTitle = `${title} · Kagami Mount Lab`;
  if (document.title !== documentTitle) document.title = documentTitle;
  updateSideNavigation();
  const loading = pageResources(state.route).some(name => state.resources[name].loading);
  const content = renderPageFrame(pageFrame, state.route, title, state.preview, loading, menuOpen);
  try {
    if (!state.route.view && state.route.tab === 'modules') renderModulesLayout(content, state);
    else if (!renderNativePrimary(content, state) && !renderNativeSubpage(content, state)) renderNativeError(content);
    if (!state.route.view) {
      if (state.route.tab === 'modules') paintModuleResults(content, navigation.savedScrollTop > 0);
    }
    trace('render', 'ok', renderStart);
  } catch {
    showRenderError(content, renderStart);
  }
  if (!postRenderQueued) {
    postRenderQueued = true;
    queueMicrotask(() => {
      postRenderQueued = false;
      if (document.hidden) return;
      showKasumiWarning();
      showCiWelcome();
      if (isSettingsIdle()) scheduleLanguageOptions(dialogBody, isSettingsIdle);
    });
  }
}
function paintModuleResults(content, eager = false) {
  renderModuleList(content.querySelector('#module-results'), moduleResultView(state), {
    eager, onError: () => showRenderError(content, performance.now()),
  });
}
function showRenderError(content, started) {
  trace('render', 'error', started);
  if (content.querySelector('[data-action="retry-render"]')) return;
  // A render that throws midway leaves a partial Preact root behind; drop it
  // so the error notice and the next render start from a clean container.
  content.replaceChildren();
  content.__k = null;
  if (hasNativeSubpage(state.route.view) || (!state.route.view && (state.route.tab === 'modules' || hasNativePrimary(state.route.tab)))) { renderNativeError(content); return; }
  renderTemplate(html`<div class="notice danger" role="alert"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use
    href="./assets/icons.svg#circle-alert"></use></svg><div><strong>${t('ui.readFailed')}</strong><md-text-button
    data-action="retry-render">${t('ui.retry')}</md-text-button></div></div>`, content);
}
const navigation = createNavigation({
  onRoute(route, changed) {
    if (changed) {
      setMenu(false);
      routeGeneration++;
      state.mountHealthCheck = null;
      state.hostsEditorRead = null;
      resetEdgeStretch?.();
    }
    if (changed && state.route.view === 'offline-report') resetOfflineReport();
    if (changed && state.route.view === 'logs') {
      clearLogSearchIndex();
      store.resetLogs();
    }
    if (changed) { noteInteraction('tab', route.tab, route.view ? 'view.' + route.view : undefined); trace(route.tab, 'open'); }
    state.route = route;
    if (!mounted) return;
    render();
    if (changed) {
      // Fading the parent isolates glass cards from the wallpaper until the fade ends.
      document.getElementById('page-content').focus({ preventScroll: true });
      void refreshCurrent(!route.view, true);
    }
    schedulePoll();
  },
  onDialogBack() {
    if (dialog.open && (dialogModel?.requiredAck || dialogModel?.busy)) return false;
    if (dialog.open) { noteInteraction('dialog-close', undefined, 'dialog.' + dialogModel?.logClass); dialog.close(); }
    dialogModel?.mountReviewAbort?.abort();
    dialogModel = null;
    // Navigation publishes the resulting route and renders it once.
  },
});
state.route = navigation.route;
trace(state.route.tab, 'open');

function stopPoll() {
  pollGeneration++;
  clearTimeout(pollTimer);
  pollTimer = undefined;
}
const canPoll = () => !dialog.open && !document.activeElement?.matches('input,textarea,select');
function schedulePoll() {
  stopPoll();
  if ((!state.preview && !hasAsyncExec()) || document.hidden || state.route.view || !['status', 'modules'].includes(state.route.tab)) return;
  const generation = pollGeneration;
  pollTimer = setTimeout(async () => {
    if (canPoll()) await refreshCurrent(false, true, () => generation === pollGeneration && canPoll());
    if (generation === pollGeneration) schedulePoll();
  }, 15000);
}
let pendingKernelRefresh;
function refreshKernelDiagnostics(passive = false, includeWarnings = false) {
  if (!passive && pendingKernelRefresh) return pendingKernelRefresh;
  const generation = routeGeneration;
  const current = () => generation === routeGeneration && !document.hidden;
  const names = includeWarnings ? ['system', 'lkm', 'kasumiConflicts'] : ['system', 'lkm'];
  const result = store.refresh(names, passive, current);
  if (!passive) {
    pendingKernelRefresh = result;
    const clear = () => { if (pendingKernelRefresh === result) pendingKernelRefresh = null; };
    void result.then(clear, clear);
  }
  return result;
}
// These displays are independent from the other responses in the same batch.
// Do not progressively publish policy, kernel compatibility, or write readback.
const independentRouteReads = { status: ['storage'], modules: ['modules'], settings: ['meta'], logs: ['logs'] };
async function refreshCurrent(reuse = false, passive = false, allowed = () => true) {
  if (state.route.view === 'offline-report') return;
  if (state.route.view === 'kernel-diagnostics') return refreshKernelDiagnostics(passive, true);
  const names = [...new Set([...pageResources(state.route), 'kasumiConflicts'])];
  const generation = routeGeneration;
  const current = () => generation === routeGeneration;
  // Manual refreshes also lose relevance when the user leaves the route.
  const guard = passive ? () => current() && !document.hidden && allowed() : current;
  const routeName = state.route.view || state.route.tab;
  return store.refresh(names, reuse, guard, guard, independentRouteReads[routeName]);
}
function showKasumiWarning() {
  const resource = state.resources.kasumiConflicts;
  if (dialog.open || !resource.ready || resource.error || !resource.data.events.length) return;
  const events = resource.data.events;
  const sequence = events.reduce((highest, event) => BigInt(event.sequence) > BigInt(highest) ? event.sequence : highest, '0');
  const rows = events.map(event => {
    const key = { 1: 'conflict.loaded', 2: 'conflict.builtin', 3: 'conflict.loading' }[event.kind] || 'conflict.unknown';
    return html`<p>${t(key, { target: event.target })}</p>`;
  });
  showDialog({ logClass: 'conflict-warning', title: t('conflict.title'),
    body: renderDialog(html`<p>${t('conflict.risk')}</p>${rows}<p>${t('conflict.recovery')}</p>`), confirm: t('ui.understand'), requiredAck: true, async submit() {
    await api.ackKasumiConflicts(sequence);
    resource.data = { events: resource.data.events.filter(event => BigInt(event.sequence) > BigInt(sequence)) };
    await store.refresh(['kasumiConflicts']);
    return true;
  } });
}
function showCiWelcome() {
  if (state.preview || ciWelcomeShown || dialog.open || history.state?.dialog) return;
  // Let the first-run safety notice and any startup conflict take precedence.
  const conflicts = state.resources.kasumiConflicts;
  if (conflicts.loading || (!conflicts.ready && !conflicts.error)) return;
  // Persist before displaying so closing the whole WebUI also counts as seen.
  // If storage is blocked, skip the announcement rather than show it repeatedly.
  ciWelcomeShown = true;
  try {
    if (localStorage.getItem(ciWelcomeKey) === 'true') return;
    localStorage.setItem(ciWelcomeKey, 'true');
  } catch { return; }
  const url = `https://t.me/${ciTelegramChannel}`;
  showDialog({
    logClass: 'ci-welcome', title: t('welcome.title'),
    body: renderDialog(html`<p>${t('welcome.body')}</p><p><a href=${url} target="_blank" rel="noopener noreferrer" data-action="open-telegram"
      data-telegram=${ciTelegramChannel}>${url}</a></p>`),
    confirm: t('welcome.open'),
    cancel: t('welcome.later'),
    async submit() {
      let opened;
      try {
        opened = await api.openTelegram(ciTelegramChannel);
      } catch (error) {
        throw new Error(t(error.outcomeUnknown ? 'info.telegramOpenUnconfirmed' : 'info.telegramOpenFailed'));
      }
      if (!opened) throw new Error(t('info.telegramOpenFailed'));
      return true;
    },
  });
}
function showToast(message) {
  clearTimeout(toastTimer);
  const stack = document.getElementById('toast-stack');
  renderTemplate(html`<div class="toast"><span>${message}</span><button class="icon-button" data-action="dismiss-toast"
    aria-label=${t('ui.close')}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="./assets/icons.svg#x"></use></svg></button></div>`, stack);
  toastTimer = setTimeout(dismissToast, 5000);
}
function dismissToast() {
  clearTimeout(toastTimer);
  renderTemplate(nothing, document.getElementById('toast-stack'));
}
// Ignore data for an editor the user left or replaced while the host read ran.
async function readForDialog(key, read, showHostsPending = false) {
  const route = routeGeneration;
  if (pendingDialogRead?.route === route && pendingDialogRead.key === key && pendingDialogRead.request === dialogRequest) return;
  const request = ++dialogRequest;
  const pending = pendingDialogRead = { route, key, request };
  const current = () => request === dialogRequest && route === routeGeneration && !document.hidden && !dialog.open;
  if (state.hostsEditorRead) {
    state.hostsEditorRead = null;
    renderUpdates.enqueue();
  }
  // Quick reads behave as before; show feedback only when a source/rule
  // editor is still waiting. A newer dialog or route supersedes the marker.
  const timer = showHostsPending ? setTimeout(() => {
    if (pendingDialogRead !== pending || !current()) return;
    state.hostsEditorRead = pending;
    renderUpdates.enqueue();
  }, 120) : null;
  try {
    const data = await read();
    return current() ? data : undefined;
  } catch (error) {
    if (current()) throw error;
  } finally {
    clearTimeout(timer);
    if (pendingDialogRead === pending) pendingDialogRead = undefined;
    if (state.hostsEditorRead === pending) {
      state.hostsEditorRead = null;
      renderUpdates.enqueue();
    }
  }
}
function showDialog({ logClass, title, body, submit, confirm = t('common.save'), cancel = t('common.cancel'), requiredAck = false, showProgress = false, keepOpen = false }) {
  if (dialog.open) return;
  dialogRequest++;
  noteInteraction('dialog-open', undefined, 'dialog.' + logClass);
  dialogModel = { logClass, submit, requiredAck, showProgress, keepOpen, busy: false, resume: null };
  const heading = document.getElementById('dialog-title');
  if (heading.textContent !== title) heading.textContent = title;
  const focusTarget = typeof body === 'function' ? body(dialogBody) : null;
  if (typeof body === 'function') { /* the body function rendered itself */ }
  else if (body != null) { dialogBody.replaceChildren(); renderTemplate(body, dialogBody); }
  document.getElementById('dialog-error').hidden = true;
  const close = dialog.querySelector('[data-action="close-dialog"]');
  if (!close.firstElementChild) renderTemplate(html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="./assets/icons.svg#x"></use></svg>`, close);
  const closeLabel = t('ui.close');
  if (close.getAttribute('aria-label') !== closeLabel) close.setAttribute('aria-label', closeLabel);
  close.hidden = requiredAck;
  const actions = document.getElementById('dialog-actions');
  renderTemplate(html`${requiredAck ? nothing : html`<md-text-button data-action="dialog-cancel" type="button">${cancel}</md-text-button>`}<md-filled-button data-action="dialog-save" type="submit">${confirm}</md-filled-button>`, actions);
  // Let the browser focus a non-editable control when opening, so Android
  // does not open the keyboard until the user focuses a text field.
  close.autofocus = !focusTarget && !requiredAck;
  heading.autofocus = requiredAck;
  navigation.openDialog();
  dialog.showModal();
}
function closeDialog() {
  if (!dialogModel || dialogModel.requiredAck || dialogModel.busy) return;
  navigation.back();
}
function setDialogBusy(busy) {
  if (!dialogModel) return;
  dialogModel.busy = busy;
  for (const control of dialog.querySelectorAll('input,button,md-switch,md-filled-button,md-text-button')) {
    if (busy) {
      control.dataset.wasDisabled = String(Boolean(control.disabled));
      control.disabled = true;
    } else {
      control.disabled = control.dataset.wasDisabled === 'true';
      delete control.dataset.wasDisabled;
    }
  }
  if (dialogModel.showProgress) {
    const save = dialog.querySelector('[data-action="dialog-save"]');
    save.toggleAttribute('data-downloading', busy);
    save.querySelector('.dialog-save-spinner')?.remove();
    if (busy) {
      const spinner = document.createElement('span');
      spinner.className = 'dialog-save-spinner spinning';
      spinner.slot = 'icon';
      spinner.setAttribute('aria-hidden', 'true');
      save.prepend(spinner);
    }
  }
  dialog.setAttribute('aria-busy', String(busy));
}
function dialogError(message) {
  const element = document.getElementById('dialog-error');
  element.textContent = message;
  element.hidden = false;
}
async function runMutation(key, operation, options) {
  activeMutation = key;
  return store.mutate(key, operation, options);
}
async function saveConfig(key, value) {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  const nextBoot = ['moduledir', 'work_dir', 'mirror_dir', 'mirror_img', 'mirror_img_size_mb', 'mountsource', 'fs_type', 'mount_backend', 'overlay_writable', 'overlayfs_enabled', 'magic_mount_enabled', 'partitions', 'enable_overlay_xattr_hide'].includes(key);
  const reload = ['config', 'system'];
  if (key === 'policy') { reload.push('policy'); state.policyCheck = null; }
  if (state.route?.tab === 'features') reload.push('featureDiagnostics');
  return runMutation(`config:${key}`, () => api.saveConfig({ [key]: value }), { reload, success: nextBoot ? 'ui.nextBoot' : result => result?.runtimeApplied ? 'ui.runtimeApplied' : 'ui.saved', pendingConfig: { [key]: value } });
}
function requirePath(value, optional = false) {
  const path = String(value || '').trim();
  if ((!path && optional)) return path;
  if (!path.startsWith('/') || /[\0\r\n]/.test(path)) throw new Error(t('ui.absolutePath'));
  return path;
}
function modes({ includeAuto = true, includeHide = false } = {}) {
  return [...(includeAuto ? ['auto'] : []), 'kasumi', 'overlay', 'magic', 'none', ...(includeHide ? ['hide'] : [])].map(value => ({ value, label: modeLabel(value) }));
}
function editPreference(key) {
  const options = key === 'theme' ? ['system', 'light', 'dark'].map(value => ({ value, label: t(`ui.theme.${value}`) })) : LANGUAGE_OPTIONS;
  const body = key === 'language'
    ? element => renderLanguageOptions(element, state.language)
    : element => renderThemeOptions(element, options, state.theme);
  showDialog({ logClass: key === 'theme' ? 'theme' : 'language', title: t(key === 'theme' ? 'ui.theme' : 'ui.language'), body, submit(form) {
    const value = form.get('value');
    if (!options.some(option => option.value === value)) throw new Error(t('ui.required'));
    state[key] = value;
    storePreference(`kagami_static_${key}`, value);
    applyPreferences(); render(); return true;
  } });
}
async function refreshModuleConflictFilter() {
  const snapshot = state.resources.modules.data;
  const generation = routeGeneration;
  const current = () => generation === routeGeneration;
  state.moduleConflictSnapshot = null;
  if (current() && await store.refresh(['conflicts'], false, current, current) && snapshot === state.resources.modules.data && !state.resources.modules.error)
    state.moduleConflictSnapshot = snapshot;
  if (current() && state.route.tab === 'modules' && !state.route.view) render();
}
function applyModuleView(settings) {
  const { filter, query, order } = viewSettings(settings);
  state.moduleFilter = filter;
  state.moduleSearch = query;
  state.moduleOrder = order;
  const input = document.querySelector('[data-field="module-search"]');
  if (input) input.value = query;
  render();
  if (filter === 'conflict') void refreshModuleConflictFilter();
}
function editModuleViews() {
  const options = [
    { value: 'save', label: t('newUx.saveView') },
    { value: 'reset', label: t('newUx.defaultView') },
    ...state.savedModuleViews.flatMap(({ name }, i) => [
      { value: `load:${i}`, label: t('newUx.loadView', { name }) },
      { value: `delete:${i}`, label: t('newUx.deleteView', { name }) },
    ]),
  ];
  showDialog({ logClass: 'module-filter', title: t('newUx.views'), confirm: t('common.confirm'),
    body: renderDialog(html`${radioFields(options, 'save')}${textInput(t('newUx.viewName'), '', { name: 'name', required: false })}`),
    submit(form) {
      const action = form.get('value');
      if (!options.some(option => option.value === action)) throw new Error(t('ui.required'));
      if (action === 'reset') applyModuleView({});
      else if (action === 'save') {
        const views = saveView(state.savedModuleViews, form.get('name'), {
          filter: state.moduleFilter, query: state.moduleSearch, order: state.moduleOrder,
        });
        if (!views) throw new Error(t('newUx.viewLimit'));
        state.savedModuleViews = views;
        storePreference(viewsKey, JSON.stringify(views));
      } else {
        const i = Number(action.split(':')[1]);
        if (action.startsWith('load:')) applyModuleView(state.savedModuleViews[i]);
        else {
          state.savedModuleViews = state.savedModuleViews.filter((_, at) => at !== i);
          storePreference(viewsKey, JSON.stringify(state.savedModuleViews));
        }
      }
      return true;
    },
  });
}
function showHelpText(text) {
  showDialog({ logClass: 'module-filter', title: t('newUx.offlineHelp'), confirm: t('common.confirm'),
    body: renderDialog(html`<pre class="offline-help-text" dir="auto" tabindex="0">${text}</pre>`), submit: () => true,
  });
}
function showProjectGuide() {
  const body = renderDialog(html`<div class="quick-guide">${projectGuide.map(({ title, entries }) => html`<details class="disclosure quick-guide-group" name="quick-guide">
    <summary><span>${title}</span><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="./assets/icons.svg#chevron-down"></use></svg></summary>
    <dl>${entries.map(([label, explanation]) => html`<div><dt>${label}</dt><dd>${explanation}</dd></div>`)}</dl></details>`)}</div>`);
  showDialog({ logClass: 'module-filter', title: t('newUx.openProjectHelp'), body,
    confirm: t('ui.close'), submit: () => true });
}
function editAccessibilityAppearance() {
  const toggles = [
    ['contrast', 'newUx.contrast', state.contrast],
    ['motion', 'newUx.motion', state.reducedMotion],
  ];
  showDialog({ logClass: 'theme', title: t('newUx.accessibility'),
    body: renderDialog(html`${toggles.map(([name, key, checked]) => html`<label class="radio-option"><span class="row-copy">
      <strong>${t(key)}</strong></span><input name=${name} type="checkbox" checked=${Boolean(checked)} /></label>`)}
      <p class="appearance-contrast-sample" data-sample-high=${state.contrast ? 'on' : 'off'}>${t('newUx.contrastSample')}</p>`),
    async submit(form) {
      state.contrast = form.has('contrast');
      state.reducedMotion = form.has('motion');
      storePreference('kagami_contrast', state.contrast ? 'on' : 'off');
      storePreference('kagami_reduced_motion', state.reducedMotion ? 'on' : 'off');
      applyPreferences(); resetEdgeStretch?.(); render();
      await persistDeviceAppearance('motion', state.reducedMotion);
      return true;
    },
  });
}
const litStorageFields = new Set(['mount_backend', 'fs_type', 'moduledir', 'work_dir', 'mirror_dir', 'mirror_img', 'mirror_img_size_mb', 'mountsource']);
function editConfig(key) {
  const field = FIELDS[key];
  if (!field || !configReady(state)) return;
  const value = configValue(state, key);
  let options;
  if (field.type === 'mode') options = modes().filter(option => option.value !== 'none');
  if (field.choices) options = field.choices.map(([value, label]) => ({ value, label: t(label) }));
  const fieldOptions = { type: field.type === 'number' ? 'number' : 'text', required: !field.optional };
  const body = renderDialog(options ? radioFields(options, value) : textInput(t(field.title), value, fieldOptions));
  showDialog({ logClass: 'config-editor', title: t(field.title), body, submit(form) {
    let next = String(form.get('value') ?? '').trim();
    if (options && !options.some(option => String(option.value) === next && !option.disabled)) throw new Error(t('ui.required'));
    if (field.type === 'path') next = requirePath(next, field.optional);
    if (field.type === 'number') {
      if (!/^\d+$/.test(next) || !Number.isSafeInteger(Number(next)) || Number(next) <= 0 || Number(next) > 2147483647) throw new Error(t('ui.imageSizeRange'));
      next = Number(next);
    }
    return saveConfig(key, next);
  } });
}
function getModule(id) {
  const resource = state.resources.modules;
  if (!resource.ready || resource.error) throw new Error(t('ui.readFailed'));
  const module = resource.data.find(item => item.id === id);
  if (!module) throw new Error(t('ui.moduleMissing'));
  return module;
}
function editModuleMode(id) {
  if (dialog.open) return;
  const module = getModule(id);
  const label = (name, values) => mountReviewLabel(t, `mountReview.${name}`, values);
  const optionsFor = current => current.nativeOnly ? modes().filter(option => ['auto', 'none'].includes(option.value)) : modes();
  const note = module.nativeOnly ? 'ui.nativeMountScope' : 'ui.nextBoot';
  showDialog({ logClass: 'module-mode', title: t('ui.configMode'), body: renderDialog(html`${radioFields(optionsFor(module), module.mode)}<p>${t(note)}</p>${
    module.nativeOnly ? nothing : html`<div id="mount-review" class="supporting"><strong>${label('title')}</strong>
      <p id="mount-review-draft" aria-live="polite"></p><p id="mount-review-evidence"></p>
      <p id="mount-review-selection" aria-live="polite"></p>
      <p id="mount-review-result" aria-live="polite"></p>
      <div id="mount-review-targets"></div>
      <details><summary>${label('import')}</summary>
      <input type="file" id="mount-review-file" accept=".json,application/json" aria-label=${label('import')} />
      <div id="mount-review-imported" aria-live="polite"></div></details></div>`}`), submit(form) {
    const mode = form.get('value');
    const current = getModule(id);
    if (!optionsFor(current).some(option => option.value === mode)) throw new Error(t('ui.required'));
    return runMutation(`module:${id}:mode`, () => api.setModuleMode(id, mode, backendPreviewModes.includes(mode) ? module.mode : undefined), { reload: ['modules'], success: current.nativeOnly ? 'ui.nativeModeSaved' : 'ui.nextBoot' });
  } });
  if (module.nativeOnly) return;
  const panel = dialog.querySelector('#mount-review');
  const draft = panel.querySelector('#mount-review-draft');
  const result = panel.querySelector('#mount-review-result');
  const targets = panel.querySelector('#mount-review-targets');
  const evidenceLine = panel.querySelector('#mount-review-evidence');
  const selection = panel.querySelector('#mount-review-selection');
  const model = dialogModel;
  const current = () => dialog.open && model === dialogModel;
  let previews;
  let previewFailed = false;
  const updateDraft = () => {
    const next = dialog.querySelector('input[name="value"]:checked')?.value;
    if (!next) return;
    draft.textContent = label('draft', { saved: modeLabel(module.mode), draft: modeLabel(next) });
    if (!backendPreviewModes.includes(next)) {
      selection.textContent = label('preview.outside_scope');
      return;
    }
    const preview = previews?.[next];
    selection.textContent = preview ? label('selection', {
      backend: preview.backend === 'unknown' ? t('ui.unknown') : modeLabel(preview.backend),
      reason: label(`preview.${preview.reason}`),
    }) : label(previewFailed ? 'selectionFailed' : 'selectionPending');
  };
  const signal = (model.mountReviewAbort = new AbortController()).signal;
  panel.closest('form').addEventListener('change', updateDraft, { signal });
  const fileInput = panel.querySelector('#mount-review-file');
  const imported = panel.querySelector('#mount-review-imported');
  let importRequest = 0;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    const request = ++importRequest;
    try {
      if (file.size > MAX_BOOT_REVIEW_BYTES) throw new Error('Report too large');
      const report = importedModuleResult(await file.text(), id);
      if (!current() || request !== importRequest) return;
      renderTemplate(report.count ? html`<p>${label('imported', { id: report.id, ...report.totals })}</p><ul>${report.rows.map(row =>
        html`<li><code dir="ltr">${row.target}</code> · ${row.state} (${row.reason})</li>`)}</ul>${report.count > report.rows.length ? label('more', { count: report.count - report.rows.length }) : nothing}`
        : html`${label('unplanned')}`, imported);
    } catch {
      if (current() && request === importRequest) imported.textContent = label('invalidImport');
    }
  }, { signal });
  updateDraft();
  const updateEvidence = () => {
    if (!current()) return;
    const resources = state.resources;
    const latest = resources.modules.ready && !resources.modules.error ? resources.modules.data.find(item => item.id === id) : null;
    const evidence = mountReviewEvidence(latest, resources.system);
    const status = label(`observed.${evidence.observed}`);
    const boot = label(`boot.${evidence.boot}`);
    evidenceLine.textContent = label('evidence', { observed: evidence.backend ? `${status} · ${modeLabel(evidence.backend)}` : status, boot });
  };
  updateEvidence();
  result.textContent = t('ui.loading');
  // These reads do not write settings or change declared target precedence.
  void api.previewModuleBackends(id).then(value => {
    if (!current()) return;
    previews = value;
    updateDraft();
  }, () => {
    if (!current()) return;
    previewFailed = true;
    updateDraft();
  });
  void store.refresh(['system'], true).then(updateEvidence, updateEvidence);
  void api.checkConflicts().then(conflicts => {
    if (!current()) return;
    const { rows, count } = moduleConflictSummary(conflicts, id);
    result.textContent = count ? label('conflicts', { count }) : label('noConflicts');
    const targetRow = item => html`<li><code dir="ltr">${item.file}</code> · ${item.modules.join(', ')}</li>`;
    renderTemplate(rows.length ? html`<ul>${rows.map(item =>
      html`<li><code dir="ltr">${item.file}</code> · ${item.modules.join(', ')}
        ${item.descendants.length ? html`<ul>${item.descendants.map(targetRow)}</ul>` : nothing}
        ${item.omitted ? label('more', { count: item.omitted }) : nothing}</li>`
    )}</ul>${count > rows.length ? label('more', { count: count - rows.length }) : nothing}` : null, targets);
  }, () => { if (current()) result.textContent = label('scanUnavailable'); });
}
function bypassSupported() {
  const system = state.resources.system;
  return system.ready && !system.error && system.data.features?.names?.includes('rule_bypass');
}
function bypassField(checked, inherited = false) {
  const disabled = inherited || (!bypassSupported() && !checked);
  return html`<label class="setting-row"><span class="row-copy"><strong>${t('bypass.title')}</strong><small>${t('bypass.description')}</small>${!bypassSupported() ? html`<small>${t('bypass.unsupported')}</small>` : nothing}</span><md-switch
    name="bypass" aria-label=${t('bypass.title')} selected=${Boolean(checked || inherited)} disabled=${Boolean(disabled)}></md-switch></label>`;
}
const moduleApplyMessage = result => result?.applied ? 'ui.moduleRulesApplied' : 'ui.nextBoot';
async function saveModuleRules(id, save) {
  await save();
  return api.applyModuleRules(id);
}
function editRule(id, originalPath = '') {
  const module = getModule(id);
  if (module.nativeOnly) return;
  const existing = module.rules.find(rule => rule.path === originalPath);
  if (originalPath && !existing) throw new Error(t('ui.readFailed'));
  showDialog({ logClass: 'rule-editor', title: t('ui.ruleEditor'), body: renderDialog(html`${textInput(t('modules.path'), originalPath, { name: 'path', placeholder: '/system/…' })}${radioFields(modes({ includeAuto: false, includeHide: true }), existing?.mode || 'kasumi', 'mode')}${bypassField(existing?.bypass, module.bypass)}`), submit(form) {
    if (getModule(id).nativeOnly) throw new Error(t('ui.nativeMountScope'));
    const path = requirePath(form.get('path'));
    const mode = String(form.get('mode') || '');
    const bypass = module.bypass ? existing?.bypass === true : form.has('bypass');
    if (!modes({ includeAuto: false, includeHide: true }).some(option => option.value === mode)) throw new Error(t('ui.required'));
    if (path !== originalPath && getModule(id).rules.some(rule => rule.path === path)) throw new Error(t('ui.duplicatePath'));
    let added = false;
    const operation = async () => {
      if (!added) { await api.addModuleRule(id, path, mode, bypass); added = true; }
      if (originalPath && path !== originalPath) {
        const current = (await api.scanModules()).find(item => item.id === id);
        if (!current?.rules.some(rule => rule.path === path && rule.mode === mode && Boolean(rule.bypass) === bypass)) throw new Error(t('ui.ruleReplacementMissing'));
        try { await api.removeModuleRule(id, originalPath); }
        catch (error) { error.message = `${t('ui.ruleRenamePartial')} ${error.message}`; throw error; }
      }
      return api.applyModuleRules(id);
    };
    return runMutation(`module:${id}:rule:${originalPath || path}`, operation, { reload: ['modules'], success: moduleApplyMessage });
  } });
}
function confirmAction(logClass, title, body, key, operation, options = {}) {
  showDialog({ logClass, title, body: renderDialog(html`<p>${body}</p>`), confirm: t('common.confirm'), submit: () => runMutation(key, operation, options) });
}
function addHideRule(initial = '') {
  if (!state.resources.userRules.ready || state.resources.userRules.error) return;
  showDialog({ logClass: 'hidden-paths', title: t('ui.hiddenPaths'), body: renderDialog(html`${textInput(t('modules.path'), initial)}<details class="disclosure"><summary><span>${t('bypass.options')}</span><svg
    class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="./assets/icons.svg#chevron-down"></use></svg></summary>${bypassField(false)}</details>`), submit(form) {
    const path = normalizeRulePath(requirePath(form.get('value')), 4095);
    if (state.resources.userRules.data.some(rule => (rule.path ?? rule) === path)) throw new Error(t('ui.duplicatePath'));
    return runMutation(`hide:${path}`, () => api.addUserHideRule(path, form.has('bypass')), { reload: ['userRules', 'hideSuggestions', 'rules'] });
  } });
}

function currentPolicy() {
  return state.resources.config.data?.policy || { owner: 'auto', allow_uids: [], deny_uids: [], include_isolated_uids: false };
}

function editPolicyOwner() {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  const current = currentPolicy();
  const options = Object.entries(POLICY_OWNER_LABELS).map(([value, label]) => ({ value, label }));
  showDialog({ logClass: 'policy-owner', title: 'Policy owner', body: renderDialog(html`${radioFields(options, current.owner)}
    <p class="supporting">Auto follows the detected root provider. KernelSU and APatch are queried live; allow and deny UID lists still apply with them. A non-empty allow list limits concealment to its UIDs; deny UIDs always win. Manual conceals only allow-listed UIDs.</p>`), submit(form) {
    const owner = String(form.get('value') || '');
    if (!options.some(option => option.value === owner)) throw new Error(t('ui.required'));
    return saveConfig('policy', { ...current, owner, use_allow_uids: (current.allow_uids || []).length > 0, use_deny_uids: (current.deny_uids || []).length > 0 });
  } });
}

async function editPolicyUid(kind) {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  const generation = routeGeneration;
  let packages = [];
  try { packages = await api.listInstalledPackages(); } catch (_error) { packages = []; }
  if (generation !== routeGeneration) return;
  const title = kind === 'allow' ? 'Add app to allow list' : 'Add app to deny list';
  const body = renderDialog(html`<label class="text-field"><span>Installed app</span><select name="package"><option value="">Manual UID</option>${packages.map((item, index) => html`<option value=${index}>${item.package} · UID ${item.uid}</option>`)}</select></label>
    ${textInput('UID', '', { name: 'uid', required: false, placeholder: '10123', hint: 'Whole number from 1 to 2147483647.' })}`);
  showDialog({ logClass: 'policy-uid', title, body, submit(form) {
    let raw = String(form.get('uid') ?? '').trim();
    const selected = String(form.get('package') ?? '');
    if (!raw && selected !== '') raw = String(packages[Number(selected)]?.uid ?? '');
    const uid = validatePolicyUid(raw);
    return saveConfig('policy', updatePolicyUid(currentPolicy(), kind, uid, true));
  } });
  const model = dialogModel;
  const select = dialog.querySelector('select[name="package"]');
  const input = dialog.querySelector('input[name="uid"]');
  select?.addEventListener('change', () => {
    if (!dialog.open || dialogModel !== model || !input) return;
    const item = packages[Number(select.value)];
    if (item) input.value = String(item.uid);
  });
}

async function checkPolicyUidDecision() {
  const generation = routeGeneration;
  let packages = [];
  try { packages = await api.listInstalledPackages(); } catch (_error) { packages = []; }
  if (generation !== routeGeneration) return;
  const initial = state.policyCheck?.uid ?? '';
  const body = renderDialog(html`<label class="text-field"><span>Installed app</span><select name="package"><option value="">Select installed app or enter UID</option>${packages.map((item, index) => html`<option value=${index} selected=${item.uid === state.policyCheck?.uid}>${item.package} · UID ${item.uid}</option>`)}</select></label>
    ${textInput('UID', initial, { name: 'uid', required: false, placeholder: '10123', hint: 'Whole number from 1 to 2147483647.' })}
    <p class="supporting">Reads the live policy decision from the running kernel without changing settings or UID lists.</p>`);
  showDialog({ logClass: 'policy-check', title: 'Check UID decision', body, confirm: 'Check', submit: async form => {
    let raw = String(form.get('uid') ?? '').trim();
    const selected = String(form.get('package') ?? '');
    if (!raw && selected !== '') raw = String(packages[Number(selected)]?.uid ?? '');
    const uid = validatePolicyUid(raw);
    state.policyCheck = await api.checkPolicyUid(uid);
    render();
    return true;
  } });
  const model = dialogModel;
  const select = dialog.querySelector('select[name="package"]');
  const input = dialog.querySelector('input[name="uid"]');
  select?.addEventListener('change', () => {
    if (!dialog.open || dialogModel !== model || !input) return;
    const item = packages[Number(select.value)];
    if (item) input.value = String(item.uid);
  });
}

async function addDetectorPolicyApps() {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  const packages = await api.listInstalledPackages();
  const matches = packages.filter((item) => isDetectorPackage(item.package));
  if (!matches.length) throw new Error('No installed root detector apps matched the preset.');
  let next = currentPolicy();
  for (const item of matches) next = updatePolicyUid(next, 'allow', item.uid, true);
  const result = await saveConfig('policy', next);
  if (result) showToast(`${matches.length} detector app(s) added to the allow list.`);
  return result;
}
async function ensureEvasionFeature(key) {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  if (configValue(state, key) === true) return;
  await api.saveConfig({ [key]: true });
}

function addEvasionCamoRule() {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  let processes = [];
  let packages = [];
  const body = renderDialog(html`<label class="text-field"><span>Running process</span><select name="process" disabled><option value="">Loading processes…</option></select><small>Selecting a process fills UID and original comm.</small></label>
    <label class="text-field"><span>Installed package</span><select name="package" disabled><option value="">Loading packages…</option></select><small>Selecting a package fills UID and the best available comm.</small></label>
    ${textInput('UID', '', { name: 'uid', type: 'number', placeholder: '10123' })}
    ${textInput('Original comm', '', { name: 'orig_comm', placeholder: 'com.example.bro', hint: 'Matched exactly against /proc/<pid>/comm; at most 15 bytes.' })}
    ${textInput('Masked comm', 'kworker/0:2', { name: 'masked_comm', placeholder: 'kworker/0:2', hint: 'Text shown instead of the original comm; at most 15 bytes.' })}
    <p class="supporting">The rule is saved in stealth.profile and applied to the kernel immediately. Adding a rule turns on Process camouflage.</p>`);
  showDialog({ logClass: 'evasion-camo', title: 'Add camouflage rule', body, submit(form) {
    const rawUid = String(form.get('uid') ?? '').trim();
    if (!rawUid) throw new Error('UID is required.');
    const uid = Number(rawUid);
    const origComm = String(form.get('orig_comm') ?? '').trim();
    const maskedComm = String(form.get('masked_comm') ?? '').trim();
    const rule = validateCamoRule({ uid, origComm, maskedComm });
    return runMutation(`evasion:camo:${rule.uid}:${rule.origComm}`, async () => {
      await ensureEvasionFeature('enable_process_camo');
      await api.addCamoRule(rule.uid, rule.origComm, rule.maskedComm);
    }, { reload: ['evasion', 'config', 'system', 'featureDiagnostics'], success: 'ui.runtimeApplied' });
  } });
  const model = dialogModel;
  const current = () => dialog.open && model === dialogModel;
  const processSelect = dialog.querySelector('select[name="process"]');
  const packageSelect = dialog.querySelector('select[name="package"]');
  const uidInput = dialog.querySelector('input[name="uid"]');
  const origInput = dialog.querySelector('input[name="orig_comm"]');
  processSelect?.addEventListener('change', () => {
    if (!current()) return;
    const item = processes[Number(processSelect.value)];
    if (!item) return;
    uidInput.value = String(item.uid);
    origInput.value = item.comm;
    if (packageSelect) packageSelect.value = '';
  });
  packageSelect?.addEventListener('change', () => {
    if (!current()) return;
    const item = packages[Number(packageSelect.value)];
    if (!item) return;
    uidInput.value = String(item.uid);
    origInput.value = defaultOriginalComm(processes, item.uid, item.package);
    if (processSelect) processSelect.value = '';
  });
  void Promise.allSettled([api.listRunningProcesses(), api.listInstalledPackages()]).then(([processResult, packageResult]) => {
    if (!current()) return;
    processes = processResult.status === 'fulfilled' ? processResult.value : [];
    packages = packageResult.status === 'fulfilled' ? packageResult.value : [];
    if (processSelect) {
      renderTemplate(html`<option value="">${processes.length ? 'Select a process…' : 'No running processes listed'}</option>${processes.map((item, index) => html`<option value=${index}>${`${item.comm} · PID ${item.pid} · UID ${item.uid}`}</option>`)}`, processSelect);
      processSelect.disabled = false;
    }
    if (packageSelect) {
      renderTemplate(html`<option value="">${packages.length ? 'Select a package…' : 'No installed packages listed'}</option>${packages.map((item, index) => html`<option value=${index}>${`${item.package} · UID ${item.uid}`}</option>`)}`, packageSelect);
      packageSelect.disabled = false;
    }
  });
}

function addEvasionPropertyRule() {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  const body = renderDialog(html`${textInput('Property name', '', { name: 'name', placeholder: 'ro.debuggable', hint: 'At most 127 bytes.' })}
    ${textInput('Value', '', { name: 'value', placeholder: '0', required: false, hint: 'At most 91 bytes.' })}
    <label class="radio-option"><span class="row-copy"><strong>Prefix match</strong><small>Match property names that start with this name (flags: 2)</small></span><input type="checkbox" name="prefix" /></label>
    <p class="supporting">The rule is saved in stealth.profile and applied to the kernel immediately. Adding a rule turns on Property spoof.</p>`);
  showDialog({ logClass: 'evasion-property', title: 'Add property rule', body, submit(form) {
    const name = String(form.get('name') ?? '').trim();
    const value = String(form.get('value') ?? '');
    const flags = form.has('prefix') ? 2 : 0;
    const rule = validatePropertyRule({ name, value, flags });
    return runMutation(`evasion:property:${rule.name}`, async () => {
      await ensureEvasionFeature('enable_property_spoof');
      await api.addPropertyRule(rule.name, rule.value, rule.flags);
    }, { reload: ['evasion', 'config', 'system', 'featureDiagnostics'], success: 'ui.runtimeApplied' });
  } });
}

function addEvasionWhiteoutRule() {
  if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
  showDialog({ logClass: 'evasion-whiteout', title: 'Add whiteout rule', body: renderDialog(html`${textInput('Whiteout path', '', { name: 'path', placeholder: '/data/adb/modules/kagami_mount_lab/module.prop', hint: 'Absolute path; at most 255 bytes.' })}
    <p class="supporting">The path ignores module files while Whiteout rules is on. Adding a rule turns on Whiteout rules.</p>`), submit(form) {
    const path = validateWhiteoutPath(normalizeRulePath(String(form.get('path') ?? '').trim(), 255));
    return runMutation(`evasion:whiteout:${path}`, async () => {
      await ensureEvasionFeature('enable_whiteout');
      await api.addWhiteoutRule(path);
    }, { reload: ['evasion', 'config', 'system', 'featureDiagnostics'], success: 'ui.runtimeApplied' });
  } });
}

function addPartition() {
  if (!configReady(state)) return;
  showDialog({ logClass: 'partition-add', title: t('config.addPartition'), body: renderDialog(textInput(t('config.addPartition'), '', { placeholder: 'vendor_dlkm' })), submit(form) {
    const name = String(form.get('value') || '').trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) || name === '.' || name === '..') throw new Error(t('ui.partitionName'));
    return saveConfig('partitions', [...new Set([...effectivePartitions(), name])]);
  } });
}
function effectivePartitions() {
  const configured = state.resources.config.data?.partitions;
  return configured?.length ? configured : BUILTIN_PARTITIONS;
}
function editKmi() {
  const lkm = state.resources.lkm;
  if (!lkm.ready || lkm.error || lkm.data.builtin) return;
  showDialog({ logClass: 'kmi-override', title: t('kasumi.lkm.kmiOverride'), body: renderDialog(textInput(t('kasumi.lkm.kmiOverride'), lkm.data.kmi_override || '', { required: false, hint: t('ui.kmiHint'), placeholder: 'android14-6.1' })), submit(form) {
    const value = String(form.get('value') || '').trim();
    return runMutation('lkm:kmi', () => value ? api.lkmSetKmi(value) : api.lkmClearKmi(), { reload: ['lkm'] });
  } });
}
// Use only the read-only status data already displayed by the dashboard.
function diagnosticSummary() {
  function current(name) {
    const resource = state.resources[name];
    return resource.ready && !resource.error ? resource.data : null;
  }
  const meta = current('meta'), system = current('system'), lkm = current('lkm');
  const recovery = current('recovery'), modules = current('modules');
  const states = {};
  for (const module of modules || []) {
    const value = module.runtime?.error ? 'unknown' : module.runtime?.state || 'unknown';
    states[value] = (states[value] || 0) + 1;
  }
  return JSON.stringify({
    application: 'Kagami Mount Lab', preview: state.preview, copied_at: new Date().toISOString(),
    version: meta?.version || null, kernel: system?.kernel || null,
    selected_metamodule: meta?.selected_metamodule || null,
    mount_stage_result: meta?.mount_stage_result || null,
    detected_kmi: lkm?.detected_kmi || null, kmi_override: lkm?.kmi_override || null,
    kasumi_asset: lkm?.asset?.split('/').pop() || null,
    boot_attempts: recovery?.boot_attempts ?? null, boot_threshold: recovery?.max_attempts ?? null,
    mounting_paused: recovery?.mounting_disabled ?? null, module_states: modules ? states : null,
  }, null, 2);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement('textarea');
    field.value = text; field.style.position = 'fixed'; field.style.opacity = '0';
    document.body.appendChild(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error(t('ui.copyFailed'));
    } finally { field.remove(); }
  }
  showToast(t('ui.copied'));
}

function resetOfflineComparison() {
  state.offlineImportGeneration = (state.offlineImportGeneration || 0) + 1;
  state.offlineComparison = null;
  state.offlineComparePaths = false;
  state.offlineCompareError = '';
}
function importOfflineComparison(text) {
  resetOfflineComparison();
  try {
    state.offlineComparison = compareOfflineReports(state.offlineReport, parseOfflineReport(text));
    if (!state.offlineComparison) state.offlineCompareError = 'offline.diff.different';
  } catch {
    state.offlineCompareError = 'offline.invalid';
  }
  const field = document.getElementById('offline-compare-json');
  if (field && !state.offlineCompareError) field.value = '';
  render();
}

function resetOfflineReport() {
  const comparisonInput = document.getElementById('offline-compare-json');
  if (comparisonInput) comparisonInput.value = '';
  resetOfflineComparison();
  state.offlineReport = null;
  state.offlineShowPaths = false;
  state.offlineReportError = false;
}
function importOfflineReport(text) {
  resetOfflineReport();
  try { state.offlineReport = parseOfflineReport(text); }
  catch { state.offlineReportError = true; }
  const field = document.getElementById('offline-json');
  if (field && !state.offlineReportError) field.value = '';
  render();
}

async function handleAction(target) {
  const action = target.dataset.action;
  if (action === 'features-diagnose') {
    const generation = routeGeneration;
    const current = () => generation === routeGeneration;
    await store.refresh(['featureDiagnostics'], false, current, current);
    if (current()) render();
    return;
  }
  if (action === 'workspace-create') {
    if (!state.resources.workspaces.ready || state.resources.workspaces.error) return;
    showDialog({ logClass: 'workspace-create', title: 'Create Android workspace',
      body: renderDialog(html`<p>Creates a separate Android user. The owner profile and its data are not changed.</p>
        ${textInput('Workspace name', '', { name: 'alias', placeholder: 'qa-clean' })}
        ${textInput('Installed package', '', { name: 'package', placeholder: 'com.example.app' })}`),
      submit(form) {
        return runMutation('workspace:create', () => api.workspaceAction('create', form.get('alias'), form.get('package')), { reload: ['workspaces', 'workspaceFixture'] });
      } });
    return;
  }
  if (['workspace-register', 'workspace-select', 'workspace-launch', 'workspace-remove', 'workspace-fixture'].includes(action)) {
    const resource = state.resources.workspaces;
    if (!resource.ready || resource.error) return;
    const item = resource.data.find(row => row.alias === target.dataset.workspace);
    if (!item) return;
    const alias = item.alias;
    const verb = action.slice('workspace-'.length);
    const run = value => runMutation('workspace:' + verb, () => api.workspaceAction(verb, alias, value), { reload: ['workspaces', 'workspaceFixture'] });
    if (verb === 'fixture') {
      showDialog({ logClass: 'workspace-fixture', title: 'Stage public fixture',
        body: renderDialog(html`<p>Kasumi Next publishes the preset at the next boot. This file is not private to the Android user.</p>
          ${radioFields([{ value: 'off', label: 'Off' }, { value: 'empty', label: 'Empty test fixture' }, { value: 'sample', label: 'Sample test fixture' }], item.fixture)}`),
        confirm: 'Stage for next boot', submit(form) { return run(form.get('value')); } });
      return;
    }
    if (verb === 'register') { await run(); return; }
    const remove = verb === 'remove';
    showDialog({ logClass: remove ? 'workspace-remove' : 'workspace-launch',
      title: remove ? 'Delete Android workspace' : verb === 'select' ? 'Switch Android user' : 'Switch Android user and launch',
      body: renderDialog(remove
        ? html`<p>This deletes Android user ${item.user_id} and all data in that user, not just ${item.package}. The owner profile is not removed.</p>
          <p>Type <strong>${alias}</strong> to confirm.</p>${textInput('Workspace name', '', { name: 'confirmation' })}`
        : html`<p>Android will switch to user ${item.user_id}${verb === 'launch' ? ' to open ' + item.package : ''}. Use the system user switcher to return to the owner.</p>`),
      confirm: remove ? 'Delete Android user' : verb === 'select' ? 'Switch user' : 'Switch and launch',
      submit(form) {
        if (remove && form.get('confirmation') !== alias) throw new Error('Workspace name does not match.');
        return run();
      } });
    return;
  }
  if (action === 'check-updates') return checkUpdates(state, () => renderUpdates.enqueue());
  if (action === 'toggle-update-pin') {
    const version = state.resources.meta.data?.version;
    if (state.pinnedVersion) state.pinnedVersion = '';
    else if (typeof version === 'string' && version.length < 25 && /^v?\d+\.\d+\.\d+$/.test(version)) state.pinnedVersion = version;
    storePreference(pinnedKey, state.pinnedVersion); render(); return;
  }
  if (action === 'open-project-help') return showProjectGuide();
  if (action === 'read-local-help') { document.getElementById('module-help-file')?.click(); return; }
  if (action === 'dismiss-toast') { dismissToast(); return; }
  if (action === 'dialog-save') return; // The form submit event owns the transaction.
  if (action === 'dialog-cancel' || action === 'close-dialog') { closeDialog(); return; }
  if (action === 'back') { navigation.back(); return; }
  if (action === 'menu') {
    const open = !menuOpen;
    setMenu(open, { focus: open, restoreFocus: !open });
    return;
  }
  if (action === 'close-menu') { setMenu(false, { restoreFocus: true }); return; }
  if (action === 'open-view') {
    if (navigation.route.view === target.dataset.view && !navigation.route.id) setMenu(false, { restoreFocus: true });
    else navigation.open(target.dataset.view);
    return;
  }
  if (action === 'apk-stage' || action === 'apk-remove') {
    const remove = action === 'apk-remove';
    const generation = routeGeneration;
    const files = await api.apkFiles(remove);
    if (generation !== routeGeneration) return;
    if (!files.length) throw new Error(remove ? 'No APKs staged.' : 'Place a standalone APK in Downloads. Use letters, numbers, spaces, dots, underscores or hyphens in its filename.');
    showDialog({ logClass: remove ? 'apk-remove' : 'apk-stage', title: remove ? 'Remove mounted APK' : 'Mount APK from Downloads',
      confirm: remove ? 'Remove for next boot' : 'Stage for next boot',
      body: renderDialog(html`<label class="text-field">APK<select name="apk">${files.map(name => html`<option>${name}</option>`)}</select></label>
        <p>Changes apply after a normal reboot. Android scans mounted APKs as system apps. Kasumi Next is preferred, with OverlayFS available as a fallback.</p>`),
      async submit(form) { await api.stageApk(form.get('apk'), remove); showToast(t('ui.nextBoot')); return true; } });
    return;
  }
  if (action === 'obscura-settings') { await api.openObscuraSettings(); return; }
  if (action === 'app-launcher') {
    const generation = routeGeneration;
    const packages = await api.listLaunchablePackages();
    if (generation !== routeGeneration) return;
    showDialog({ logClass: 'app-launcher', title: 'Open Android app', confirm: 'Open',
      body: renderDialog(html`<label class="text-field">Package name<input name="package" list="launchable-packages" required autocomplete="off" spellcheck="false" placeholder="com.example.app" /></label>
        <datalist id="launchable-packages">${packages.map(name => html`<option value=${name}></option>`)}</datalist>`),
      async submit(form) { await api.launchPackage(form.get('package').trim()); return true; } });
    return;
  }
  if (action === 'module-detail') { navigation.open('module', target.dataset.id); return; }
  if (action === 'retry-render') {
    const content = document.getElementById('page-content');
    if (content) { content.replaceChildren(); content.__k = null; }
    render();
    await refreshCurrent();
    return;
  }
  if (action === 'refresh') {
    const retryLogging = state.route.tab === 'settings' && !state.route.view && !state.diagnosticReady;
    await Promise.all([refreshCurrent(), retryLogging && refreshDiagnosticLogging()]);
    return;
  }
  if (action === 'retry-resource') {
    const generation = routeGeneration;
    const current = () => generation === routeGeneration;
    await store.refresh([target.dataset.resource], false, current, current);
    return;
  }
  if (action === 'retry-mutation') { await state.mutations[target.dataset.key]?.retry(); return; }
  if (action === 'choose-background') { document.getElementById('background-file').click(); return; }
  if (action === 'gallery') { await updateBackground('preset', target.dataset.name); return; }
  if (action === 'reset-background') { await updateBackground('reset'); return; }
  if (action === 'preference') { editPreference(target.dataset.key); return; }
  if (action === 'hosts-hours') {
    const hours = hostsScheduleHours(state);
    if (hours == null) return;
    const intervals = [...new Set([0, 6, 12, 24, 48, 168, hours])].sort((a, b) => a - b);
    const options = intervals.map(value => ({ value, label: value ? t('hosts.scheduleHours', { hours: value }) : t('hosts.scheduleOff') }));
    showDialog({ logClass: 'hosts-schedule', title: t('hosts.schedule'), body: renderDialog(radioFields(options, hours)), async submit(form) {
      const value = form.get('value');
      if (value === String(hours)) return true;
      await api.hostsHours(value);
      await store.refresh(['hosts']);
      return true;
    } });
    return;
  }
  if (action === 'hosts-import-preview') {
    showDialog({ logClass: 'hosts-inspect', title: 'Hosts backup preview', confirm: 'Preview', keepOpen: true,
      body: renderDialog(html`<p>Select one AdAway JSON backup or supported bindhosts text files. Nothing is saved or uploaded.</p>
        <input id="hosts-backup-files" type="file" multiple accept=".json,.txt" aria-label="Hosts backup files" />
        <div id="hosts-backup-result" aria-live="polite"></div>`),
      async submit() {
        const files = Array.from(document.getElementById('hosts-backup-files').files ?? []);
        const panel = document.getElementById('hosts-backup-result');
        renderTemplate(nothing, panel);
        if (!files.length || files.length > 5 || new Set(files.map(file => file.name)).size !== files.length ||
            files.reduce((sum, file) => sum + file.size, 0) > 1024 * 1024) throw new Error('Select distinct backup files totaling at most 1 MiB.');
        const format = files.length === 1 && /\.json$/i.test(files[0].name) ? 'adaway' : 'bindhosts';
        const raw = format === 'adaway' ? await files[0].text()
          : Object.fromEntries(await Promise.all(files.map(async file => [file.name, await file.text()])));
        const existingHosts = await api.readHosts();
        const sources = await api.readSources();
        const allow = await api.hostsRules('allow');
        const deny = await api.hostsRules('deny');
        const lines = text => String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const result = previewHostsImport(format, raw, {
          sources: lines(sources), allow: lines(allow), deny: lines(deny), mappings: lines(existingHosts.domains),
        });
        renderTemplate(html`<p>${Object.entries(result.skipped).map(([key, count]) => key + ': ' + count).join(' · ')}</p>
          ${Object.entries(result.additions).filter(([, values]) => values.length).map(([key, values]) => html`
            <label class="text-field"><span>${key + ' (' + values.length + ')'}</span>
              <textarea readonly="" rows="3" value=${values.join('\n')}></textarea></label>`)}`, panel);
        return true;
      },
    });
    return;
  }
  if (action === 'hosts-inspect-domain') {
    showDialog({
      logClass: 'hosts-inspect', title: t('hosts.inspect.title'), confirm: t('hosts.inspect.check'), keepOpen: true,
      body: renderDialog(html`<label class="text-field"><span>${t('hosts.inspect.domain')}</span><input name="domain" maxlength="254" placeholder="example.com" autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr" required /></label><p>${t('hosts.inspect.scope')}</p><label><input type="checkbox" name="origin" /> ${t('hostsOrigin.title')}</label><output id="hosts-domain-result" role="status"></output>`),
      async submit(form) {
        const result = document.getElementById('hosts-domain-result');
        result.textContent = '';
        const { status, addresses } = await api.inspectHostsDomain(form.get('domain'));
        result.textContent = t('hosts.inspect.' + status) + (addresses.length ? ' · ' + addresses.join(', ') : '');
        if (form.has('origin')) {
          const evidence = await api.explainHostsDomain(form.get('domain')).catch(() => null);
          result.textContent += ' · ' + (evidence ? t('hostsOrigin.' + evidence.reason) : t('ui.unverified'));
          if (evidence?.stock) result.textContent += ' · ' + t('hostsOrigin.stock');
          if (evidence?.sources.length) result.textContent += ' · ' + evidence.sources.map(source => source.host).join(', ');
        }
        return true;
      },
    });
    return;
  }
  if (action === 'hosts-allow' || action === 'hosts-deny') {
    const kind = action.slice(6);
    const domains = await readForDialog(action, () => api.hostsRules(kind), true);
    if (domains === undefined) return;
    showDialog({ logClass: kind === 'allow' ? 'hosts-allow' : 'hosts-deny', title: t(kind === 'allow' ? 'hosts.allow' : 'hosts.deny'), body:
      renderDialog(html`<label class="text-field">One exact domain per line<textarea name="domains" rows="8" maxlength="16384" spellcheck="false" value=${domains}></textarea></label><p>Whitelist takes priority. Changes apply at the next boot.</p>`),
      async submit(form) { await api.hostsRules(kind, form.get('domains')); return true; } });
    return;
  }
  if (action === 'hosts-retry-source') {
    const resource = state.resources.hosts;
    const url = target.dataset.url;
    if (!resource.ready || resource.error || !resource.data.feeds.some(feed =>
      feed.url === url && feed.outcome === 'failed' && feed.reason)) return;
    if (target.disabled) return;
    target.disabled = true;
    try {
      await api.retrySource(url);
    } finally {
      target.disabled = false;
      await store.refresh(['hosts']);
    }
    return;
  }
  if (action === 'hosts-sources') {
    const sources = await readForDialog(action, () => api.readSources(), true);
    if (sources === undefined) return;
    showDialog({ logClass: 'hosts-sources', title: t('hosts.sources'), confirm: t('hosts.saveAndDownload'), showProgress: true, body:
      renderDialog(html`<label class="text-field">${t('hosts.activeLinks')}<textarea name="sources" rows="9" spellcheck="false" value=${sources}></textarea></label><p>${t('hosts.sourcesApplyHint')}</p>`),
      async submit(form) {
        await api.saveSources(form.get('sources'));
        try {
          await api.refreshSources();
        } finally {
          await store.refresh(['hosts']);
        }
        showToast(t('ui.nextBoot'));
        return true;
      } });
    return;
  }
  if (action === 'dns-editor') {
    const current = state.resources.dns;
    if (!current.ready || current.error) return;
    const { profile, custom } = current.data;
    const options = DNS_PROFILES.map(value => ({ value, label: t(`dns.profile.${value}`) }));
    showDialog({ logClass: 'dns-editor', title: t('dns.title'), body: renderDialog(html`${radioFields(options, profile, 'dns-profile')}<fieldset
      id="custom-dns-fields" hidden=${profile !== 'custom'} disabled=${profile !== 'custom'}>
      ${textInput(t('dns.primary'), custom[0], { name: 'dns-primary', placeholder: '9.9.9.11' })}
      ${textInput(t('dns.secondary'), custom[1], { name: 'dns-secondary', required: false, placeholder: '149.112.112.11' })}
      </fieldset><p>${t('dns.note')}</p>`),
      async submit(form) {
        await api.saveDnsProfile(form.get('dns-profile'), form.get('dns-primary'), form.get('dns-secondary'));
        await store.refresh(['dns']);
        showToast(t('ui.nextBoot'));
        return true;
      } });
    return;
  }
  if (action === 'hosts-protocol') {
    const hosts = await api.readHosts();
    const mode = target.dataset.mode;
    if (mode === 'kasumi' && !hostsKasumiReady(state)) throw new Error('Load the Kasumi Next kernel module first, or choose OverlayFS.');
    if (mode === hosts.mode) return;
    await api.saveHosts(mode, hosts.domains);
    await store.refresh(['hosts']);
    if (hosts.mode === 'off' && mode !== 'off') await api.refreshSources();
    showToast(t('ui.nextBoot'));
    return;
  }
  if (action === 'hosts-live') {
    const operation = target.dataset.operation;
    const verified = await store.mutate('hosts:live', () => api.liveHosts(operation), { reload: ['hosts'] });
    const expected = operation === 'load' ? 'loaded' : 'unloaded';
    if (!verified || state.resources.hosts.data?.live !== expected) {
      throw new Error('Could not verify live hosts status.');
    }
    showToast(operation === 'load' ? 'Prepared hosts loaded' : 'Hosts blocking unloaded');
    return;
  }
  if (action === 'checkpoint-create') {
    if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
    showDialog({ logClass: 'checkpoint-create', title: t('ui.checkpointCreate'),
      body: renderDialog(html`<p>${t('ui.checkpointCreateDesc')}</p>`), confirm: t('common.confirm'),
      submit: () => runMutation('config:checkpoint', () => api.createCheckpoint(), { reload: ['config'] }) });
    return;
  }
  if (action === 'checkpoint-restore') {
    if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
    const status = await readForDialog(action, async () => {
      await store.settled();
      return api.inspectCheckpoint();
    });
    if (status === undefined) return;
    if (!status.available) throw new Error(t('ui.checkpointMissing'));
    if (!status.changed_keys.length) throw new Error(t('ui.checkpointNoChanges'));
    showDialog({ logClass: 'checkpoint-restore', title: t('ui.checkpointRestore'), confirm: t('common.confirm'),
      body: renderDialog(html`<p>${t('ui.checkpointDiff')}</p><ul>${status.changes ? status.changes.map(change =>
        html`<li class="checkpoint-change"><strong>${change.key}</strong><code>${change.current ?? t('ui.absent')} → ${change.saved ?? t('ui.absent')}</code></li>`) :
        status.changed_keys.map(key => html`<li><code>${key}</code></li>`)}</ul><p>${t('ui.checkpointRestoreDesc')}</p>`),
      submit: () => runMutation('config:restore-checkpoint', async () => {
        const fresh = await api.inspectCheckpoint();
        if (!fresh.available || fresh.revision !== status.revision)
          throw new Error(t('ui.unconfirmed'));
        await api.restoreCheckpoint(status.revision);
      }, { reload: ['config'], success: 'ui.nextBoot' }) });
    return;
  }
  if (action === 'config-edit') { editConfig(target.dataset.field); return; }
  if (action === 'module-mode') { editModuleMode(target.dataset.id); return; }
  if (action === 'rule-add' || action === 'rule-edit') { editRule(target.dataset.id, target.dataset.path); return; }
  if (action === 'rule-remove') {
    const { id, path } = target.dataset;
    const nativeOnly = getModule(id).nativeOnly;
    const remove = () => api.removeModuleRule(id, path);
    confirmAction('rule-remove', t('ui.removeRule'), path, `module:${id}:rule:${path}`, () => nativeOnly ? remove() : saveModuleRules(id, remove), { reload: ['modules'], success: nativeOnly ? 'ui.nativeModeSaved' : moduleApplyMessage });
    return;
  }
  if (action === 'accessibility-appearance') { editAccessibilityAppearance(); return; }
  if (action === 'module-views') { editModuleViews(); return; }
  if (action === 'modules-pending') {
    applyModuleView({ filter: 'pending', query: '', order: state.moduleOrder });
    navigation.tab('modules');
    return;
  }
  if (action === 'module-filter') {
    const options = moduleFilters.map(([value, key]) => ({ value, label: key ? t(key) : modeLabel(value) }));
    const orders = [{ value: 'default', label: t('newUx.defaultOrder') }, { value: 'name', label: t('newUx.orderByName') }];
    showDialog({ logClass: 'module-filter', title: t('ui.filter'),
      body: renderDialog(html`${radioFields(options, state.moduleFilter)}${radioFields(orders, state.moduleOrder, 'order')}`),
      submit(form) {
        applyModuleView({ filter: form.get('value'), query: state.moduleSearch, order: form.get('order') });
        return true;
      } }); return;
  }
  if (action === 'log-type') {
    if (state.logType === target.dataset.type) return;
    store.resetLogs(target.dataset.type);
    clearLogSearchIndex();
    render(); await store.refresh(['logs']); return;
  }
  if (action === 'offline-import') { importOfflineReport(document.getElementById('offline-json').value); return; }
  if (action === 'offline-file') { document.getElementById('offline-file').click(); return; }
  if (action === 'offline-clear') { resetOfflineReport(); document.getElementById('offline-json').value = ''; render(); return; }
  if (action === 'offline-compare-import') { importOfflineComparison(document.getElementById('offline-compare-json').value); return; }
  if (action === 'offline-compare-file') { document.getElementById('offline-compare-file').click(); return; }
  if (action === 'offline-compare-clear') { resetOfflineComparison(); document.getElementById('offline-compare-json').value = ''; render(); return; }
  if (action === 'offline-compare-toggle') { state.offlineComparePaths = !state.offlineComparePaths; render(); return; }
  if (action === 'offline-compare-copy') { if (state.offlineComparison) await copyText(JSON.stringify(redactOfflineComparison(state.offlineComparison), null, 2)); return; }
  if (action === 'offline-toggle') { state.offlineShowPaths = !state.offlineShowPaths; render(); return; }
  if (action === 'offline-copy') { if (state.offlineReport) await copyText(JSON.stringify(redactOfflineReport(state.offlineReport), null, 2)); return; }
  if (action === 'check-mount-health') {
    if (state.preview || state.mountHealthCheck?.pending) return;
    const generation = routeGeneration;
    const inView = () => state.route.tab === 'kasumi' && (!state.route.view || state.route.view === 'kernel-diagnostics');
    const current = () => generation === routeGeneration && inView() && !document.hidden;
    if (!current()) return;
    const request = { pending: true };
    state.mountHealthCheck = request;
    render();
    try {
      const started = performance.now();
      await store.refresh(['config', 'system', 'lkm', 'hosts', 'recovery'], false, current);
      if (current()) state.mountHealthCheck = { result: mountHealth(state.resources), at: new Date().toISOString(),
        duration: Math.round(performance.now() - started) };
    } finally {
      if (state.mountHealthCheck === request) state.mountHealthCheck = null;
      if (current()) render();
    }
    return;
  }
  if (action === 'copy-kernel-summary') {
    await copyText(JSON.stringify(kernelDiagnosticSummary(state.resources, state.kernelDiagnostics), null, 2));
    return;
  }
  if (action === 'copy-support-report') {
    await copyText(JSON.stringify(supportReport(state.resources, state.offlineReport), null, 2));
    return;
  }
  if (action === 'copy-boot-report') {
    const canIncludePhase = state.diagnosticReady && state.diagnosticOptIn && !state.diagnosticBusy && !state.preview;
    await copyText(JSON.stringify(bootReport(state.resources, canIncludePhase), null, 2));
    return;
  }
  if (action === 'open-boot-logs') { navigation.open('logs'); return; }
  if (action === 'export-diagnostics' || action === 'save-logging-report') {
    if (state.preview || !state.diagnosticReady || !state.diagnosticOptIn || state.diagnosticBusy || state.diagnosticExport) return;
    trace('export', 'started');
    state.diagnosticExport = true;
    render();
    try {
      const file = await api.exportDiagnostics(kernelDiagnosticExport(state.resources, state.kernelDiagnostics));
      saveDiagnosticAttempt('saved', file);
      showToast(t('diag.saved', { file }));
    } catch (error) {
      saveDiagnosticAttempt(error?.outcomeUnknown ? 'unverified' : 'failed');
      throw error;
    } finally {
      state.diagnosticExport = false;
      render();
    }
    return;
  }
  if (action === 'copy-diagnostics') { await copyText(diagnosticSummary()); return; }
  if (action === 'copy-logs') {
    if (state.resources.logs.ready && !state.resources.logs.error) await copyText(state.resources.logs.data);
    return;
  }
  if (action === 'clear-logs') {
    if (state.logType !== 'system') return;
    confirmAction('clear-logs', t('ui.clearLogs'), t('ui.clearLogsDesc'), 'logs:clear', () => api.clearLogs(), { reload: ['logs'] }); return;
  }
  if (action === 'evasion-camo-add') { await addEvasionCamoRule(); return; }
  if (action === 'evasion-property-add') { addEvasionPropertyRule(); return; }
  if (action === 'evasion-property-preset') {
    if (!configReady(state)) throw new Error(t('ui.saveBlocked'));
    confirmAction('evasion-property-preset', 'Add standard build properties',
      'Adds the Kagami Mount Lab general build property preset (ro.debuggable, ro.secure, build tags, verified boot state and related properties) to stealth.profile. Existing rules with the same name are replaced.',
      'evasion:property-preset', async () => {
        await ensureEvasionFeature('enable_property_spoof');
        await api.applyPropertyPreset();
      }, { reload: ['evasion', 'config', 'system', 'featureDiagnostics'], success: 'ui.runtimeApplied' });
    return;
  }
  if (action === 'evasion-whiteout-add') { addEvasionWhiteoutRule(); return; }
  if (action === 'policy-owner') { editPolicyOwner(); return; }
  if (action === 'policy-check-uid') { await checkPolicyUidDecision(); return; }
  if (action === 'policy-add-allow') { await editPolicyUid('allow'); return; }
  if (action === 'policy-add-deny') { await editPolicyUid('deny'); return; }
  if (action === 'policy-add-detectors') { await addDetectorPolicyApps(); return; }
  if (action === 'policy-uid-remove') {
    const kind = target.dataset.kind === 'deny' ? 'deny' : 'allow';
    await saveConfig('policy', updatePolicyUid(currentPolicy(), kind, Number(target.dataset.uid), false));
    return;
  }
  if (action === 'evasion-camo-remove') {
    const uid = Number(target.dataset.uid);
    const origComm = target.dataset.orig || '';
    confirmAction('evasion-camo-remove', 'Remove camouflage rule', `${origComm} · UID ${uid}`, `evasion:camo:${uid}:${origComm}`,
      () => api.removeCamoRule(uid, origComm), { reload: ['evasion'] });
    return;
  }
  if (action === 'evasion-property-remove') {
    const name = target.dataset.name || '';
    confirmAction('evasion-property-remove', 'Remove property rule', name, `evasion:property:${name}`,
      () => api.removePropertyRule(name), { reload: ['evasion'] });
    return;
  }
  if (action === 'evasion-whiteout-remove') {
    const path = target.dataset.path || '';
    confirmAction('evasion-whiteout-remove', 'Remove whiteout rule', path, `evasion:whiteout:${path}`,
      () => api.removeWhiteoutRule(path), { reload: ['evasion'] });
    return;
  }
  if (action === 'hide-add') { addHideRule(target.dataset.path); return; }
  if (action === 'hide-rescan') { await store.refresh(['hideSuggestions']); return; }
  if (action === 'hide-remove') {
    const path = target.dataset.path;
    confirmAction('hide-remove', t('ui.removeRule'), path, `hide:${path}`, () => api.removeUserHideRule(path), { reload: ['userRules', 'hideSuggestions', 'rules'] }); return;
  }
  if (action === 'partition-add') { addPartition(); return; }
  if (action === 'partition-remove') {
    const name = target.dataset.name;
    showDialog({ logClass: 'partition-remove', title: t('ui.deletePartition'), body: renderDialog(html`<p><code>${name}</code></p>`), confirm: t('ui.remove'), submit: () => saveConfig('partitions', state.resources.config.data.partitions.filter(item => item !== name)) }); return;
  }
  if (action === 'partition-scan') {
    if (!configReady(state)) return;
    await runMutation('config:partitions', async () => {
      const scan = await api.getPartitionScan();
      const invalid = new Set(scan.invalid);
      const partitions = [...new Set([...effectivePartitions(), ...scan.partitions])].filter(name => !invalid.has(name));
      if (JSON.stringify(partitions) !== JSON.stringify(state.resources.config.data.partitions)) await api.saveConfig({ partitions });
    }, { reload: ['config', 'system'], success: 'ui.nextBoot' }); return;
  }
  if (action === 'kmi-edit') { editKmi(); return; }
  if (action === 'boot-inventory') {
    try {
      const report = await readForDialog('boot-inventory', () => api.compareSuccessfulBoot());
      if (!report) return;
      const body = renderDialog(report.status === 'observed'
        ? html`<p>${t('bootInventory.summary', report)}</p><p>${t('bootInventory.scope')}</p>`
        : html`<p>${t('bootInventory.noBaseline')}</p>`);
      showDialog({ logClass: 'boot-inventory', title: t('bootInventory.title'), body,
        confirm: t('ui.close'), submit: () => true });
    } catch { showToast(t('bootInventory.unavailable')); }
    return;
  }
  if (action === 'recovery-reset') {
    confirmAction('recovery-reset', t('ui.recoveryResetConfirm'), t('ui.recoveryResetConfirmDesc'), 'recovery:reset', () => api.resetRecovery(), { reload: ['recovery', 'system', 'modules'], success: 'ui.recoveryResetDone' });
    return;
  }
  if (action === 'lkm-load' || action === 'lkm-unload') {
    const lkm = state.resources.lkm;
    if (!lkm.ready || lkm.error || lkm.data.builtin || lkm.data.external_management === false) return;
    const load = action === 'lkm-load';
    confirmAction(load ? 'lkm-load' : 'lkm-unload', t(load ? 'ui.loadConfirm' : 'ui.unloadConfirm'), t(load ? 'ui.loadConfirmDesc' : 'ui.unloadConfirmDesc'), load ? 'lkm:load' : 'lkm:unload', () => load ? api.lkmLoad() : api.lkmUnload(), { reload: ['lkm', 'system', 'modules'] });
  }
}
// WebView can consume the compatibility click when a tap stops a fling.
// The touch start stays passive so the tab list can scroll normally.
function installDockTaps(nav) {
  let tap = null;
  nav.addEventListener('touchstart', event => {
    const button = event.target.closest('.nav-item');
    if (!button || button.disabled || dialog.open) return;
    if (tap || event.changedTouches.length !== 1) { tap = null; return; }
    const { identifier, clientX, clientY } = event.changedTouches[0];
    tap = { button, identifier, clientX, clientY };
  }, { passive: true });
  function track(event) {
    if (!tap) return;
    const touch = Array.from(event.changedTouches).find(t => t.identifier === tap.identifier);
    if (!touch) return;
    const { button, clientX, clientY } = tap;
    if (Math.hypot(touch.clientX - clientX, touch.clientY - clientY) > 12) {
      tap = null;
      return;
    }
    if (event.type !== 'touchend') return;
    tap = null;
    if (event.cancelable) event.preventDefault();
    if (button.contains(document.elementFromPoint(touch.clientX, touch.clientY))) button.click();
  }
  nav.addEventListener('touchmove', track, { passive: true });
  nav.addEventListener('touchend', track, { passive: false });
  nav.addEventListener('touchcancel', () => { tap = null; }, { passive: true });
}

document.addEventListener('click', event => {
  const target = event.target.closest?.('[data-tab],[data-action]');
  if (target?.disabled) return;
  if (!dialog.open && !target?.dataset.tab && isSessionLogging()) {
    const label = cardClass(event.target, target);
    if (label !== '-') noteInteraction('card-click', undefined, label);
  }
  if (!target) return;
  if (target.dataset.tab) {
    if (!dialog.open) navigation.tab(target.dataset.tab);
    if (menuOpen) setMenu(false, { restoreFocus: true });
    return;
  }
  if (target.dataset.action === 'open-about') {
    if (getRuntimeMode() === 'mock' || event.defaultPrevented) return;
    event.preventDefault();
    void api.openAboutLink(target.getAttribute('href')).then(opened => {
      if (!opened) showToast('Android could not open this link.');
    }).catch(error => showToast(error.outcomeUnknown ? t('info.telegramOpenUnconfirmed') : 'Android could not open this link.'));
    return;
  }
  if (target.dataset.action === 'open-telegram') {
    if (getRuntimeMode() === 'mock' || event.defaultPrevented) return;
    event.preventDefault();
    void api.openTelegram(target.dataset.telegram).then(opened => {
      if (!opened) showToast(t('info.telegramOpenFailed'));
    }).catch(error => showToast(error.outcomeUnknown ? t('info.telegramOpenUnconfirmed') : t('info.telegramOpenFailed')));
    return;
  }
  void handleAction(target).catch(error => showToast(error.message || String(error)));
});
const searchUpdates = createFrameNotifier(() => {
  const results = document.getElementById(state.route.view === 'logs' ? 'log-results' : 'module-results');
  if (!results) return;
  const content = document.getElementById('page-content');
  try {
    if (state.route.view === 'logs') render();
    else paintModuleResults(content);
  } catch {
    showRenderError(content, performance.now());
  }
});
document.addEventListener('keydown', event => {
  if (!menuOpen || dialog.open) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    setMenu(false, { restoreFocus: true });
    return;
  }
  if (event.key !== 'Tab') return;
  const nav = document.getElementById('side-nav');
  if (!nav) return;
  const items = Array.from(nav.querySelectorAll('.nav-item:not([disabled])')).filter(item => item.getClientRects().length);
  if (!items.length) { event.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  const index = items.indexOf(document.activeElement);
  if (index === -1) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  } else if (event.shiftKey && index === 0) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && index === items.length - 1) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
});
document.addEventListener('input', event => {
  const field = event.target.dataset.field;
  if (field === 'module-search') {
    state.moduleSearch = event.target.value;
    searchUpdates.enqueue();
  } else if (field === 'log-search') {
    state.logSearch = event.target.value;
    searchUpdates.enqueue();
  }
  if (dialog.contains(event.target) && dialogModel && !dialogModel.busy) {
    // Editing after an error starts a fresh, explicitly confirmed transaction.
    dialogModel.resume = null;
    document.getElementById('dialog-error').hidden = true;
  }
});
document.addEventListener('change', event => {
  if (dialog.open && event.target.name === 'contrast') {
    const sample = dialog.querySelector('.appearance-contrast-sample');
    if (sample) sample.dataset.sampleHigh = event.target.checked ? 'on' : 'off';
    return;
  }
  if (!dialog.open && isSessionLogging() && event.target.matches?.('md-switch:not([disabled])')) {
    const label = cardClass(event.target);
    if (label !== '-') noteInteraction('card-change', undefined, label);
  }
  if (event.target.id === 'module-help-file') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const generation = routeGeneration;
    void readLocalHelp(file).then(text => {
      if (generation === routeGeneration && !dialog.open) showHelpText(text);
    }).catch(() => {
      if (generation === routeGeneration) showToast(t('newUx.invalidHelp'));
    });
    return;
  }
  if (event.target.id === 'background-file') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void updateBackground('save', file);
    return;
  }
  if (event.target.name === 'dns-profile') {
    const fields = dialog.querySelector('#custom-dns-fields');
    fields.hidden = fields.disabled = event.target.value !== 'custom';
    return;
  }
  if (event.target.id === 'offline-file' || event.target.id === 'offline-compare-file') {
    const input = event.target;
    const importReport = input.id === 'offline-file' ? importOfflineReport : importOfflineComparison;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_REPORT_LENGTH) { importReport(''); return; }
    const generation = state.offlineImportGeneration = (state.offlineImportGeneration || 0) + 1;
    const apply = text => {
      if (state.route.view === 'offline-report' && generation === state.offlineImportGeneration) importReport(text);
    };
    void file.text().then(apply, () => apply(''));
    return;
  }
  if (event.target.matches?.('md-switch[data-ui-diagnostic-pause]')) {
    if (event.target.disabled || !state.diagnosticReady) return;
    void refreshDiagnosticLogging(!event.target.selected);
    return;
  }
  // Appearance is local to the WebView and must never enter saveConfig().
  if (event.target.matches?.('md-switch[data-ui-blur]')) {
    state.blur = !event.target.selected;
    trace('performance', state.blur ? 'off' : 'on');
    const mode = state.blur ? 'on' : 'off';
    document.documentElement.dataset.blur = mode;
    storePreference('kagami_static_blur', mode);
    void persistDeviceAppearance('performance', !state.blur);
    return;
  }
  const target = event.target.closest?.('md-switch[data-field]');
  if (!target || target.disabled) return;
  const key = target.dataset.field;
  const value = target.selected;
  const task = key === 'module_bypass'
    ? runMutation(`module:${target.dataset.id}:bypass`, () => saveModuleRules(target.dataset.id, () => api.setModuleBypass(target.dataset.id, value)), { reload: ['modules'], success: moduleApplyMessage })
    : key === 'hide_bypass'
    ? runMutation(`hide:${target.dataset.path}`, () => api.addUserHideRule(target.dataset.path, value), { reload: ['userRules', 'rules'] })
    : key === 'lkm_autoload'
    ? runMutation('lkm:autoload', () => api.lkmSetAutoload(value), { reload: ['lkm', 'config'] })
    : saveConfig(key, value);
  void task.catch(() => {}).finally(() => render());
});
document.getElementById('editor-form').addEventListener('submit', async event => {
  event.preventDefault();
  const model = dialogModel;
  if (!model || model.busy) return;
  const form = new FormData(event.currentTarget);
  activeMutation = null;
  document.getElementById('dialog-error').hidden = true;
  setDialogBusy(true);
  try {
    const verified = await (model.resume ? model.resume() : model.submit(form));
    if (dialogModel !== model) return;
    if (verified === false) {
      model.resume = activeMutation ? state.mutations[activeMutation]?.retry : model.resume;
      if (activeMutation) model.mutationKey = activeMutation;
      dialogError(t(state.mutations[model.mutationKey]?.label || 'ui.unconfirmed'));
    } else if (!model.keepOpen) {
      model.requiredAck = false;
      setDialogBusy(false);
      navigation.back();
    }
  } catch (error) {
    if (dialogModel !== model) return;
    if (activeMutation) { model.resume = state.mutations[activeMutation]?.retry; model.mutationKey = activeMutation; }
    const phase = state.mutations[model.mutationKey]?.label || (error.outcomeUnknown ? 'ui.outcomeUnknown' : 'ui.applyFailed');
    const message = error.message || String(error);
    if (phase === 'kernelDiag.loadFailed') dialogError(`${t(phase)}: ${lkmErrorText(state, message)}`);
    else dialogError(`${error.configPersisted || error.outcomeUnknown ? `${t(phase)}: ` : ''}${message}`);
  } finally {
    if (dialogModel === model) setDialogBusy(false);
  }
});
dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog();
});
const viewportUpdates = createFrameNotifier(updateViewport);
let viewSuspended = document.hidden;
function suspendView() {
  if (viewSuspended) return;
  viewSuspended = true;
  stopPoll();
  routeGeneration++;
  renderUpdates.cancel();
  searchUpdates.cancel();
  viewportUpdates.cancel();
  resetEdgeStretch?.();
  clearLogSearchIndex();
  suspendTrace();
}
function resumeView() {
  if (!viewSuspended) return;
  viewSuspended = false;
  updateViewport();
  renderUpdates.enqueue();
  store.invalidate();
  if (!dialog.open) void refreshCurrent(false, true);
  void refreshDiagnosticLogging();
  schedulePoll();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendView();
  else resumeView();
});
window.addEventListener('pagehide', suspendView);
window.addEventListener('pageshow', event => { if (event.persisted && !document.hidden) resumeView(); });
let viewportHeight;
function updateViewport() {
  const height = window.visualViewport?.height || innerHeight;
  if (viewportHeight === height) return;
  viewportHeight = height;
  document.documentElement.style.setProperty('--viewport-height', `${height}px`);
}
function scheduleViewportUpdate() {
  if (!viewSuspended && !document.hidden) viewportUpdates.enqueue();
}
window.visualViewport?.addEventListener('resize', scheduleViewportUpdate);
window.addEventListener('resize', scheduleViewportUpdate);
updateViewport();
applyPreferences();
const updateBackground = backgroundController(state, () => renderUpdates.enqueue());
void updateBackground('read');
mountApp();
void restoreDeviceAppearance();
void refreshDiagnosticLogging();
navigation.recoverDialog();
try { void enableEdgeToEdge(true).catch(() => {}); } catch { /* Older hosts omit window controls. */ }
if (!state.preview) {
  for (const name of ['insets', 'colors']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = `https://mui.kernelsu.org/internal/${name}.css`; link.media = 'print';
    link.onload = () => {
      link.media = 'all';
      if (name === 'colors') requestAnimationFrame(syncMonetPalette);
    };
    document.head.appendChild(link);
  }
}
// Route dependencies and the global safety notice are the only startup reads.
// Use the same route guard as later passive refreshes.
if (state.route.view === 'offline-report') void store.refresh(['kasumiConflicts']);
else void refreshCurrent(false, true);
if (!state.preview && preference('kagami_experimental_ack', '') !== 'true') {
  showDialog({ logClass: 'experimental', title: t('ui.experimental'), body: renderDialog(html`<p>${t('ui.experimentalBody')}</p>`), confirm: t('ui.understand'), requiredAck: true, submit() { storePreference('kagami_experimental_ack', 'true'); return true; } });
}
schedulePoll();
